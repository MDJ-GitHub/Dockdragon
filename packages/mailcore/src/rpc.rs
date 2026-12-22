//! JSON methods the browser calls through the local endpoint.
use crate::lockx::LockExt;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};

use crate::{
    cache::{Cache, Query},
    calendar::Calendar,
    flow::{self, FlowParams, FlowState, Flows},
    html_mail, http, imap_client, mail_sync, pop3_client, pop3_sync,
    provider::Provider,
    files,
    smtp::{self, Security},
    store::AccountStore,
};

/// A message number sent by the page. The browser's JSON layer returns numbers above 2^31 as
/// floats ("3000000000.0"), and RSS items have numbers that large, so whole floats are accepted too.
pub(crate) fn as_uid(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_f64().filter(|f| *f >= 0.0 && *f <= u32::MAX as f64 && f.fract() == 0.0).map(|f| f as u64))
}

fn ok(v: Value) -> Value {
    json!({ "ok": true, "result": v })
}
fn err(m: &str) -> Value {
    json!({ "ok": false, "error": m })
}

fn parse_provider(s: &str) -> Option<Provider> {
    match s {
        "gmail" => Some(Provider::Gmail),
        "outlook" => Some(Provider::Outlook),
        "yahoo" => Some(Provider::Yahoo),
        _ => None,
    }
}

const OAUTH_PROVIDERS: [&str; 2] = ["gmail", "outlook"];

/// Providers that can be signed in to with OAuth2 (Yahoo is password / app-password IMAP only).
fn oauth_provider(s: &str) -> Option<Provider> {
    if OAUTH_PROVIDERS.contains(&s) { parse_provider(s) } else { None }
}

const CLIENTS_TEMPLATE: &str = r#"{
  "gmail":   { "client_id": "", "client_secret": "" },
  "outlook": { "client_id": "" }
}
"#;

#[derive(Clone, Default)]
pub(crate) struct SyncStatus {
    pub(crate) syncing: bool,
    pub(crate) again: bool, // another sync was asked for while one was running
    pub(crate) last_ok: Option<i64>,
    pub(crate) error: Option<String>,
    pub(crate) send_error: Option<String>,
}

const WINDOW: usize = 200; // newest messages kept per folder
const LOAD_MORE_STEP: usize = 50; // "Load more" asks the server for this many older messages per folder
const LOAD_MORE_MAX: usize = 2000; // ... up to this many beyond the window
const BODY_PREFETCH: usize = 30; // newest inbox messages downloaded for offline reading

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Looks for a non-empty client id for `provider` in the files, in order.
fn valid_host(h: &str) -> bool {
    !h.is_empty() && h.len() <= 253 && !h.starts_with(['-', '.']) && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

fn port_of(v: &Value, default: u16) -> Result<u16, String> {
    let n = match v {
        Value::Null => return Ok(default),
        Value::Number(n) => n.as_u64(),
        Value::String(s) if s.trim().is_empty() => return Ok(default),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    };
    n.filter(|p| (1..=65535).contains(p)).map(|p| p as u16).ok_or_else(|| "A port is a number from 1 to 65535.".to_string())
}

/// The protocol of a classic account: that of the account being edited, otherwise what the page asked for
/// ("pop3", or "imap" when nothing is said).
fn protocol_of(params: &Value, existing: Option<&crate::store::Account>) -> &'static str {
    match existing {
        Some(a) => if a.provider == "pop3" { "pop3" } else { "imap" },
        None => if params["protocol"].as_str().map(str::trim) == Some("pop3") { "pop3" } else { "imap" },
    }
}

/// What the person typed for a classic IMAP or POP3 account: (e-mail, server settings, password if typed).
/// `existing`: the account being edited (its address and its protocol cannot change). The incoming server is
/// read from `imap_*` or `pop3_*` keys by protocol.
fn parse_imap_input(params: &Value, existing: Option<&crate::store::Account>) -> Result<(String, crate::store::ServerSettings, Option<String>), String> {
    let proto = protocol_of(params, existing);
    let (label, default_ssl, default_starttls) = if proto == "pop3" { ("POP3", 995, 110) } else { ("IMAP", 993, 143) };
    let text = |k: &str| params[k].as_str().unwrap_or("").trim().to_string();
    let email = match existing {
        Some(a) => a.email.clone(),
        None => text("email"),
    };
    if email.len() > 254 || !email.contains('@') || email.starts_with('@') || email.ends_with('@') || email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Enter a valid e-mail address.".into());
    }
    let username = text("username");
    if username.len() > 254 || username.chars().any(|c| c.is_control()) {
        return Err("The user name is not valid.".into());
    }
    let (imap_host, smtp_host) = (text(&format!("{proto}_host")).to_lowercase(), text("smtp_host").to_lowercase());
    if !valid_host(&imap_host) {
        return Err(format!("Enter the {label} server name, for example {}.example.com.", label.to_lowercase()));
    }
    if !valid_host(&smtp_host) {
        return Err("Enter the SMTP server name, for example smtp.example.com.".into());
    }
    let sec = |k: &str, default: &str| -> Result<String, String> {
        match params[k].as_str().map(str::trim) {
            None | Some("") => Ok(default.to_string()),
            Some(s @ ("ssl" | "starttls")) => Ok(s.to_string()),
            _ => Err("The connection must be encrypted: choose SSL/TLS or STARTTLS.".into()),
        }
    };
    let imap_security = sec(&format!("{proto}_security"), "ssl")?;
    let smtp_security = sec("smtp_security", "ssl")?;
    let imap_port = port_of(&params[format!("{proto}_port")], if imap_security == "ssl" { default_ssl } else { default_starttls })?;
    let smtp_port = port_of(&params["smtp_port"], if smtp_security == "ssl" { 465 } else { 587 })?;
    let password = text("password");
    if password.len() > 512 || password.chars().any(|c| c.is_control()) {
        return Err("The password is not valid.".into());
    }
    let pop_delete = proto == "pop3" && params["pop3_delete"].as_bool().unwrap_or(false);
    Ok((email, crate::store::ServerSettings { username, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, pop_delete }, (!password.is_empty()).then_some(password)))
}

fn is_guid(s: &str) -> bool {
    let p: Vec<&str> = s.split('-').collect();
    p.len() == 5 && [8usize, 4, 4, 4, 12].iter().zip(&p).all(|(n, x)| x.len() == *n && x.chars().all(|c| c.is_ascii_hexdigit()))
}

/// Reads what a token server answered to a deliberately wrong authorization code (`answer` is the
/// "error: description" text of the failed exchange). A server that knows the client says
/// "invalid_grant" (the code is bad); one that does not says "invalid_client" or similar.
fn read_check_answer(provider: &str, answer: &str) -> Result<(), String> {
    let name = match provider {
        "gmail" => "Google",
        "outlook" => "Microsoft",
        _ => "The provider",
    };
    let kind = answer.split(':').next().unwrap_or("").trim().to_lowercase();
    let kind = kind.as_str();
    let oauth_error = !kind.is_empty() && kind.len() < 40 && kind.chars().all(|c| c.is_ascii_lowercase() || c == '_');
    if !oauth_error {
        return Err(if answer.starts_with("unexpected answer") {
            format!("{name} gave an unexpected answer. Try again.")
        } else {
            // the technical reason (timeout, TLS, DNS, blocked connection ...) helps to tell "offline" from "blocked"
            let why: String = answer.chars().filter(|c| !c.is_control()).take(140).collect();
            format!("Could not reach {name}. Are you offline? ({why})")
        });
    }
    if answer.contains("AADSTS700016") {
        return Err("Microsoft does not know this application ID.".into());
    }
    if answer.contains("AADSTS7000218") {
        return Err("Turn on \u{201c}Allow public client flows\u{201d} on the app's Authentication page in Entra.".into());
    }
    if answer.to_lowercase().contains("client secret not required") {
        return Err(format!("{name} says this app does not use a client secret. Leave the secret field empty."));
    }
    match kind {
        // the made-up code is refused: the client itself was accepted
        "invalid_grant" | "invalid_authorization_code" => Ok(()),
        "invalid_request" if provider == "outlook" => Ok(()),
        "invalid_client" => Err(format!("{name} rejected this client ID or secret.")),
        "unauthorized_client" => Err(format!("{name} does not allow this client to sign in.")),
        _ => Err(format!("{name} said: {}", answer.chars().take(160).collect::<String>())),
    }
}

/// The sign-in credentials built into the program. They are put in when the program is compiled, from
/// environment variables (nothing is read from a file next to the program):
///   DOCKIUM_GOOGLE_CLIENT_ID, DOCKIUM_GOOGLE_CLIENT_SECRET, DOCKIUM_MS_CLIENT_ID
/// A provider whose id was not set at build time simply has no built-in credentials.
fn builtin_client(provider: &str) -> Option<(String, Option<String>)> {
    let (id, secret) = match provider {
        "gmail" => (option_env!("DOCKIUM_GOOGLE_CLIENT_ID"), option_env!("DOCKIUM_GOOGLE_CLIENT_SECRET")),
        "outlook" => (option_env!("DOCKIUM_MS_CLIENT_ID"), None),
        _ => return None,
    };
    let id = id?.trim();
    if id.is_empty() {
        return None;
    }
    Some((id.to_string(), secret.map(str::trim).filter(|s| !s.is_empty()).map(String::from)))
}

fn read_client(files: &[PathBuf], provider: &str) -> Option<(String, Option<String>)> {
    for f in files {
        let Ok(text) = std::fs::read_to_string(f) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        let entry = &v[provider];
        let id = entry["client_id"].as_str().unwrap_or("").trim().to_string();
        if !id.is_empty() {
            let secret = entry["client_secret"].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            return Some((id, secret));
        }
    }
    None
}

const MAX_ATTACHMENTS_BYTES: usize = 25 * 1024 * 1024; // what Gmail accepts

fn decode_attachments(v: Option<&Value>) -> Result<Vec<smtp::Attach>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let Some(list) = v.and_then(Value::as_array) else { return Ok(vec![]) };
    let mut out = vec![];
    let mut total = 0usize;
    for a in list {
        let name = a["name"].as_str().unwrap_or("attachment").to_string();
        let data = STANDARD.decode(a["data"].as_str().unwrap_or("")).map_err(|_| format!("Could not read the attachment {name}."))?;
        total += data.len();
        if total > MAX_ATTACHMENTS_BYTES {
            return Err("The attachments are larger than 25 MB.".into());
        }
        out.push(smtp::Attach { name, mime: a["mime"].as_str().unwrap_or("application/octet-stream").to_string(), data });
    }
    Ok(out)
}

/// The outcome of trying the server settings typed for a classic account.
struct Verified {
    existing: Option<crate::store::Account>,
    protocol: &'static str,
    email: String,
    srv: crate::store::ServerSettings,
    password: String,
    smtp: Result<(), String>,
}

pub struct Engine {
    pub(crate) data_dir: PathBuf,
    pub(crate) store: Arc<Mutex<AccountStore>>,
    flows: Flows,
    pub(crate) cache: Arc<Cache>,
    pub(crate) tokens: Mutex<HashMap<String, (String, Instant)>>,
    pub(crate) status: Mutex<HashMap<String, SyncStatus>>,
    /// Accounts that have a watcher thread (IMAP IDLE) running.
    idlers: Mutex<std::collections::HashSet<String>>,
    pub(crate) settings: Mutex<Value>,
    pub(crate) cal: Arc<Calendar>,
}

impl Engine {
    pub fn new(data_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&data_dir);
        let store = Arc::new(Mutex::new(AccountStore::load(&data_dir)));
        let cache = Cache::open(&data_dir.join("mail.sqlite")).expect("cannot open the mail cache");
        let cal = Calendar::open(&data_dir.join("calendar.sqlite")).expect("cannot open the calendar");
        let mut settings = json!({ "notifications": true, "calendar_notifications": true, "rss_notifications": true, "badge": true, "account_prefs": {}, "tz": 0, "rss_default_mins": 15 });
        if let Some(Value::Object(saved)) = std::fs::read_to_string(data_dir.join("settings.json")).ok().and_then(|t| serde_json::from_str(&t).ok()) {
            for (k, v) in saved {
                settings[k] = v;
            }
        }
        Engine {
            data_dir,
            store,
            flows: Flows::default(),
            cache: Arc::new(cache),
            tokens: Mutex::new(HashMap::new()),
            status: Mutex::new(HashMap::new()),
            idlers: Mutex::new(Default::default()),
            settings: Mutex::new(settings),
            cal: Arc::new(cal),
        }
    }

    /// Syncs all accounts now and then every two minutes, in the background.
    pub fn start_background(self: &Arc<Self>) {
        self.calendar_start_background();
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            loop {
                let ids: Vec<String> = me.store.relock().list().iter().map(|a| a.id.clone()).collect();
                for id in ids {
                    if me.is_rss(&id) {
                        continue; // feeds are fetched by start_sync below
                    }
                    me.start_idle(&id); // new mail is announced by the server at once
                }
                me.start_sync(None); // safety net, in case a watcher is not connected
                std::thread::sleep(Duration::from_secs(180));
            }
        });
    }

    fn is_pop3(&self, id: &str) -> bool {
        self.store.relock().account(id).is_some_and(|a| a.provider == "pop3")
    }

    fn has_account(&self, id: &str) -> bool {
        self.store.relock().list().iter().any(|a| a.id == id)
    }

    /// Keeps one connection open in the inbox (IMAP IDLE); the server tells us the moment
    /// something changes and we sync at once. Reconnects by itself, with a growing pause.
    pub fn start_idle(self: &Arc<Self>, account_id: &str) {
        if self.is_pop3(account_id) {
            return; // POP3 cannot announce new mail: the regular sync (every few minutes) looks for it
        }
        if !self.idlers.relock().insert(account_id.to_string()) {
            return; // already watching
        }
        let (me, id) = (self.clone(), account_id.to_string());
        std::thread::spawn(move || {
            let mut pause = 15u64;
            while me.has_account(&id) {
                if let Ok(mut s) = me.open_session(&id) {
                    pause = 15;
                    me.start_sync(Some(&id)); // catch up on what happened while not connected
                    let inbox = me.cache.folder_name(&id, "inbox").unwrap_or_else(|| "INBOX".into());
                    if s.select(&inbox).is_ok() {
                        while me.has_account(&id) {
                            match mail_sync::idle_wait(&mut s, Duration::from_secs(20 * 60)) {
                                Ok(mail_sync::IdleEvent::Changed) => me.start_sync(Some(&id)),
                                Ok(mail_sync::IdleEvent::Timeout) => {}
                                Err(_) => break,
                            }
                        }
                    }
                    let _ = s.logout();
                }
                std::thread::sleep(Duration::from_secs(pause));
                pause = (pause * 2).min(300);
            }
            me.idlers.relock().remove(&id);
        });
    }

    /// A working access token for the account (refreshed when needed).
    pub(crate) fn access_token(&self, account_id: &str) -> Result<String, String> {
        if let Some((t, until)) = self.tokens.relock().get(account_id) {
            if *until > Instant::now() {
                return Ok(t.clone());
            }
        }
        let (provider, email, rt) = {
            let st = self.store.relock();
            let a = st.list().iter().find(|a| a.id == account_id).ok_or("unknown account")?.clone();
            let rt = st.refresh_token(account_id).ok_or("the saved sign-in cannot be read; sign in again")?;
            (a.provider, a.email, rt)
        };
        let cfg = parse_provider(&provider).and_then(|p| p.config()).ok_or("unknown provider")?;
        let (cid, secret) = self.client(&provider)?;
        let t = if provider == "outlook" {
            http::refresh_scoped(cfg.token_url, &cid, secret.as_deref(), &rt, crate::provider::OUTLOOK_MAIL_SCOPE)?
        } else {
            http::refresh(cfg.token_url, &cid, secret.as_deref(), &rt)?
        };
        if let Some(new_rt) = &t.refresh_token {
            if *new_rt != rt {
                let _ = self.store.relock().add_or_replace(&provider, &email, new_rt);
            }
        }
        let until = Instant::now() + Duration::from_secs(t.expires_in.saturating_sub(60).max(30));
        self.tokens.relock().insert(account_id.to_string(), (t.access_token.clone(), until));
        Ok(t.access_token)
    }

    fn open_session(&self, account_id: &str) -> Result<imap_client::TlsSession, String> {
        let acct = self.store.relock().account(account_id).cloned().ok_or("unknown account")?;
        if acct.provider == "pop3" {
            return Err("this is a POP3 account".into());
        }
        if acct.provider == "imap" {
            // a classic account: user name + password on the server the person entered
            let srv = acct.server.clone().ok_or("this account has no server settings")?;
            let pw = self.store.relock().refresh_token(account_id).ok_or("the saved password cannot be read; enter it again")?;
            return imap_client::connect_password(&srv.imap_host, srv.imap_port, srv.imap_security == "starttls", &acct.login_name(), &pw);
        }
        let cfg = parse_provider(&acct.provider).and_then(|p| p.config()).ok_or("unknown provider")?;
        let token = self.access_token(account_id)?;
        let r = imap_client::connect(cfg.imap_host, cfg.imap_port, &acct.email, &token);
        if r.is_err() {
            self.tokens.relock().remove(account_id); // maybe the token was refused
        }
        r
    }

    /// Opens a signed-in POP3 session for a "pop3" account.
    fn open_pop3(&self, account_id: &str) -> Result<pop3_client::Pop3<Box<dyn pop3_client::Stream>>, String> {
        let acct = self.store.relock().account(account_id).cloned().filter(|a| a.provider == "pop3").ok_or("unknown account")?;
        let srv = acct.server.clone().ok_or("this account has no server settings")?;
        let pw = self.store.relock().refresh_token(account_id).ok_or("the saved password cannot be read; enter it again")?;
        pop3_client::connect(&srv.imap_host, srv.imap_port, srv.imap_security == "starttls", &acct.login_name(), &pw)
    }

    /// Sends the queued outgoing mail of the account.
    fn flush_outbox(&self, account_id: &str) -> Result<(), String> {
        let items = self.cache.pending_outbox(account_id);
        if items.is_empty() {
            return Ok(());
        }
        let acct = self.store.relock().account(account_id).cloned().ok_or("unknown account")?;
        // where to send, who to log in as, and with what
        let (host, port, sec, user, secret, auth) = if crate::store::is_password_provider(&acct.provider) {
            let srv = acct.server.clone().ok_or("this account has no server settings")?;
            let pw = self.store.relock().refresh_token(account_id).ok_or("the saved password cannot be read; enter it again")?;
            let sec = if srv.smtp_security == "starttls" { Security::StartTls } else { Security::Wrapper };
            (srv.smtp_host, srv.smtp_port, sec, acct.login_name(), pw, smtp::Auth::Password)
        } else {
            let cfg = parse_provider(&acct.provider).and_then(|p| p.config()).ok_or("unknown provider")?;
            let token = self.access_token(account_id)?;
            let sec = if cfg.smtp_port == 587 { Security::StartTls } else { Security::Wrapper };
            (cfg.smtp_host.to_string(), cfg.smtp_port, sec, acct.email.clone(), token, smtp::Auth::OAuth2)
        };
        let mut first: Option<String> = None;
        for it in items {
            match smtp::send_raw_with(&host, port, sec, &user, &secret, auth, &it.from, &it.to, &it.raw) {
                Ok(()) => {
                    self.cache.delete_outbox(it.id);
                    if acct.provider == "pop3" {
                        let _ = pop3_sync::add_sent_copy(&self.cache, account_id, &it.raw); // the server has no Sent folder
                    }
                }
                Err(e) => {
                    self.cache.fail_outbox(it.id, &e);
                    first.get_or_insert(e);
                }
            }
        }
        first.map_or(Ok(()), |e| Err(format!("Sending failed: {e}")))
    }

    /// How many of the newest messages of each folder are kept for this account: the usual window
    /// plus what the person asked for with "Load more".
    fn window_for(&self, account_id: &str) -> usize {
        let extra = self.settings.relock()["mail_extra"][account_id].as_u64().unwrap_or(0) as usize;
        WINDOW + extra.min(LOAD_MORE_MAX)
    }

    fn set_extra(&self, account_id: &str, extra: usize) {
        let mut st = self.settings.relock();
        if !st["mail_extra"].is_object() {
            st["mail_extra"] = json!({});
        }
        st["mail_extra"][account_id] = json!(extra);
        let _ = std::fs::write(self.data_dir.join("settings.json"), st.to_string());
    }

    /// "Load more": widens the account's window by LOAD_MORE_STEP, syncs now and says how many
    /// older messages came in. When nothing came in (or it failed) the window goes back, so it
    /// does not grow for nothing.
    fn load_more(&self, account_id: &str) -> Result<usize, String> {
        let count = || self.cache.list(&Query { account_id: Some(account_id.into()), folder: "every".into(), limit: 5000, ..Default::default() }).len();
        let old = self.window_for(account_id) - WINDOW;
        if old >= LOAD_MORE_MAX {
            return Ok(0);
        }
        let before = count();
        self.set_extra(account_id, old + LOAD_MORE_STEP);
        let r = self.sync_blocking(account_id);
        let added = count().saturating_sub(before);
        if added == 0 {
            self.set_extra(account_id, old);
        }
        r.map(|_| added)
    }

    fn sync_blocking(&self, account_id: &str) -> Result<(), String> {
        let sent = self.flush_outbox(account_id);
        self.status.relock().entry(account_id.to_string()).or_default().send_error = sent.err();
        if self.is_pop3(account_id) {
            return self.sync_pop3_blocking(account_id);
        }
        let mut s = self.open_session(account_id)?;
        let report = mail_sync::sync_account(&mut s, account_id, &self.cache, self.window_for(account_id))?;
        self.note_new_mail(account_id, &report);
        // Download the newest inbox bodies so they can be read offline.
        let q = Query { account_id: Some(account_id.into()), folder: "inbox".into(), limit: BODY_PREFETCH, ..Default::default() };
        for row in self.cache.list(&q) {
            if self.cache.body(account_id, "inbox", row.uid).is_none() {
                if let Some(name) = self.cache.folder_name(account_id, "inbox") {
                    if let Ok(t) = mail_sync::fetch_body(&mut s, &name, row.uid) {
                        let _ = self.cache.set_body(account_id, "inbox", row.uid, &t.text, t.html.as_deref(), &serde_json::to_string(&t.attachments).unwrap_or_else(|_| "[]".into()));
                    }
                }
            }
        }
        let _ = s.logout();
        match report.errors.first() {
            Some(e) => Err(e.clone()),
            None => Ok(()),
        }
    }

    /// Unread mail that just arrived (and is not old) becomes a "new mail" event.
    fn note_new_mail(&self, account_id: &str, report: &mail_sync::SyncReport) {
        for m in &report.new_inbox {
            if now() - m.ts < 48 * 3600 {
                let who = if m.from_name.is_empty() { &m.from_addr } else { &m.from_name };
                self.cache.add_event(account_id, m.uid, who, &m.subject, now());
            }
        }
        self.cache.prune_events(now() - 24 * 3600);
    }

    /// The POP3 version of the sync: new mail comes in, the newest bodies are downloaded for offline reading.
    /// QUIT is always sent, because that is when a server removes the mail it was told to delete.
    fn sync_pop3_blocking(&self, account_id: &str) -> Result<(), String> {
        let delete_after = self.store.relock().account(account_id).and_then(|a| a.server.as_ref().map(|s| s.pop_delete)).unwrap_or(false);
        let mut p = self.open_pop3(account_id)?;
        let result = pop3_sync::sync_account(&mut p, account_id, &self.cache, self.window_for(account_id), delete_after);
        if let Ok(report) = &result {
            self.note_new_mail(account_id, report);
            let _ = pop3_sync::prefetch_bodies(&mut p, &self.cache, account_id, BODY_PREFETCH);
        }
        let _ = p.quit();
        match result?.errors.first() {
            Some(e) => Err(e.clone()),
            None => Ok(()),
        }
    }

    /// Starts a background sync of one account, or of all accounts. If one is already
    /// running, another follows it straight away (so a change is not left waiting).
    pub fn start_sync(self: &Arc<Self>, account_id: Option<&str>) {
        let ids: Vec<String> = match account_id {
            Some(id) => vec![id.to_string()],
            None => self.store.relock().list().iter().map(|a| a.id.clone()).collect(),
        };
        for id in ids {
            if self.is_rss(&id) {
                self.rss_start(&id, false);
                continue;
            }
            {
                let mut st = self.status.relock();
                let e = st.entry(id.clone()).or_default();
                if e.syncing {
                    e.again = true;
                    continue;
                }
                e.syncing = true;
            }
            let me = self.clone();
            std::thread::spawn(move || loop {
                let r = me.sync_blocking(&id);
                let mut st = me.status.relock();
                let e = st.entry(id.clone()).or_default();
                match r {
                    Ok(()) => {
                        e.last_ok = Some(now());
                        e.error = None;
                    }
                    Err(m) => e.error = Some(m),
                }
                if e.again {
                    e.again = false;
                    continue;
                }
                e.syncing = false;
                break;
            });
        }
    }

    fn log(&self, msg: &str) {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.data_dir.join("engine.log")) {
            let _ = writeln!(f, "{msg}");
        }
    }

    /// Replaces the remote pictures of a mail by the pictures themselves: from the picture
    /// cache when known, otherwise downloaded (twelve at a time, a failed one tried twice). After
    /// 40 seconds the rest is skipped for now; the page asks again and the ones already loaded
    /// come from the cache, so nothing is given up.
    /// Returns (html, pictures found, pictures loaded, a few failure reasons).
    ///
    /// `all` is the "No limits (every image)" setting: pictures on the local network too, up to 100 MB each, a
    /// Referer of the picture's own site, longer waits, up to 20 000 pictures per mail and a bigger picture cache.
    fn inline_images(&self, html: &str, all: bool) -> (String, usize, usize, Vec<String>) {
        let urls = html_mail::remote_image_urls(html, if all { 20_000 } else { 1000 });
        let host = |u: &str| url::Url::parse(u).ok().and_then(|x| x.host_str().map(str::to_string)).unwrap_or_else(|| u.chars().take(40).collect());
        let mut map: HashMap<String, String> = HashMap::new();
        let mut errors: Vec<String> = vec![];
        let mut missing: Vec<String> = vec![];
        // The whole answer travels to the page as one text, so the pictures of one mail share a budget.
        let budget = (if all { 240usize } else { 100 }) * 1024 * 1024;
        let mut used = 0usize;
        for u in &urls {
            match self.cache.get_image(u) {
                Some((m, b)) => {
                    let d = http::to_data_url(&m, &b);
                    if used + d.len() > budget {
                        errors.push(format!("{}: skipped, this mail's pictures are over {} MB together", host(u), budget >> 20));
                    } else {
                        used += d.len();
                        map.insert(u.clone(), d);
                    }
                }
                None => missing.push(u.clone()),
            }
        }
        let started = Instant::now();
        let deadline = started + Duration::from_secs(40);
        for chunk in missing.chunks(12) {
            if Instant::now() > deadline {
                errors.extend(chunk.iter().map(|u| format!("{}: skipped, too slow", host(u))));
                continue;
            }
            type Fetched = Vec<(String, Result<(String, Vec<u8>), String>)>;
            // the page waits 60 s for the answer: every request gets what is left of that, at most 45 s
            let secs = 55u64.saturating_sub(started.elapsed().as_secs()).clamp(5, 45);
            let results: Fetched = std::thread::scope(|sc| {
                let handles: Vec<_> = chunk
                    .iter()
                    .map(|u| sc.spawn(move || (u.clone(), if all { http::fetch_image_unlimited_retry(u, secs) } else { http::fetch_image_retry(u) })))
                    .collect();
                handles.into_iter().map(|h| h.join().unwrap_or_else(|_| (String::new(), Err("crashed".into())))).collect()
            });
            for (u, r) in results {
                match r {
                    Ok((m, b)) => {
                        self.cache.put_image(&u, &m, &b);
                        let d = http::to_data_url(&m, &b);
                        if used + d.len() > budget {
                            errors.push(format!("{}: skipped, this mail's pictures are over {} MB together", host(&u), budget >> 20));
                        } else {
                            used += d.len();
                            map.insert(u.clone(), d);
                        }
                    }
                    Err(e) => errors.push(format!("{}: {e}", host(&u))),
                }
            }
        }
        self.cache.trim_images(if all { 512 } else { 150 } * 1024 * 1024);
        let (found, loaded) = (urls.len(), map.len());
        if !errors.is_empty() {
            self.log(&format!("pictures: {loaded} of {found} loaded; {}", errors.join("; ")));
        }
        let out = html_mail::inline_remote_images(html, |u| map.get(u).cloned(), usize::MAX);
        (out, found, loaded, errors.into_iter().take(3).collect())
    }

    #[allow(clippy::too_many_arguments)]
    fn message_json(&self, acct: &str, folder: &str, uid: u32, text: String, html: Option<String>, attachments: &str, load_images: bool, all_images: bool) -> Value {
        let r = self.cache.row(acct, folder, uid);
        // Remote pictures are only fetched when asked for (the page does it by default; it is a setting).
        let mut images = Value::Null;
        let html = match html {
            Some(h) if load_images => {
                let (out, found, loaded, errors) = self.inline_images(&h, all_images);
                images = json!({ "found": found, "loaded": loaded, "errors": errors });
                Some(out)
            }
            other => other,
        };
        json!({
            "attachments": serde_json::from_str::<Value>(attachments).unwrap_or_else(|_| json!([])),
            "images": images,
            "text": text,
            "html": html,
            "has_remote_images": html.as_deref().map(html_mail::has_remote_images).unwrap_or(false),
            "from_name": r.as_ref().map(|m| m.from_name.clone()).unwrap_or_default(),
            "from_addr": r.as_ref().map(|m| m.from_addr.clone()).unwrap_or_default(),
            "subject": r.as_ref().map(|m| m.subject.clone()).unwrap_or_default(),
            "to": r.as_ref().map(|m| m.to_addrs.clone()).unwrap_or_default(),
            "cc": r.as_ref().map(|m| m.cc_addrs.clone()).unwrap_or_default(),
            "message_id": r.as_ref().map(|m| m.message_id.clone()).unwrap_or_default(),
            "ts": r.as_ref().map(|m| m.ts).unwrap_or(0),
        })
    }

    /// (client id, client secret) from the first file that has an id for the provider:
    /// the user's own oauth_clients.json in the data folder, then the ones built into the program.
    pub(crate) fn client(&self, provider: &str) -> Result<(String, Option<String>), String> {
        // A choice made for this provider on the sign-in credentials card wins: "builtin" or "own".
        let chosen = self.settings.relock()["oauth_modes"][provider].as_str().map(str::to_string);
        match chosen.as_deref() {
            Some("builtin") => {
                return builtin_client(provider).ok_or_else(|| format!("This build has no built-in {provider} credentials. Enter your own."));
            }
            Some("own") => {
                let stash = self.data_dir.join("oauth_clients.own.json");
                let active = self.data_dir.join("oauth_clients.json");
                if let Some(c) = read_client(&[stash], provider).or_else(|| read_client(&[active], provider)) {
                    return Ok(c);
                }
                return Err(format!("Add your {provider} client ID in the sign-in credentials."));
            }
            _ => {}
        }
        // 1. the person's own ids (oauth_clients.json in the profile folder), 2. the ones built into the program
        let own = self.data_dir.join("oauth_clients.json");
        if let Some(c) = read_client(std::slice::from_ref(&own), provider) {
            return Ok(c);
        }
        if let Some(c) = builtin_client(provider) {
            return Ok(c);
        }
        if !own.exists() {
            let _ = std::fs::write(&own, CLIENTS_TEMPLATE);
        }
        Err(format!("Add your {provider} client ID to {}", own.display()))
    }

    fn read_json_file(path: &std::path::Path) -> Value {
        std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}))
    }

    /// The person's own client ids: the saved copy, or (before the card was ever used) what they put into
    /// oauth_clients.json by hand, so switching to the built-in ones never loses them.
    fn own_clients(&self) -> Value {
        let stash = self.data_dir.join("oauth_clients.own.json");
        let path = if stash.exists() { stash } else { self.data_dir.join("oauth_clients.json") };
        Self::read_json_file(&path)
    }

    /// What the sign-in setup card shows: which source is used, the person's own client ids (never the
    /// secrets, only whether one is saved) and which providers have credentials built into the program (never their values).
    fn oauth_setup_view(&self) -> Value {
        let own = self.own_clients();
        let (mut own_v, mut built) = (json!({}), json!({}));
        for p in OAUTH_PROVIDERS {
            own_v[p] = json!({ "client_id": own[p]["client_id"].as_str().unwrap_or(""), "has_secret": !own[p]["client_secret"].as_str().unwrap_or("").is_empty(), "checked": own[p]["checked"].as_bool().unwrap_or(false) });
            built[p] = json!(builtin_client(p).is_some());
        }
        let any_built = OAUTH_PROVIDERS.iter().any(|p| built[*p].as_bool() == Some(true));
        let has_own_ids = OAUTH_PROVIDERS.iter().any(|p| !own[*p]["client_id"].as_str().unwrap_or("").is_empty());
        let mode = match self.settings.relock()["oauth_mode"].as_str() {
            Some(m @ ("own" | "builtin")) => m.to_string(),
            _ if has_own_ids => "own".to_string(),
            _ => (if any_built { "builtin" } else { "own" }).to_string(),
        };
        // one source per provider: the saved choice, else derived from the older single "mode"
        let saved_modes = self.settings.relock()["oauth_modes"].clone();
        let mut modes = json!({});
        for p in OAUTH_PROVIDERS {
            let own_has = !own[p]["client_id"].as_str().unwrap_or("").is_empty();
            let b = built[p].as_bool() == Some(true);
            let m = match saved_modes[p].as_str() {
                Some(m @ ("own" | "builtin")) => m.to_string(),
                _ if mode == "builtin" && b => "builtin".to_string(),
                _ if own_has || !b => "own".to_string(),
                _ => "builtin".to_string(),
            };
            modes[p] = json!(m);
        }
        let redirect = self.settings.relock()["oauth_redirect"].clone();
        let redirect = if redirect.is_object() { redirect } else { json!({}) };
        json!({ "mode": mode, "modes": modes, "own": own_v, "builtin": built, "redirect": redirect })
    }

    /// Tries the typed server settings: signs in to the incoming server (IMAP or POP3; must work) and to the SMTP
    /// server (reported separately). Nothing is saved.
    fn verify_imap(&self, params: &Value) -> Result<Verified, String> {
        let existing = params["id"].as_str().and_then(|id| self.store.relock().account(id).cloned()).filter(|a| crate::store::is_password_provider(&a.provider));
        let protocol = protocol_of(params, existing.as_ref());
        let (email, srv, typed) = parse_imap_input(params, existing.as_ref())?;
        let password = match (typed, &existing) {
            (Some(p), _) => p,
            (None, Some(a)) => self.store.relock().refresh_token(&a.id).ok_or("The saved password cannot be read. Enter it again.")?,
            (None, None) => return Err("Enter the password.".into()),
        };
        let login = if srv.username.is_empty() { email.clone() } else { srv.username.clone() };
        let starttls = srv.imap_security == "starttls";
        if protocol == "pop3" {
            let p = pop3_client::connect(&srv.imap_host, srv.imap_port, starttls, &login, &password).map_err(|e| format!("Incoming mail (POP3): {e}"))?;
            let _ = p.quit();
        } else {
            let mut s = imap_client::connect_password(&srv.imap_host, srv.imap_port, starttls, &login, &password).map_err(|e| format!("Incoming mail (IMAP): {e}"))?;
            let _ = s.logout();
        }
        let sec = if srv.smtp_security == "starttls" { Security::StartTls } else { Security::Wrapper };
        let smtp = smtp::test_login(&srv.smtp_host, srv.smtp_port, sec, &login, &password, smtp::Auth::Password).map_err(|e| format!("Outgoing mail (SMTP): {e}"));
        Ok(Verified { existing, protocol, email, srv, password, smtp })
    }

    /// params: { id?, protocol?: "imap" | "pop3", email, username?, password?, imap_* or pop3_* (host, port, security),
    ///           pop3_delete?, smtp_host, smtp_port, smtp_security } -> { imap: true, protocol, smtp: bool, smtp_error }
    fn check_imap_account(&self, params: &Value) -> Result<Value, String> {
        let v = self.verify_imap(params)?;
        Ok(json!({ "imap": true, "protocol": v.protocol, "smtp": v.smtp.is_ok(), "smtp_error": v.smtp.err().unwrap_or_default() }))
    }

    /// Same parameters; the incoming sign-in must work. Saves the account (the password is kept protected), starts
    /// watching (IMAP) and syncing it. An SMTP problem does not stop the account from being added: it is reported.
    fn save_imap_account(self: &Arc<Self>, params: &Value) -> Result<Value, String> {
        let v = self.verify_imap(params)?;
        let id = self.store.relock().save_password_account(v.protocol, v.existing.as_ref().map(|a| a.id.as_str()), &v.email, Some(&v.password), v.srv)?;
        self.start_idle(&id);
        self.start_sync(Some(&id));
        Ok(json!({ "id": id, "protocol": v.protocol, "smtp": v.smtp.is_ok(), "smtp_error": v.smtp.err().unwrap_or_default() }))
    }

    /// params: { provider, client_id, client_secret? } - asks the provider's token server about the client with a
    /// made-up authorization code: "the code is wrong" means the client id (and secret) are accepted. A blank
    /// secret uses the saved one. Nothing is signed in and nothing is saved.
    fn check_oauth_client(&self, params: &Value) -> Result<(), String> {
        let provider = params["provider"].as_str().unwrap_or("");
        let cfg = oauth_provider(provider).and_then(|p| p.config()).ok_or("unknown provider")?;
        let id = params["client_id"].as_str().unwrap_or("").trim();
        if id.is_empty() {
            return Err("Enter the client ID first.".into());
        }
        if id.len() > 300 || id.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("A client ID cannot contain spaces.".into());
        }
        if provider == "gmail" && !id.ends_with(".apps.googleusercontent.com") {
            return Err("A Google client ID ends with .apps.googleusercontent.com.".into());
        }
        if provider == "outlook" && !is_guid(id) {
            return Err("A Microsoft application ID looks like 00000000-0000-0000-0000-000000000000.".into());
        }
        let typed = params["client_secret"].as_str().unwrap_or("").trim().to_string();
        let secret = if provider == "outlook" {
            String::new()
        } else if !typed.is_empty() {
            typed
        } else {
            self.own_clients()[provider]["client_secret"].as_str().unwrap_or("").to_string()
        };
        match http::exchange_code(cfg.token_url, id, (!secret.is_empty()).then_some(secret.as_str()), "dockium-check", &"x".repeat(43), "http://127.0.0.1") {
            Ok(_) => Ok(()), // cannot happen with a made-up code
            Err(e) => read_check_answer(provider, &e),
        }
    }

    /// The fixed https return address for a provider, if there is one: the one typed on the credentials card,
    /// if any.
    fn redirect_for(&self, provider: &str) -> Option<String> {
        let typed = self.settings.relock()["oauth_redirect"][provider].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        typed
    }

    /// params: { provider } - the same check as check_oauth_client, for the credentials built into the program.
    /// The page runs it by itself when "Built-in" is chosen; a failure never stops anyone from going on.
    fn check_builtin_client(&self, params: &Value) -> Result<(), String> {
        let provider = params["provider"].as_str().unwrap_or("");
        let cfg = oauth_provider(provider).and_then(|p| p.config()).ok_or("unknown provider")?;
        let Some((id, secret)) = builtin_client(provider) else {
            return Err("This build has no built-in credentials for this provider.".into());
        };
        match http::exchange_code(cfg.token_url, &id, secret.as_deref(), "dockium-check", &"x".repeat(43), "http://127.0.0.1") {
            Ok(_) => Ok(()), // cannot happen with a made-up code
            Err(e) => read_check_answer(provider, &e),
        }
    }

    /// params: { mode: "builtin" | "own", own?: { gmail: { client_id, client_secret }, outlook: { client_id } } }
    /// The person's own ids are kept in oauth_clients.own.json (a blank secret keeps the saved one, a blank id
    /// forgets that provider); the file the engine reads, oauth_clients.json, holds them only in "own" mode,
    /// so the credentials built into the program are used otherwise.
    fn set_oauth_setup(&self, params: &Value) -> Result<Value, String> {
        // params.modes (new): { provider: "builtin" | "own" } chooses the source for each provider on its own;
        // params.mode (older): one choice for all of them.
        let modes_in = params["modes"].as_object().cloned();
        let mode = match (&modes_in, params["mode"].as_str()) {
            (Some(m), _) => {
                if m.values().any(|v| v.as_str() == Some("own")) {
                    "own"
                } else {
                    "builtin"
                }
            }
            (None, Some(m)) => m,
            _ => "",
        };
        if mode != "builtin" && mode != "own" {
            return Err("mode must be builtin or own".into());
        }
        let field = |s: &str| -> Result<String, String> {
            let t = s.trim();
            if t.len() > 300 || t.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err("A client ID or secret cannot contain spaces and must be shorter than 300 characters.".into());
            }
            Ok(t.to_string())
        };
        let own_path = self.data_dir.join("oauth_clients.own.json");
        let mut own = self.own_clients();
        if let Some(inp) = params["own"].as_object() {
            for p in OAUTH_PROVIDERS {
                let Some(e) = inp.get(p) else { continue };
                let id = field(e["client_id"].as_str().unwrap_or(""))?;
                if id.is_empty() {
                    own[p] = json!({ "client_id": "", "client_secret": "" });
                    continue;
                }
                let typed = field(e["client_secret"].as_str().unwrap_or(""))?;
                let secret = if p == "outlook" { String::new() } else if typed.is_empty() { own[p]["client_secret"].as_str().unwrap_or("").to_string() } else { typed };
                // "checked": the page says so after a successful check; an unchanged id keeps what it had
                let was_same = own[p]["client_id"].as_str() == Some(id.as_str());
                let checked = e["checked"].as_bool().unwrap_or(was_same && own[p]["checked"].as_bool().unwrap_or(false));
                own[p] = json!({ "client_id": id, "client_secret": secret, "checked": checked });
            }
        }
        let has_own = OAUTH_PROVIDERS.iter().any(|p| !own[*p]["client_id"].as_str().unwrap_or("").is_empty());
        if modes_in.is_none() && mode == "own" && !has_own {
            return Err("Enter at least one client ID, or choose the built-in credentials.".into());
        }
        // params.redirect: { provider: "https://..." } - a fixed return address (empty = none); nothing is changed if one is not https
        let mut redirects = self.settings.relock()["oauth_redirect"].clone();
        if !redirects.is_object() {
            redirects = json!({});
        }
        if let Some(m) = params["redirect"].as_object() {
            for (k, v) in m {
                let v = v.as_str().unwrap_or("").trim();
                if !v.is_empty() && !v.starts_with("https://") {
                    return Err("The redirect address must start with https://".into());
                }
                if v.is_empty() {
                    redirects.as_object_mut().unwrap().remove(k);
                } else {
                    redirects[k.as_str()] = json!(v);
                }
            }
        }
        let mut modes_v = json!({});
        for p in OAUTH_PROVIDERS {
            let m = modes_in.as_ref().and_then(|m| m.get(p)).and_then(Value::as_str).filter(|m| *m == "own" || *m == "builtin").unwrap_or(mode);
            if modes_in.is_some() && m == "builtin" && builtin_client(p).is_none() {
                return Err(format!("This build has no built-in credentials for {p}. Enter your own."));
            }
            modes_v[p] = json!(m);
        }
        if modes_in.is_none() && mode == "builtin" && !self.oauth_setup_view()["builtin"].as_object().is_some_and(|b| b.values().any(|v| v.as_bool() == Some(true))) {
            return Err("This build has no built-in credentials. Enter your own.".into());
        }
        let pretty = |v: &Value| serde_json::to_string_pretty(v).unwrap_or_default();
        std::fs::write(&own_path, pretty(&own)).map_err(|e| e.to_string())?;
        // the file the engine reads by hand-edit compatibility: the person's ids only for providers set to "own"
        let mut active_v: Value = serde_json::from_str(CLIENTS_TEMPLATE).unwrap_or_else(|_| json!({}));
        for p in OAUTH_PROVIDERS {
            if modes_v[p].as_str() == Some("own") && !own[p].is_null() {
                active_v[p] = own[p].clone();
            }
        }
        let active = pretty(&active_v);
        std::fs::write(self.data_dir.join("oauth_clients.json"), active).map_err(|e| e.to_string())?;
        {
            let mut st = self.settings.relock();
            st["oauth_mode"] = json!(mode);
            st["oauth_modes"] = modes_v.clone();
            st["oauth_redirect"] = redirects.clone();
            let _ = std::fs::write(self.data_dir.join("settings.json"), st.to_string());
        }
        Ok(self.oauth_setup_view())
    }

    /// Keeps the current wallpaper on disk (the picture and a small description), so it also shows offline.
    fn wallpaper_save(&self, mime: &str, bytes: &[u8], title: &str, day: &str, cat: &str) {
        let _ = std::fs::write(self.data_dir.join("wallpaper.img"), bytes);
        let _ = std::fs::write(self.data_dir.join("wallpaper.json"), json!({ "mime": mime, "title": title, "day": day, "cat": cat }).to_string());
    }

    /// The wallpaper kept on disk as { data_url, title, day }, or null when there is none.
    fn wallpaper_load(&self) -> Value {
        let meta: Option<Value> =
            std::fs::read_to_string(self.data_dir.join("wallpaper.json")).ok().and_then(|s| serde_json::from_str(&s).ok());
        let (Some(m), Ok(bytes)) = (meta, std::fs::read(self.data_dir.join("wallpaper.img"))) else {
            return Value::Null;
        };
        let mime = m["mime"].as_str().unwrap_or("");
        if !["image/jpeg", "image/png", "image/webp", "image/avif"].contains(&mime) {
            return Value::Null;
        }
        json!({ "data_url": http::to_data_url(mime, &bytes), "title": m["title"], "day": m["day"], "cat": m["cat"] })
    }

    pub fn handle(self: &Arc<Self>, method: &str, params: &Value) -> Value {
        let g = |k: &str| params.get(k).and_then(Value::as_str);
        match method {
            "ping" => ok(json!({ "engine": "mailcore", "version": env!("CARGO_PKG_VERSION") })),
            "providers" => ok(json!(["gmail", "outlook"]
                .iter()
                .map(|id| {
                    let cfg = parse_provider(id).and_then(|p| p.config()).unwrap();
                    json!({ "id": id, "imap_host": cfg.imap_host, "smtp_host": cfg.smtp_host })
                })
                .collect::<Vec<_>>())),
            // params: { id }  ->  the saved server settings of a password account (never the password)
            "get_imap_account" => match g("id").and_then(|id| self.store.relock().account(id).cloned()).filter(|a| crate::store::is_password_provider(&a.provider)) {
                Some(a) => {
                    let s = a.server.clone().unwrap_or_default();
                    // the incoming server is given under both names; the page reads the one of the account's protocol
                    ok(json!({ "protocol": a.provider, "email": a.email, "username": s.username,
                               "imap_host": s.imap_host, "imap_port": s.imap_port, "imap_security": s.imap_security,
                               "pop3_host": s.imap_host, "pop3_port": s.imap_port, "pop3_security": s.imap_security, "pop3_delete": s.pop_delete,
                               "smtp_host": s.smtp_host, "smtp_port": s.smtp_port, "smtp_security": s.smtp_security }))
                }
                None => err("not a password account"),
            },
            "check_imap_account" => match self.check_imap_account(params) {
                Ok(v) => ok(v),
                Err(m) => err(&m),
            },
            "save_imap_account" => match self.save_imap_account(params) {
                Ok(v) => ok(v),
                Err(m) => err(&m),
            },
            "list_accounts" => ok(json!(self
                .store
                .lock()
                .unwrap()
                .list()
                .iter()
                .map(|a| json!({ "id": a.id, "provider": a.provider, "email": a.email }))
                .collect::<Vec<_>>())),
            "remove_account" => match g("id") {
                Some(id) => {
                    let removed = self.store.relock().remove(id);
                    let _ = self.cache.remove_account(id);
                    self.cal.remove_account(id);
                    self.tokens.relock().remove(id);
                    {
                        // forget this account's notification / badge switches
                        let mut st = self.settings.relock();
                        if let Some(m) = st["account_prefs"].as_object_mut() {
                            m.remove(id);
                        }
                        let _ = std::fs::write(self.data_dir.join("settings.json"), st.to_string());
                    }
                    ok(json!(removed))
                }
                None => err("id is required"),
            },
            // params: { provider, login_hint?, calendar? }  ->  { flow_id, url }
            // calendar:true (Outlook only) signs in for calendar access alone, as Microsoft wants one resource per request.
            "begin_oauth" => {
                let Some(pname) = g("provider") else { return err("provider is required") };
                let Some(cfg) = oauth_provider(pname).and_then(|p| p.config()) else {
                    return err("unknown provider");
                };
                let (client_id, client_secret) = match self.client(pname) {
                    Ok(c) => c,
                    Err(e) => return err(&e),
                };
                let store = self.store.clone();
                let me = self.clone();
                let prov = pname.to_string();
                let redirect = self.redirect_for(pname);
                let paste = redirect.is_some();
                let started = flow::start(
                    &self.flows,
                    FlowParams {
                        auth_url: cfg.auth_url.into(),
                        token_url: cfg.token_url.into(),
                        scopes: if pname == "outlook" && params.get("calendar").and_then(Value::as_bool) == Some(true) {
                            crate::provider::OUTLOOK_CALENDAR_SIGNIN_SCOPES.iter().map(|s| s.to_string()).collect()
                        } else {
                            cfg.scopes.iter().map(|s| s.to_string()).collect()
                        },
                        client_id,
                        client_secret,
                        login_hint: g("login_hint").map(str::to_string),
                        timeout: Duration::from_secs(300),
                        redirect,
                    },
                    move |tokens, email| {
                        let rt = tokens.refresh_token.ok_or("the provider sent no refresh token")?;
                        let id = store.relock().add_or_replace(&prov, &email, &rt)?;
                        me.start_idle(&id);
                        Ok(id)
                    },
                );
                match started {
                    // paste:true = a fixed return address is used, so the page offers a box to paste the final address into
                    Ok((flow_id, url)) => ok(json!({ "flow_id": flow_id, "url": url, "paste": paste })),
                    Err(e) => err(&e),
                }
            }
            // params: { flow_id, url } - the address the browser ended on after signing in (https://localhost/?code=...)
            "oauth_paste" => match (g("flow_id"), g("url")) {
                (Some(id), Some(u)) => match self.flows.paste(id, u) {
                    Ok(()) => ok(json!(true)),
                    Err(m) => err(&m),
                },
                _ => err("flow_id and url are required"),
            },
            // -> { mode, own: { provider: { client_id, has_secret } }, builtin: { provider: bool } }
            "oauth_setup" => ok(self.oauth_setup_view()),
            // params: { provider, client_id, client_secret? } -> ok when the provider accepts the client
            "check_oauth_client" => match self.check_oauth_client(params) {
                Ok(()) => ok(json!({ "valid": true })),
                Err(m) => err(&m),
            },
            // params: { provider } -> ok when the provider accepts the built-in client
            "check_builtin_client" => match self.check_builtin_client(params) {
                Ok(()) => ok(json!({ "valid": true })),
                Err(m) => err(&m),
            },
            // params: { mode, own? }  see set_oauth_setup
            "set_oauth_setup" => match self.set_oauth_setup(params) {
                Ok(v) => ok(v),
                Err(m) => err(&m),
            },
            "oauth_status" => match g("flow_id").and_then(|id| self.flows.get(id)) {
                Some(FlowState::Waiting) => ok(json!({ "state": "waiting" })),
                Some(FlowState::Done { email, .. }) => ok(json!({ "state": "done", "email": email })),
                Some(FlowState::Failed(e)) => ok(json!({ "state": "failed", "error": e })),
                None => err("unknown flow"),
            },
            // params: { account_id? }  Starts a background sync.
            "sync_now" => {
                match g("account_id") {
                    Some(id) if self.is_rss(id) => self.rss_start(id, true), // asked for: fetch the feeds now
                    other => self.start_sync(other),
                }
                ok(json!(true))
            }
            // params: { account_id }  Fetches the next older messages (50 per folder) of a mail account
            // now; answers { added }. 0 = there is nothing older.
            "load_more" => match g("account_id") {
                Some(id) if !self.is_rss(id) => match self.load_more(id) {
                    Ok(n) => ok(json!({ "added": n })),
                    Err(m) => err(&m),
                },
                _ => err("account_id of a mail account is required"),
            },
            "sync_status" => {
                let st = self.status.relock();
                let map: serde_json::Map<String, Value> = st
                    .iter()
                    .map(|(id, s)| {
                        (
                            id.clone(),
                            json!({ "syncing": s.syncing, "last_ok": s.last_ok, "error": s.error,
                                    "send_error": s.send_error, "outbox": self.cache.pending_outbox(id).len() }),
                        )
                    })
                    .collect();
                ok(Value::Object(map))
            }
            // params: { account_id?, folder? ("all"|"inbox"|"unread"|"spam"|"sent"|"trash"), search?, limit? }
            "list_messages" => {
                let q = Query {
                    account_id: g("account_id").map(str::to_string),
                    folder: g("folder").unwrap_or("all").to_string(),
                    search: g("search").map(str::to_string),
                    limit: params.get("limit").and_then(Value::as_u64).unwrap_or(500) as usize,
                };
                ok(json!(self.cache.list(&q)))
            }
            // params: { account_id, folder, uid }
            "get_message" => {
                let (Some(acct), Some(folder), Some(uid)) = (g("account_id"), g("folder"), params.get("uid").and_then(as_uid)) else {
                    let missing: Vec<&str> = [("account_id", g("account_id").is_none()), ("folder", g("folder").is_none()), ("uid", params.get("uid").and_then(as_uid).is_none())]
                        .into_iter()
                        .filter_map(|(n, m)| m.then_some(n))
                        .collect();
                    return err(&format!("get_message needs account_id, folder and uid (missing or invalid: {})", missing.join(", ")));
                };
                let uid = uid as u32;
                let load_images = params.get("load_images").and_then(Value::as_bool).unwrap_or(false);
                let all_images = params.get("all_images").and_then(Value::as_bool).unwrap_or(false);
                if let Some(b) = self.cache.body(acct, folder, uid) {
                    return ok(self.message_json(acct, folder, uid, b.text, b.html, &b.attachments, load_images, all_images));
                }
                let Some(name) = self.cache.folder_name(acct, folder) else {
                    return err("unknown folder");
                };
                let fetched = if self.is_pop3(acct) {
                    self.open_pop3(acct).and_then(|mut p| {
                        let r = pop3_sync::fetch_body(&mut p, &self.cache, acct, uid);
                        let _ = p.quit();
                        r
                    })
                } else {
                    self.open_session(acct).and_then(|mut s| {
                        let r = mail_sync::fetch_body(&mut s, &name, uid);
                        let _ = s.logout();
                        r
                    })
                };
                match fetched {
                    Ok(t) => {
                        let atts = serde_json::to_string(&t.attachments).unwrap_or_else(|_| "[]".into());
                        let _ = self.cache.set_body(acct, folder, uid, &t.text, t.html.as_deref(), &atts);
                        ok(self.message_json(acct, folder, uid, t.text, t.html, &atts, load_images, all_images))
                    }
                    Err(_) => err("This message has not been downloaded yet and you seem to be offline."),
                }
            }
            // params: { refs: [{account_id, folder, uid}], read }  Works offline; sent at the next sync.
            "set_read" => {
                let read = params.get("read").and_then(Value::as_bool).unwrap_or(true);
                let Some(refs) = params.get("refs").and_then(Value::as_array) else {
                    return err("refs is required");
                };
                let mut accounts = std::collections::HashSet::new();
                let mut n = 0;
                for r in refs {
                    let (Some(a), Some(f), Some(u)) = (r["account_id"].as_str(), r["folder"].as_str(), as_uid(&r["uid"])) else { continue };
                    let _ = self.cache.set_unread(a, f, u as u32, !read);
                    if self.is_rss(a) {
                        n += 1;
                        continue; // feed items live only on this computer
                    }
                    if self.is_pop3(a) {
                        n += 1;
                        continue; // POP3 has no read flags: read / unread lives only here
                    }
                    let _ = self.cache.add_op(a, f, u as u32, if read { "seen" } else { "unseen" }, "");
                    accounts.insert(a.to_string());
                    n += 1;
                }
                for a in accounts {
                    self.start_sync(Some(&a));
                }
                ok(json!(n))
            }
            // params: { refs: [{account_id, folder, uid}], to: "inbox" | "trash" | "spam" }
            "move_messages" => {
                let Some(to) = g("to").filter(|t| ["inbox", "trash", "spam"].contains(t)) else {
                    return err("to must be inbox, trash or spam");
                };
                let Some(refs) = params.get("refs").and_then(Value::as_array) else {
                    return err("refs is required");
                };
                let mut accounts = std::collections::HashSet::new();
                let mut n = 0;
                for r in refs {
                    let (Some(a), Some(f), Some(u)) = (r["account_id"].as_str(), r["folder"].as_str(), as_uid(&r["uid"])) else { continue };
                    if f == to {
                        continue;
                    }
                    if self.is_rss(a) {
                        // a deleted feed item is kept out of sight (so the next fetch does not bring it back)
                        self.cache.move_message(a, f, "rss_trash", u as u32);
                        n += 1;
                        continue;
                    }
                    if self.is_pop3(a) {
                        // POP3 has no folders: Trash and Spam are kept only here
                        self.cache.move_message(a, f, to, u as u32);
                        n += 1;
                        continue;
                    }
                    let _ = self.cache.add_op(a, f, u as u32, "move", to);
                    let _ = self.cache.delete_uids(a, f, &[u as u32]); // gone from view at once
                    accounts.insert(a.to_string());
                    n += 1;
                }
                for a in accounts {
                    self.start_sync(Some(&a));
                }
                ok(json!(n))
            }
            // params: { account_id, to: [..], cc?: [..], subject, body, html?, in_reply_to?, references?, attachments? }
            "send_mail" => {
                let Some(acct) = g("account_id") else { return err("account_id is required") };
                let email = self.store.relock().list().iter().find(|a| a.id == acct).map(|a| a.email.clone());
                let Some(email) = email else { return err("unknown account") };
                let list = |k: &str| -> Vec<String> {
                    params.get(k).and_then(Value::as_array).map(|v| v.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
                };
                let o = smtp::Outgoing {
                    from: email.clone(),
                    to: list("to"),
                    cc: list("cc"),
                    subject: g("subject").unwrap_or("").to_string(),
                    body: g("body").unwrap_or("").to_string(),
                    html: g("html").map(str::to_string).filter(|h| !h.trim().is_empty()),
                    in_reply_to: g("in_reply_to").map(str::to_string),
                    references: g("references").map(str::to_string),
                    attachments: match decode_attachments(params.get("attachments")) {
                        Ok(a) => a,
                        Err(e) => return err(&e),
                    },
                };
                match smtp::build_message(&o) {
                    Ok((raw, rcpts)) => {
                        if let Err(e) = self.cache.add_outbox(acct, &email, &rcpts, &raw) {
                            return err(&e);
                        }
                        self.start_sync(Some(acct));
                        ok(json!({ "queued": true }))
                    }
                    Err(e) => err(&e),
                }
            }
            // params: { account_id, folder, uid, index }  Saves one attachment into the Downloads folder.
            "save_attachment" => {
                let (Some(acct), Some(folder), Some(uid), Some(index)) =
                    (g("account_id"), g("folder"), params.get("uid").and_then(as_uid), params.get("index").and_then(Value::as_u64)) else {
                    return err("account_id, folder, uid and index are required");
                };
                let Some(name) = self.cache.folder_name(acct, folder) else { return err("unknown folder") };
                let raw = if self.is_pop3(acct) {
                    self.open_pop3(acct).and_then(|mut p| {
                        let r = pop3_sync::fetch_raw(&mut p, &self.cache, acct, uid as u32);
                        let _ = p.quit();
                        r
                    })
                } else {
                    self.open_session(acct).and_then(|mut s| {
                        let r = mail_sync::fetch_raw(&mut s, &name, uid as u32);
                        let _ = s.logout();
                        r
                    })
                };
                let Ok(raw) = raw else {
                    return err("Could not download the attachment (are you offline?).");
                };
                let Some((fname, _mime, bytes)) = html_mail::extract_attachment(&raw, index as usize) else {
                    return err("That attachment is no longer in the message.");
                };
                match files::save_file(&files::downloads_dir(&self.data_dir), &fname, &bytes) {
                    Ok(p) => ok(json!({ "path": p.display().to_string(), "name": p.file_name().map(|n| n.to_string_lossy().to_string()), "size": bytes.len() })),
                    Err(e) => err(&format!("Could not save the file: {e}")),
                }
            }
            "get_settings" => ok(self.settings.relock().clone()),
            // params: { notifications?: bool }
            "set_settings" => {
                let mut st = self.settings.relock();
                if let Some(b) = params.get("notifications").and_then(Value::as_bool) {
                    st["notifications"] = json!(b);
                }
                if let Some(b) = params.get("calendar_notifications").and_then(Value::as_bool) {
                    st["calendar_notifications"] = json!(b);
                }
                // global switches: notifications for new RSS items, and the unread badge
                for key in ["rss_notifications", "badge"] {
                    if let Some(b) = params.get(key).and_then(Value::as_bool) {
                        st[key] = json!(b);
                    }
                }
                // params: { account_prefs?: { <account id>: { notify?: bool, badge?: bool } } } (missing = on)
                if let Some(Value::Object(m)) = params.get("account_prefs") {
                    if !st["account_prefs"].is_object() {
                        st["account_prefs"] = json!({});
                    }
                    for (id, p) in m.iter().take(200) {
                        for key in ["notify", "badge"] {
                            if let Some(b) = p.get(key).and_then(Value::as_bool) {
                                st["account_prefs"][id.as_str()][key] = json!(b);
                            }
                        }
                    }
                }
                // RSS: default minutes between fetches of a feed
                if let Some(n) = params.get("rss_default_mins").and_then(Value::as_i64).filter(|n| (1..=1440).contains(n)) {
                    st["rss_default_mins"] = json!(n);
                }
                // minutes east of UTC, sent by the page (the engine has no time zone database)
                if let Some(n) = params.get("tz").and_then(Value::as_i64).filter(|n| (-840..=840).contains(n)) {
                    st["tz"] = json!(n);
                }
                let _ = std::fs::write(self.data_dir.join("settings.json"), st.to_string());
                ok(st.clone())
            }
            // params: { since?: number }  What the browser asks every few seconds: the unread
            // total, and the new mail since the last cursor (nothing on the first call).
            "notify_poll" => {
                let (mail_on, rss_on, badge_on, prefs) = {
                    let st = self.settings.relock();
                    (
                        st["notifications"].as_bool().unwrap_or(true),
                        st["rss_notifications"].as_bool().unwrap_or(true),
                        st["badge"].as_bool().unwrap_or(true),
                        st["account_prefs"].clone(),
                    )
                };
                // a switch that was never set counts as on
                let pref = |id: &str, key: &str| prefs[id][key].as_bool().unwrap_or(true);
                let cursor = self.cache.max_event_id();
                // account id -> (email, provider)
                let accounts: HashMap<String, (String, String)> =
                    self.store.relock().list().iter().map(|a| (a.id.clone(), (a.email.clone(), a.provider.clone()))).collect();
                let events = match params.get("since").and_then(Value::as_i64) {
                    Some(since) if mail_on || rss_on => self.cache.events_since_sent(since, 20),
                    _ => vec![],
                };
                // mail follows "notifications", RSS items follow "rss_notifications", and each account can be switched off
                let events: Vec<(i64, String, String, String, i64)> = events
                    .into_iter()
                    .filter(|(_, acct, _, _, _)| {
                        let rss = accounts.get(acct).is_some_and(|(_, p)| p == "rss");
                        (if rss { rss_on } else { mail_on }) && pref(acct, "notify")
                    })
                    .collect();
                // the badge: off globally = 0, otherwise every account that has not been switched off
                let total: u32 = if badge_on {
                    self.cache.unread_counts().iter().filter(|(a, _)| pref(a, "badge")).map(|(_, n)| *n).sum()
                } else {
                    0
                };
                // calendar reminders that are due now: [{ key, title, message, calendar, start, all_day }]
                let calendar = self.calendar_due_now();
                ok(json!({
                    "total": total, "cursor": cursor, "enabled": mail_on || rss_on, "calendar": calendar,
                    "events": events.into_iter().map(|(id, acct, from, subject, sent)| json!({
                        "id": id, "account": accounts.get(&acct).map(|(e, _)| e.clone()).unwrap_or_default(), "from": from, "subject": subject, "sent": sent
                    })).collect::<Vec<_>>(),
                }))
            }
            "unread_counts" => {
                let counts = self.cache.unread_counts();
                let total: u32 = counts.iter().map(|(_, n)| n).sum();
                let map: serde_json::Map<String, Value> = counts.into_iter().map(|(a, n)| (a, json!(n))).collect();
                ok(json!({ "counts": map, "total": total }))
            }
            // The wallpaper kept on disk -> { data_url, title, day } or null. Works offline.
            "wallpaper_cached" => ok(self.wallpaper_load()),
            // A new Bing wallpaper (params: { day?: "YYYY-MM-DD", the page's local date }) -> { data_url, title, day }.
            // The engine downloads it because the page may not load remote images, and keeps it on disk;
            // when this fails (for example offline) the one on disk is left alone.
            "bing_wallpaper" => match http::bing_wallpaper() {
                Ok((mime, bytes, title)) => {
                    let day: String = g("day").unwrap_or("").chars().filter(|c| c.is_ascii_digit() || *c == '-').take(10).collect();
                    self.wallpaper_save(&mime, &bytes, &title, &day, "bing");
                    ok(json!({ "data_url": http::to_data_url(&mime, &bytes), "title": title, "day": day, "cat": "bing" }))
                }
                Err(e) => err(&format!("Could not get a wallpaper: {e}")),
            },
            // A new wallpaper of one topic (params: { cat: "nature" | "games" | "science" | "astronomy" | "vehicles" | "anime" |
            // "ruins" | "monuments" | "animals" | "city" | "abstract" | "bing", day?: "YYYY-MM-DD" }) -> { data_url, title, day, cat }.
            // Topic pictures are downloaded in the best quality available (4K first) from wallhaven.cc; if that site cannot be
            // reached, a Bing picture is used instead. Kept on disk like the Bing one; on failure the one on disk is left alone.
            "wallpaper_new" => {
                let cat: String = g("cat").unwrap_or("nature").chars().filter(|c| c.is_ascii_lowercase()).take(16).collect();
                let day: String = g("day").unwrap_or("").chars().filter(|c| c.is_ascii_digit() || *c == '-').take(10).collect();
                let got = if cat == "bing" {
                    http::bing_wallpaper()
                } else {
                    http::topic_wallpaper(&cat).or_else(|e| http::bing_wallpaper().map(|(m, b, t)| (m, b, format!("{t} (Bing; {e})"))))
                };
                match got {
                    Ok((mime, bytes, title)) => {
                        self.wallpaper_save(&mime, &bytes, &title, &day, &cat);
                        ok(json!({ "data_url": http::to_data_url(&mime, &bytes), "title": title, "day": day, "cat": cat }))
                    }
                    Err(e) => err(&format!("Could not get a wallpaper: {e}")),
                }
            }
            m if m.starts_with("calendar_") => self.calendar_handle(m, params),
            m if m.starts_with("rss_") => self.rss_handle(m, params),
            _ => err("unknown method"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> Arc<Engine> {
        let d = std::env::temp_dir().join(format!("mailcore-rpc-{}", crate::oauth::random_string(8)));
        Arc::new(Engine::new(d))
    }

    #[test]
    fn message_numbers_survive_the_browsers_float_json() {
        assert_eq!(as_uid(&json!(42)), Some(42));
        assert_eq!(as_uid(&json!(3000000000.0)), Some(3_000_000_000));
        assert_eq!(as_uid(&json!(-1.0)), None);
        assert_eq!(as_uid(&json!(1.5)), None);
        assert_eq!(as_uid(&json!("7")), None);
    }

    #[test]
    fn basics() {
        let e = engine();
        assert_eq!(e.handle("ping", &json!({}))["ok"], true);
        assert_eq!(e.handle("nope", &json!({}))["ok"], false);
        assert_eq!(e.handle("providers", &json!({}))["result"].as_array().unwrap().len(), 3);
        assert_eq!(e.handle("list_accounts", &json!({}))["result"], json!([]));
    }

    #[test]
    fn begin_oauth_needs_a_client_id_and_writes_a_template() {
        let e = engine();
        let r = e.handle("begin_oauth", &json!({ "provider": "gmail" }));
        assert_eq!(r["ok"], false);
        assert!(r["error"].as_str().unwrap().contains("oauth_clients.json"));
        assert!(e.data_dir.join("oauth_clients.json").exists());
        assert_eq!(e.handle("begin_oauth", &json!({ "provider": "aol" }))["ok"], false);
    }

    #[test]
    fn begin_oauth_returns_a_sign_in_url_once_configured() {
        let e = engine();
        std::fs::write(
            e.data_dir.join("oauth_clients.json"),
            r#"{"gmail":{"client_id":"my-id.apps.googleusercontent.com","client_secret":"s"}}"#,
        )
        .unwrap();
        let r = e.handle("begin_oauth", &json!({ "provider": "gmail", "login_hint": "me@gmail.com" }));
        assert_eq!(r["ok"], true);
        let url = r["result"]["url"].as_str().unwrap();
        assert!(url.starts_with("https://accounts.google.com/") && url.contains("my-id.apps.googleusercontent.com"));
        let id = r["result"]["flow_id"].as_str().unwrap();
        assert_eq!(e.handle("oauth_status", &json!({ "flow_id": id }))["result"]["state"], "waiting");
        assert_eq!(e.handle("oauth_status", &json!({ "flow_id": "nope" }))["ok"], false);
    }

    #[test]
    fn mail_methods_work_from_the_cache() {
        use crate::cache::NewMsg;
        let e = engine();
        let m = |uid: u32, unread: bool| NewMsg { uid, from_name: "Sara".into(), from_addr: "s@x.com".into(), subject: format!("Mail {uid}"), ts: 1000 + uid as i64, unread, ..Default::default() };
        e.cache.upsert("a1", "inbox", &[m(1, true), m(2, true)]).unwrap();
        e.cache.set_folder("a1", "inbox", "INBOX", 1).unwrap();
        e.cache.set_body("a1", "inbox", 1, "hello", None, r#"[{"index":0,"name":"a.pdf","mime":"application/pdf","size":3}]"#).unwrap();

        let l = e.handle("list_messages", &json!({ "folder": "all" }));
        assert_eq!(l["result"].as_array().unwrap().len(), 2);
        assert_eq!(l["result"][0]["subject"], "Mail 2"); // newest first
        assert_eq!(e.handle("unread_counts", &json!({}))["result"]["total"], 2);

        let g = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 1 }));
        assert_eq!(g["result"]["text"], "hello");
        assert_eq!(g["result"]["attachments"][0]["name"], "a.pdf");
        assert_eq!(g["result"]["subject"], "Mail 1");
        // not downloaded and no connection: a clear message instead of a hang
        let g2 = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 2 }));
        assert_eq!(g2["ok"], false);

        let r = e.handle("set_read", &json!({ "refs": [{ "account_id": "a1", "folder": "inbox", "uid": 1 }], "read": true }));
        assert_eq!(r["result"], 1);
        assert_eq!(e.handle("unread_counts", &json!({}))["result"]["total"], 1);
        assert_eq!(e.cache.pending_ops("a1").len(), 1);

        // delete: the message leaves the view at once and a move is queued
        let d = e.handle("move_messages", &json!({ "refs": [{ "account_id": "a1", "folder": "inbox", "uid": 2 }], "to": "trash" }));
        assert_eq!(d["result"], 1);
        assert_eq!(e.handle("list_messages", &json!({ "folder": "every" }))["result"].as_array().unwrap().len(), 1);
        assert!(e.cache.pending_ops("a1").iter().any(|o| o.kind == "move" && o.arg == "trash"));
        assert_eq!(e.handle("move_messages", &json!({ "refs": [], "to": "elsewhere" }))["ok"], false);
        // uid 1 was read and uid 2 is gone, so nothing unread is left
        assert_eq!(e.handle("list_messages", &json!({ "folder": "unread" }))["result"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn calendar_methods_save_list_and_remind() {
        let e = engine();
        // the page tells the engine its time zone and the reminder settings
        let st = e.handle("set_settings", &json!({ "tz": 60, "calendar_notifications": true }));
        assert_eq!(st["result"]["tz"].as_i64(), Some(60));
        assert_eq!(e.handle("set_settings", &json!({ "tz": 99999 }))["result"]["tz"], 60, "out of range is ignored");
        // a local event that starts in 20 minutes with a 30 minute reminder is due now
        let soon = crate::caldate::utc_to_local(super::now() + 20 * 60, 60);
        let r = e.handle("calendar_save", &json!({ "event": {
            "title": "Call", "sdate": crate::caldate::fmt_date(soon.0), "stime": crate::caldate::fmt_hm(soon.1), "remind": 30 } }));
        assert_eq!(r["ok"], true, "{r}");
        let id = r["result"]["id"].as_str().unwrap().to_string();
        assert_eq!(e.handle("calendar_save", &json!({ "event": { "title": "x", "sdate": "nope" } }))["ok"], false);
        let l = e.handle("calendar_list", &json!({}));
        assert_eq!((l["result"]["local"].as_array().unwrap().len(), l["result"]["remote"].as_array().unwrap().len()), (1, 0));
        let due = e.handle("notify_poll", &json!({}));
        assert_eq!(due["result"]["calendar"][0]["title"], "Call");
        assert_eq!(e.handle("calendar_due", &json!({}))["result"].as_array().unwrap().len(), 0, "not again within 30 minutes");
        let key = due["result"]["calendar"][0]["key"].as_str().unwrap().to_string();
        assert_eq!(e.handle("calendar_ack", &json!({ "key": key, "action": "snooze" }))["ok"], true);
        // the page finds the tag under "l|<event id>|<days since 1970 of the occurrence>"
        let page_key = format!("l|{}|{}", id, soon.0);
        let l = e.handle("calendar_list", &json!({}));
        assert_eq!(l["result"]["reminders"][page_key.as_str()]["state"], "snoozed", "{l}");
        assert_eq!(e.handle("calendar_ack", &json!({ "key": key, "action": "done" }))["ok"], true);
        let l = e.handle("calendar_list", &json!({}));
        assert_eq!(l["result"]["reminders"][page_key.as_str()]["state"], "done", "{l}");
        assert_eq!(e.handle("calendar_ack", &json!({ "key": key, "action": "nope" }))["ok"], false);
        assert_eq!(e.handle("calendar_ack", &json!({}))["ok"], false);
        // switched off
        e.handle("set_settings", &json!({ "calendar_notifications": false }));
        assert_eq!(e.handle("calendar_due", &json!({}))["result"].as_array().unwrap().len(), 0);
        assert_eq!(e.handle("calendar_delete", &json!({ "id": id }))["result"], true);
        assert_eq!(e.handle("calendar_list", &json!({ "from_ts": 10, "to_ts": 5 }))["ok"], false);
        assert_eq!(e.handle("calendar_nope", &json!({}))["ok"], false);
    }

    #[test]
    fn client_ids_come_from_the_first_file_that_has_one() {
        let d = std::env::temp_dir().join(format!("mailcore-cl-{}", crate::oauth::random_string(8)));
        std::fs::create_dir_all(&d).unwrap();
        let (own, shipped, junk) = (d.join("own.json"), d.join("shipped.json"), d.join("junk.json"));
        std::fs::write(&own, r#"{"gmail":{"client_id":"","client_secret":""}}"#).unwrap();
        std::fs::write(&shipped, r#"{"gmail":{"client_id":"built-in","client_secret":"s"},"outlook":{"client_id":"o"}}"#).unwrap();
        std::fs::write(&junk, "not json").unwrap();
        let files = vec![junk.clone(), own.clone(), shipped.clone(), d.join("missing.json")];
        assert_eq!(read_client(&files, "gmail"), Some(("built-in".into(), Some("s".into()))));
        assert_eq!(read_client(&files, "outlook"), Some(("o".into(), None)));
        assert_eq!(read_client(&files, "yahoo"), None);
        std::fs::write(&own, r#"{"gmail":{"client_id":"mine"}}"#).unwrap();
        assert_eq!(read_client(&[own, shipped], "gmail"), Some(("mine".into(), None)), "the user's own file wins");
    }

    #[test]
    fn html_is_returned_and_remote_images_only_on_request() {
        use crate::cache::NewMsg;
        let e = engine();
        e.cache.upsert("a1", "inbox", &[NewMsg { uid: 1, subject: "News".into(), ..Default::default() }]).unwrap();
        e.cache.set_folder("a1", "inbox", "INBOX", 1).unwrap();
        e.cache.set_body("a1", "inbox", 1, "News text", Some("<p>Hi</p><img src=\"https://127.0.0.1:9/pixel.gif\">"), "[]").unwrap();
        let g = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 1 }));
        assert_eq!(g["result"]["has_remote_images"], true);
        assert!(g["result"]["html"].as_str().unwrap().contains("https://127.0.0.1:9/pixel.gif"));
        // asking for the images: a private address is never fetched, and the picture is dropped
        let g = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 1, "load_images": true }));
        assert_eq!(g["result"]["has_remote_images"], false);
        assert_eq!((g["result"]["images"]["found"].as_u64(), g["result"]["images"]["loaded"].as_u64()), (Some(1), Some(0)));
        assert!(g["result"]["images"]["errors"][0].as_str().unwrap().contains("127.0.0.1"), "the reason is reported");
        assert!(g["result"]["html"].as_str().unwrap().contains("<p>Hi</p>"));
        // pictures that are already in the picture cache load at once, without any network
        e.cache.put_image("https://img.example/logo.png", "image/png", b"x");
        e.cache.set_body("a1", "inbox", 1, "t", Some("<img src=\"https://img.example/logo.png\"><img src=\"https://img.example/logo.png\">"), "[]").unwrap();
        let g = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 1, "load_images": true }));
        assert_eq!(g["result"]["images"]["loaded"], 1);
        assert_eq!(g["result"]["html"].as_str().unwrap().matches("data:image/png;base64,eA==").count(), 2);
        // a mail without HTML
        e.cache.set_body("a1", "inbox", 1, "plain only", None, "[]").unwrap();
        let g = e.handle("get_message", &json!({ "account_id": "a1", "folder": "inbox", "uid": 1 }));
        assert_eq!((g["result"]["html"].is_null(), g["result"]["text"].as_str()), (true, Some("plain only")));
    }

    #[test]
    fn send_mail_accepts_attachments_and_refuses_oversize_ones() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let e = engine();
        let d = decode_attachments(Some(&json!([{ "name": "a.txt", "mime": "text/plain", "data": STANDARD.encode(b"hi") }]))).unwrap();
        assert_eq!((d[0].name.as_str(), d[0].data.as_slice()), ("a.txt", b"hi".as_slice()));
        assert!(decode_attachments(Some(&json!([{ "name": "x", "data": "!!!not base64" }]))).is_err());
        let big = STANDARD.encode(vec![0u8; 13 * 1024 * 1024]);
        let two = json!([{ "name": "1", "data": big }, { "name": "2", "data": big }]);
        assert!(decode_attachments(Some(&two)).unwrap_err().contains("25 MB"));
        assert!(decode_attachments(None).unwrap().is_empty());
        let _ = e; // (sending itself is covered by the SMTP tests)
    }

    #[test]
    fn notify_poll_gives_new_mail_once_and_respects_the_setting() {
        use crate::cache::NewMsg;
        let e = engine();
        e.cache.upsert("a1", "inbox", &[NewMsg { uid: 1, unread: true, ..Default::default() }, NewMsg { uid: 2, unread: true, ..Default::default() }]).unwrap();
        e.cache.add_event("a1", 1, "Sara", "Lunch?", 1);
        e.cache.add_event("a1", 2, "Bob", "Invoice", 1);
        // first call (no cursor): only the cursor and the unread total, no old events
        let r = e.handle("notify_poll", &json!({}));
        assert_eq!((r["result"]["cursor"].as_i64(), r["result"]["total"].as_u64(), r["result"]["events"].as_array().unwrap().len()), (Some(2), Some(2), 0));
        // later calls give what is newer than the cursor
        let r = e.handle("notify_poll", &json!({ "since": 0 }));
        let ev = r["result"]["events"].as_array().unwrap();
        assert_eq!((ev.len(), ev[0]["from"].as_str(), ev[1]["subject"].as_str()), (2, Some("Sara"), Some("Invoice")));
        assert_eq!(e.handle("notify_poll", &json!({ "since": 2 }))["result"]["events"].as_array().unwrap().len(), 0);
        // switched off: no events, and the badge total still works
        assert_eq!(e.handle("set_settings", &json!({ "notifications": false, "rss_notifications": false }))["result"]["notifications"], false);
        let r = e.handle("notify_poll", &json!({ "since": 0 }));
        assert_eq!((r["result"]["enabled"].as_bool(), r["result"]["events"].as_array().unwrap().len(), r["result"]["total"].as_u64()), (Some(false), 0, Some(2)));
        // the setting survives a restart of the engine
        let again = Arc::new(Engine::new(e.data_dir.clone()));
        assert_eq!(again.handle("get_settings", &json!({}))["result"]["notifications"], false);
    }

    #[test]
    fn wallpaper_is_kept_on_disk() {
        let e = engine();
        assert!(e.handle("wallpaper_cached", &json!({}))["result"].is_null());
        e.wallpaper_save("image/jpeg", &[0xff, 0xd8, 0xff, 1, 2], "A title", "2026-11-13", "nature");
        let r = e.handle("wallpaper_cached", &json!({}))["result"].clone();
        assert_eq!((r["title"].as_str(), r["day"].as_str(), r["cat"].as_str()), (Some("A title"), Some("2026-11-13"), Some("nature")));
        assert!(r["data_url"].as_str().unwrap().starts_with("data:image/jpeg;base64,"));
        e.wallpaper_save("text/html", b"<script>", "x", "d", "x");
        assert!(e.handle("wallpaper_cached", &json!({}))["result"].is_null());
    }

    #[test]
    fn account_and_global_switches_filter_events_and_badge() {
        use crate::cache::NewMsg;
        let e = engine();
        for a in ["a1", "a2"] {
            e.cache.upsert(a, "inbox", &[NewMsg { uid: 1, unread: true, ..Default::default() }]).unwrap();
        }
        e.cache.add_event("a1", 1, "Sara", "Lunch?", 1);
        e.cache.add_event("a2", 1, "Bob", "Invoice", 1);
        let poll = |e: &Arc<Engine>| e.handle("notify_poll", &json!({ "since": 0 }))["result"].clone();
        let r = poll(&e);
        assert_eq!((r["events"].as_array().unwrap().len(), r["total"].as_u64()), (2, Some(2)));
        // one account without notifications: its mail is not announced, but still counted
        e.handle("set_settings", &json!({ "account_prefs": { "a1": { "notify": false } } }));
        let r = poll(&e);
        assert_eq!((r["events"].as_array().unwrap().len(), r["events"][0]["from"].as_str(), r["total"].as_u64()), (1, Some("Bob"), Some(2)));
        // one account without badge: announced, but not counted
        e.handle("set_settings", &json!({ "account_prefs": { "a2": { "badge": false } } }));
        assert_eq!(poll(&e)["total"].as_u64(), Some(1));
        // the global badge switch
        e.handle("set_settings", &json!({ "badge": false }));
        assert_eq!(poll(&e)["total"].as_u64(), Some(0));
        // the switches survive a restart, and a removed account's switches are forgotten
        let again = Arc::new(Engine::new(e.data_dir.clone()));
        let st = again.handle("get_settings", &json!({}))["result"].clone();
        assert_eq!((st["badge"].as_bool(), st["account_prefs"]["a1"]["notify"].as_bool()), (Some(false), Some(false)));
        again.handle("remove_account", &json!({ "id": "a1" }));
        assert!(again.handle("get_settings", &json!({}))["result"]["account_prefs"].get("a1").is_none());
    }

    #[test]
    fn load_more_widens_the_window_of_one_account() {
        let e = engine();
        assert_eq!(e.window_for("a1"), WINDOW);
        e.set_extra("a1", LOAD_MORE_STEP);
        assert_eq!(e.window_for("a1"), WINDOW + LOAD_MORE_STEP);
        assert_eq!(e.window_for("a2"), WINDOW, "other accounts keep theirs");
        e.set_extra("a1", 1_000_000);
        assert_eq!(e.window_for("a1"), WINDOW + LOAD_MORE_MAX, "capped");
        assert_eq!(e.handle("load_more", &json!({}))["ok"], false);
    }

    #[test]
    fn oauth_source_can_differ_per_provider() {
        let e = engine();
        let r = e.handle("set_oauth_setup", &json!({ "modes": { "gmail": "own", "outlook": "own" }, "own": { "gmail": { "client_id": "g-id", "client_secret": "s" }, "outlook": { "client_id": "o-id" } } }));
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(r["result"]["modes"]["gmail"], "own");
        assert_eq!(e.client("outlook").unwrap(), ("o-id".to_string(), None));
        // Outlook on built-in while Gmail stays on its own ids: refused when this build has no built-in Outlook id
        let has = builtin_client("outlook").is_some();
        let r = e.handle("set_oauth_setup", &json!({ "modes": { "gmail": "own", "outlook": "builtin" } }));
        assert_eq!(r["ok"], has, "{r}");
        if has {
            assert_eq!(e.client("gmail").unwrap().0, "g-id");
            assert_ne!(e.client("outlook").unwrap().0, "o-id");
            assert_eq!(r["result"]["modes"]["outlook"], "builtin");
        } else {
            assert_eq!(e.client("outlook").unwrap().0, "o-id", "a refused change leaves everything as it was");
            assert_eq!(e.handle("check_builtin_client", &json!({ "provider": "outlook" }))["ok"], false);
        }
    }

    #[test]
    fn oauth_setup_switches_between_own_and_builtin() {
        let e = engine();
        let r = e.handle("set_oauth_setup", &json!({ "mode": "own", "own": { "gmail": { "client_id": "my-id", "client_secret": "s" }, "outlook": { "client_id": "ms-id", "client_secret": "ignored" } } }));
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(e.client("gmail").unwrap(), ("my-id".to_string(), Some("s".to_string())));
        assert_eq!(e.client("outlook").unwrap(), ("ms-id".to_string(), None));
        assert_eq!(r["result"]["own"]["gmail"]["has_secret"], true);
        assert!(r["result"]["own"]["gmail"].get("client_secret").is_none(), "secrets are never sent back");
        // a blank secret keeps the saved one
        e.handle("set_oauth_setup", &json!({ "mode": "own", "own": { "gmail": { "client_id": "other-id", "client_secret": "" } } }));
        assert_eq!(e.client("gmail").unwrap(), ("other-id".to_string(), Some("s".to_string())));
        // built-in: refused when this build has none compiled in (nothing changes), else accepted
        let has_builtin = ["gmail", "outlook"].iter().any(|p| builtin_client(p).is_some());
        let b = e.handle("set_oauth_setup", &json!({ "mode": "builtin" }));
        assert_eq!(b["ok"], has_builtin);
        if has_builtin {
            assert_eq!(e.handle("set_oauth_setup", &json!({ "mode": "own" }))["ok"], true);
        }
        assert_eq!(e.handle("oauth_setup", &json!({}))["result"]["mode"], "own");
        // bad input
        assert_eq!(e.handle("set_oauth_setup", &json!({ "mode": "own", "own": { "gmail": { "client_id": "a b" } } }))["ok"], false);
        assert_eq!(e.handle("set_oauth_setup", &json!({ "mode": "nope" }))["ok"], false);
        // forgetting every id leaves nothing to use in "own" mode
        let r = e.handle("set_oauth_setup", &json!({ "mode": "own", "own": { "gmail": { "client_id": "" }, "outlook": { "client_id": "" } } }));
        assert_eq!(r["ok"], false);
    }

    #[test]
    fn reads_the_answer_to_a_made_up_code() {
        assert!(read_check_answer("gmail", "invalid_grant: Bad Request").is_ok());
        assert!(read_check_answer("outlook", "invalid_request: AADSTS9002313: Invalid request.").is_ok());
        assert!(read_check_answer("gmail", "invalid_client: The OAuth client was not found.").unwrap_err().contains("Google rejected"));
        assert!(read_check_answer("outlook", "invalid_client: AADSTS700016: Application with identifier 'x' was not found").unwrap_err().contains("does not know"));
        assert!(read_check_answer("outlook", "invalid_client: AADSTS7000218: The request body must contain client_assertion or client_secret").unwrap_err().contains("public client"));
        assert!(read_check_answer("outlook", "error sending request: dns error").unwrap_err().contains("offline"));
        assert!(read_check_answer("outlook", "unexpected answer from the token server").unwrap_err().contains("unexpected"));
        assert!(read_check_answer("outlook", "something_odd: no").unwrap_err().contains("Microsoft said"));
        assert!(is_guid("0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0") && !is_guid("not-a-guid") && !is_guid("0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f"));
        // the made-up checks of an id happen before any network call
        let e = engine();
        assert_eq!(e.handle("check_oauth_client", &json!({ "provider": "gmail", "client_id": "abc" }))["ok"], false);
        assert_eq!(e.handle("check_oauth_client", &json!({ "provider": "outlook", "client_id": "abc" }))["ok"], false);
        assert_eq!(e.handle("check_oauth_client", &json!({ "provider": "gmail", "client_id": "" }))["ok"], false);
        assert_eq!(e.handle("check_oauth_client", &json!({ "provider": "nope", "client_id": "x" }))["ok"], false);
    }

    #[test]
    fn typed_imap_settings_are_checked_before_any_connection() {
        let e = engine();
        let base = json!({ "email": "me@x.org", "password": "pw", "imap_host": "imap.x.org", "smtp_host": "smtp.x.org" });
        let with = |k: &str, v: Value| {
            let mut p = base.clone();
            p[k] = v;
            e.handle("check_imap_account", &p)["ok"] == false
        };
        assert!(with("email", json!("nobody")));
        assert!(with("email", json!("a b@x.org")));
        assert!(with("imap_host", json!("bad host!")));
        assert!(with("imap_host", json!("")));
        assert!(with("smtp_host", json!("-x.org")));
        assert!(with("imap_port", json!(0)));
        assert!(with("imap_port", json!(70000)));
        assert!(with("smtp_port", json!("abc")));
        assert!(with("imap_security", json!("none")), "an unencrypted connection is refused");
        assert!(with("password", json!("")), "no password and no saved account");
        // good input is read as typed, with the usual ports as defaults
        let (em, s, pw) = parse_imap_input(&json!({ "email": " me@x.org ", "username": "me", "password": " pw ", "imap_host": "IMAP.X.org", "smtp_host": "smtp.x.org", "smtp_security": "starttls" }), None).unwrap();
        assert_eq!((em.as_str(), pw.as_deref()), ("me@x.org", Some("pw")));
        assert_eq!((s.imap_host.as_str(), s.imap_port, s.smtp_port, s.smtp_security.as_str()), ("imap.x.org", 993, 587, "starttls"));
        assert_eq!(e.handle("get_imap_account", &json!({ "id": "nope" }))["ok"], false);
    }

    #[test]
    fn pop3_settings_come_from_the_pop3_keys_with_pop3_default_ports() {
        let base = json!({ "protocol": "pop3", "email": "me@x.org", "password": "pw", "pop3_host": "POP.x.org", "smtp_host": "smtp.x.org" });
        let (_, s, _) = parse_imap_input(&base, None).unwrap();
        assert_eq!((s.imap_host.as_str(), s.imap_port, s.imap_security.as_str(), s.pop_delete), ("pop.x.org", 995, "ssl", false));
        let mut p = base.clone();
        p["pop3_security"] = json!("starttls");
        p["pop3_delete"] = json!(true);
        let (_, s, _) = parse_imap_input(&p, None).unwrap();
        assert_eq!((s.imap_port, s.imap_security.as_str(), s.pop_delete), (110, "starttls", true));
        p["pop3_security"] = json!("none");
        assert!(parse_imap_input(&p, None).is_err(), "an unencrypted connection is refused");
        // the IMAP keys are not used for a POP3 account, and the page's delete choice means nothing for IMAP
        let e = parse_imap_input(&json!({ "protocol": "pop3", "email": "me@x.org", "imap_host": "imap.x.org", "smtp_host": "smtp.x.org" }), None).unwrap_err();
        assert!(e.contains("POP3"), "{e}");
        let (_, s, _) = parse_imap_input(&json!({ "email": "me@x.org", "imap_host": "imap.x.org", "smtp_host": "smtp.x.org", "pop3_delete": true }), None).unwrap();
        assert!(!s.pop_delete);
        // an account being edited keeps its protocol, whatever the page says
        let a = crate::store::Account { id: "x".into(), provider: "pop3".into(), email: "me@x.org".into(), refresh_token: String::new(), server: None };
        assert_eq!(protocol_of(&json!({ "protocol": "imap" }), Some(&a)), "pop3");
        assert_eq!(protocol_of(&json!({}), None), "imap");
    }

    #[test]
    fn pop3_read_state_and_moves_stay_local_and_queue_nothing() {
        let e = engine();
        let srv = crate::store::ServerSettings { imap_host: "pop.x.org".into(), imap_port: 995, imap_security: "ssl".into(), smtp_host: "smtp.x.org".into(), smtp_port: 465, smtp_security: "ssl".into(), ..Default::default() };
        let id = e.store.relock().save_password_account("pop3", None, "me@x.org", Some("pw"), srv).unwrap();
        let m = crate::cache::NewMsg { uid: 7, from_name: "A".into(), from_addr: "a@x.org".into(), to_addrs: String::new(), cc_addrs: String::new(), message_id: String::new(), subject: "Hi".into(), ts: now(), unread: true };
        e.cache.upsert(&id, "inbox", &[m]).unwrap();
        let refs = json!([{ "account_id": id, "folder": "inbox", "uid": 7 }]);
        assert_eq!(e.handle("set_read", &json!({ "refs": refs, "read": true }))["ok"], true);
        assert!(!e.cache.row(&id, "inbox", 7).unwrap().unread);
        assert_eq!(e.handle("move_messages", &json!({ "refs": refs, "to": "trash" }))["ok"], true);
        assert!(e.cache.row(&id, "inbox", 7).is_none());
        assert!(e.cache.row(&id, "trash", 7).is_some(), "moved to the local Trash, not dropped");
        assert!(e.cache.pending_ops(&id).is_empty(), "there is no server folder to tell");
        // the account is listed with its protocol and its settings can be read back (never the password)
        let list = e.handle("list_accounts", &json!({}));
        assert_eq!(list["result"][0]["provider"], "pop3");
        let got = e.handle("get_imap_account", &json!({ "id": id }));
        assert_eq!((got["result"]["protocol"].as_str(), got["result"]["pop3_host"].as_str(), got["result"]["pop3_port"].as_u64()), (Some("pop3"), Some("pop.x.org"), Some(995)));
        assert!(got["result"].get("password").is_none());
    }
}
