//! End-to-end test of the sync against a small fake IMAP server (no network needed).
use std::{
    collections::BTreeSet,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use mailcore::{cache::Cache, imap_client::XOAuth2, mail_sync, mail_sync::IdleEvent};

struct Msg {
    deleted: bool,
    uid: u32,
    seen: bool,
    raw: Vec<u8>,
}
struct Folder {
    name: &'static str,
    attrs: &'static str,
    validity: u32,
    msgs: Vec<Msg>,
}
/// The folders, plus whether the server knows the MOVE command.
struct World(Vec<Folder>, bool, Vec<String>); // folders, knows MOVE, lines to push to idling clients
impl std::ops::Deref for World {
    type Target = Vec<Folder>;
    fn deref(&self) -> &Vec<Folder> {
        &self.0
    }
}
impl std::ops::DerefMut for World {
    fn deref_mut(&mut self) -> &mut Vec<Folder> {
        &mut self.0
    }
}
type State = Arc<Mutex<World>>;

fn mail(from: &str, subject: &str, body: &str) -> Vec<u8> {
    format!("From: {from}\r\nSubject: {subject}\r\nDate: Mon, 02 Mar 2026 10:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}").into_bytes()
}

fn initial_state() -> State {
    Arc::new(Mutex::new(World(vec![
        Folder { name: "INBOX", attrs: "\\HasNoChildren", validity: 1, msgs: vec![
            Msg { deleted: false, uid: 1, seen: false, raw: mail("Sara <sara@x.com>", "Lunch tomorrow?", "Are you free at one?") },
            Msg { deleted: false, uid: 2, seen: true, raw: mail("=?UTF-8?B?SsO8cmdlbg==?= <j@x.de>", "=?UTF-8?Q?Gr=C3=BC=C3=9Fe?=", "Hallo") },
            Msg { deleted: false, uid: 3, seen: false, raw: mail("news@x.com", "Weekly news", "news") },
        ]},
        Folder { name: "[Gmail]", attrs: "\\Noselect \\HasChildren", validity: 1, msgs: vec![] },
        Folder { name: "[Gmail]/Sent Mail", attrs: "\\HasNoChildren \\Sent", validity: 1, msgs: vec![
            Msg { deleted: false, uid: 1, seen: true, raw: mail("me@x.com", "Re: Invoice", "ok") },
        ]},
        Folder { name: "[Gmail]/Spam", attrs: "\\HasNoChildren \\Junk", validity: 1, msgs: vec![] },
        Folder { name: "[Gmail]/Trash", attrs: "\\HasNoChildren \\Trash", validity: 1, msgs: vec![] },
        Folder { name: "[Gmail]/All Mail", attrs: "\\HasNoChildren \\All", validity: 1, msgs: vec![
            Msg { deleted: false, uid: 1, seen: true, raw: mail("a@x.com", "archived", "x") },
        ]},
    ], true, vec![])))
}

fn uid_set(s: &str) -> Vec<u32> {
    s.split(',').flat_map(|p| match p.split_once(':') {
        Some((a, b)) => (a.parse::<u32>().unwrap()..=b.parse::<u32>().unwrap()).collect::<Vec<_>>(),
        None => vec![p.parse().unwrap()],
    }).collect()
}

fn serve(stream: TcpStream, state: State, good_token: String) {
    let mut out = stream.try_clone().unwrap();
    let mut rd = BufReader::new(stream);
    let _ = write!(out, "* OK IMAP4rev1 fake ready\r\n");
    let mut selected: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        if rd.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let l = line.trim_end().to_string();
        let (tag, rest) = l.split_once(' ').unwrap_or((&l, ""));
        let up = rest.to_ascii_uppercase();
        if up.starts_with("CAPABILITY") {
            let _ = write!(out, "* CAPABILITY IMAP4rev1 AUTH=XOAUTH2\r\n{tag} OK done\r\n");
        } else if up.starts_with("AUTHENTICATE") {
            let _ = write!(out, "+ \r\n");
            let mut resp = String::new();
            rd.read_line(&mut resp).unwrap();
            let decoded = STANDARD.decode(resp.trim()).unwrap_or_default();
            let want = format!("user=me@x.com\u{1}auth=Bearer {good_token}\u{1}\u{1}");
            if decoded == want.as_bytes() {
                let _ = write!(out, "{tag} OK authenticated\r\n");
            } else {
                // Gmail sends an error challenge; the client must answer with an empty line.
                let _ = write!(out, "+ eyJzdGF0dXMiOiI0MDEifQ==\r\n");
                let mut empty = String::new();
                rd.read_line(&mut empty).unwrap();
                let _ = write!(out, "{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n");
            }
        } else if up.starts_with("LIST") {
            for f in state.lock().unwrap().iter() {
                let _ = write!(out, "* LIST ({}) \"/\" \"{}\"\r\n", f.attrs, f.name);
            }
            let _ = write!(out, "{tag} OK done\r\n");
        } else if up.starts_with("SELECT") {
            let name = rest.split('"').nth(1).unwrap_or("");
            let st = state.lock().unwrap();
            match st.iter().position(|f| f.name == name) {
                Some(i) => {
                    selected = Some(i);
                    let f = &st[i];
                    let _ = write!(out, "* {} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY {}] ok\r\n* OK [UIDNEXT 99] ok\r\n* FLAGS (\\Seen \\Deleted)\r\n{tag} OK [READ-WRITE] selected\r\n", f.msgs.len(), f.validity);
                }
                None => {
                    let _ = write!(out, "{tag} NO no such folder\r\n");
                }
            }
        } else if up.starts_with("UID SEARCH") {
            let st = state.lock().unwrap();
            let uids: Vec<String> = st[selected.unwrap()].msgs.iter().map(|m| m.uid.to_string()).collect();
            // Real servers send "* SEARCH" without a trailing space when nothing matches.
            let line = if uids.is_empty() { "* SEARCH".to_string() } else { format!("* SEARCH {}", uids.join(" ")) };
            let _ = write!(out, "{line}\r\n{tag} OK done\r\n");
        } else if up.starts_with("UID FETCH") {
            let parts: Vec<&str> = rest.splitn(3, ' ').collect();
            let set = uid_set(parts[2].split(' ').next().unwrap());
            let items = parts[2].to_ascii_lowercase();
            let st = state.lock().unwrap();
            let f = &st[selected.unwrap()];
            for (i, m) in f.msgs.iter().enumerate().filter(|(_, m)| set.contains(&m.uid)) {
                let flags = if m.seen { "\\Seen" } else { "" };
                let seq = i + 1;
                if items.contains("body.peek[header]") {
                    let end = m.raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
                    let _ = write!(out, "* {seq} FETCH (UID {} FLAGS ({flags}) INTERNALDATE \"02-Mar-2026 10:00:00 +0000\" BODY[HEADER] {{{end}}}\r\n", m.uid);
                    out.write_all(&m.raw[..end]).unwrap();
                    let _ = write!(out, ")\r\n");
                } else if items.contains("body.peek[]") {
                    let _ = write!(out, "* {seq} FETCH (UID {} BODY[] {{{}}}\r\n", m.uid, m.raw.len());
                    out.write_all(&m.raw).unwrap();
                    let _ = write!(out, ")\r\n");
                } else {
                    let _ = write!(out, "* {seq} FETCH (UID {} FLAGS ({flags}))\r\n", m.uid);
                }
            }
            let _ = write!(out, "{tag} OK done\r\n");
        } else if up.starts_with("UID STORE") {
            let parts: Vec<&str> = rest.splitn(4, ' ').collect();
            let set = uid_set(parts[2]);
            let add = parts[3].starts_with('+');
            let deleted_flag = parts[3].contains("Deleted");
            let mut st = state.lock().unwrap();
            let f = &mut st[selected.unwrap()];
            for (i, m) in f.msgs.iter_mut().enumerate().filter(|(_, m)| set.contains(&m.uid)) {
                if deleted_flag {
                    m.deleted = add;
                } else {
                    m.seen = add;
                }
                let _ = write!(out, "* {} FETCH (UID {} FLAGS ({}))\r\n", i + 1, m.uid, if m.seen { "\\Seen" } else { "" });
            }
            let _ = write!(out, "{tag} OK done\r\n");
        } else if up.starts_with("UID MOVE") || up.starts_with("UID COPY") {
            let is_move = up.starts_with("UID MOVE");
            let mut st = state.lock().unwrap();
            if is_move && !st.1 {
                let _ = write!(out, "{tag} BAD unknown command\r\n");
                continue;
            }
            let parts: Vec<&str> = rest.splitn(4, ' ').collect();
            let set = uid_set(parts[2]);
            let dst_name = parts[3].trim_matches('"').to_string();
            let src = selected.unwrap();
            let Some(dst) = st.iter().position(|f| f.name == dst_name) else {
                let _ = write!(out, "{tag} NO [TRYCREATE] no such folder\r\n");
                continue;
            };
            let moved: Vec<(u32, bool, Vec<u8>)> = st[src].msgs.iter().filter(|m| set.contains(&m.uid)).map(|m| (m.uid, m.seen, m.raw.clone())).collect();
            for (_, seen, raw) in moved {
                let next = st[dst].msgs.iter().map(|m| m.uid).max().unwrap_or(0) + 1;
                st[dst].msgs.push(Msg { deleted: false, uid: next, seen, raw });
            }
            if is_move {
                st[src].msgs.retain(|m| !set.contains(&m.uid));
            }
            let _ = write!(out, "{tag} OK done\r\n");
        } else if up.starts_with("UID EXPUNGE") {
            let set = uid_set(rest.splitn(3, ' ').nth(2).unwrap());
            let mut st = state.lock().unwrap();
            let f = &mut st[selected.unwrap()];
            f.msgs.retain(|m| !(m.deleted && set.contains(&m.uid)));
            let _ = write!(out, "{tag} OK done\r\n");
        } else if up == "IDLE" {
            let _ = write!(out, "+ idling\r\n");
            let _ = rd.get_ref().set_read_timeout(Some(Duration::from_millis(50)));
            loop {
                let pushes: Vec<String> = std::mem::take(&mut state.lock().unwrap().2);
                for p in pushes {
                    let _ = write!(out, "{p}\r\n");
                }
                let mut l2 = String::new();
                match rd.read_line(&mut l2) {
                    Ok(0) => return,
                    Ok(_) => {
                        if l2.trim().eq_ignore_ascii_case("DONE") {
                            break;
                        }
                    }
                    Err(_) => {} // timed out: look at the push queue again
                }
            }
            let _ = rd.get_ref().set_read_timeout(None);
            let _ = write!(out, "{tag} OK IDLE terminated\r\n");
        } else if up.starts_with("LOGOUT") {
            let _ = write!(out, "* BYE bye\r\n{tag} OK done\r\n");
            return;
        } else {
            let _ = write!(out, "{tag} BAD unknown command\r\n");
        }
    }
}

fn start_server(state: State, token: &str) -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let token = token.to_string();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let (st, t) = (state.clone(), token.clone());
            std::thread::spawn(move || serve(s, st, t));
        }
    });
    port
}

fn connect(port: u16, token: &str) -> Result<imap::Session<TcpStream>, String> {
    let tcp = TcpStream::connect(("127.0.0.1", port)).unwrap();
    tcp.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut c = imap::Client::new(tcp);
    c.read_greeting().map_err(|e| e.to_string())?;
    c.authenticate("XOAUTH2", &XOAuth2::new("me@x.com", token)).map_err(|(e, _)| e.to_string())
}

fn uids(c: &Cache, kind: &str) -> BTreeSet<u32> {
    c.known_uids("acct", kind).into_iter().collect()
}

#[test]
fn wrong_token_fails_cleanly() {
    let port = start_server(initial_state(), "good");
    let err = connect(port, "bad").err().expect("must fail");
    assert!(err.to_lowercase().contains("invalid credentials") || err.contains("AUTHENTICATIONFAILED") || err.contains("NO"), "{err}");
}

#[test]
fn full_sync_cycle() {
    let state = initial_state();
    let port = start_server(state.clone(), "good");
    let cache = Cache::open_memory().unwrap();

    // 1. first sync: four standard folders, "All Mail" and the \Noselect folder are ignored
    let mut s = connect(port, "good").unwrap();
    let rep = mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert!(rep.errors.is_empty(), "{:?}", rep.errors);
    assert_eq!(rep.new_messages, 4);
    assert!(rep.new_inbox.is_empty(), "the very first sync is not \"new mail\"");
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([1, 2, 3]));
    assert_eq!(uids(&cache, "sent"), BTreeSet::from([1]));
    assert_eq!(cache.folder_name("acct", "sent").as_deref(), Some("[Gmail]/Sent Mail"));
    let r1 = cache.row("acct", "inbox", 1).unwrap();
    assert_eq!((r1.from_name.as_str(), r1.from_addr.as_str(), r1.subject.as_str(), r1.unread), ("Sara", "sara@x.com", "Lunch tomorrow?", true));
    let r2 = cache.row("acct", "inbox", 2).unwrap();
    assert_eq!((r2.from_name.as_str(), r2.subject.as_str(), r2.unread), ("Jürgen", "Grüße", false));
    assert!(r1.ts > 1_700_000_000);

    // 2. reading offline: local change is queued, then pushed at the next sync
    cache.set_unread("acct", "inbox", 1, false).unwrap();
    cache.add_op("acct", "inbox", 1, "seen", "").unwrap();
    mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert!(state.lock().unwrap()[0].msgs[0].seen, "server must now have \\Seen on uid 1");
    assert!(cache.pending_ops("acct").is_empty());
    assert!(!cache.row("acct", "inbox", 1).unwrap().unread);

    // 3. server side changes: new mail, one deleted, one read elsewhere
    {
        let mut st = state.lock().unwrap();
        st[0].msgs.push(Msg { deleted: false, uid: 4, seen: false, raw: mail("new@x.com", "Brand new", "fresh") });
        st[0].msgs.retain(|m| m.uid != 2);
        st[0].msgs.iter_mut().find(|m| m.uid == 3).unwrap().seen = true;
    }
    let rep = mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert_eq!(rep.new_messages, 1);
    assert_eq!(rep.new_inbox.len(), 1, "one unread mail arrived");
    assert_eq!((rep.new_inbox[0].subject.as_str(), rep.new_inbox[0].from_addr.as_str()), ("Brand new", "new@x.com"));
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([1, 3, 4]));
    assert!(!cache.row("acct", "inbox", 3).unwrap().unread);
    assert_eq!(cache.unread_counts(), vec![("acct".to_string(), 1)]);

    // 4. a message body
    let body = mail_sync::fetch_body(&mut s, "INBOX", 1).unwrap();
    assert_eq!(body.text, "Are you free at one?");
    assert!(body.html.is_none());

    // 5. the window keeps only the newest messages
    let rep = mail_sync::sync_account(&mut s, "acct", &cache, 2).unwrap();
    assert!(rep.errors.is_empty());
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([3, 4]));

    // 6. the server renumbers everything (UIDVALIDITY changes): the folder is rebuilt
    {
        let mut st = state.lock().unwrap();
        st[0].validity = 2;
        st[0].msgs = vec![Msg { deleted: false, uid: 10, seen: false, raw: mail("z@x.com", "After reset", "z") }];
    }
    mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([10]));
}

#[test]
fn moves_work_with_and_without_the_move_command() {
    let state = initial_state();
    let port = start_server(state.clone(), "good");
    let cache = Cache::open_memory().unwrap();
    let mut s = connect(port, "good").unwrap();
    mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();

    // delete uid 1 with the MOVE command
    cache.add_op("acct", "inbox", 1, "move", "trash").unwrap();
    // a change for a message that is gone from the server must not block the queue
    cache.add_op("acct", "inbox", 999, "move", "spam").unwrap();
    let rep = mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert!(rep.errors.is_empty(), "{:?}", rep.errors);
    {
        let st = state.lock().unwrap();
        assert!(st[0].msgs.iter().all(|m| m.uid != 1), "gone from the inbox");
        assert_eq!(st[4].msgs.len(), 1, "now in [Gmail]/Trash");
    }
    assert!(cache.pending_ops("acct").is_empty());
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([2, 3]));
    assert_eq!(uids(&cache, "trash"), BTreeSet::from([1]), "the moved copy is picked up in the same sync");

    // the same with a server that has no MOVE: copy, flag deleted, expunge
    state.lock().unwrap().1 = false;
    cache.add_op("acct", "inbox", 3, "move", "spam").unwrap();
    let rep = mail_sync::sync_account(&mut s, "acct", &cache, 100).unwrap();
    assert!(rep.errors.is_empty(), "{:?}", rep.errors);
    {
        let st = state.lock().unwrap();
        assert!(st[0].msgs.iter().all(|m| m.uid != 3));
        assert_eq!(st[3].msgs.len(), 1, "now in [Gmail]/Spam");
    }
    assert_eq!(uids(&cache, "spam"), BTreeSet::from([1]));
    assert_eq!(uids(&cache, "inbox"), BTreeSet::from([2]));
}

#[test]
fn an_attachment_is_downloaded_and_saved_safely() {
    let state = initial_state();
    let raw = b"From: a@x.com\r\nSubject: Invoice\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=M\r\n\r\n--M\r\nContent-Type: text/plain\r\n\r\nSee file\r\n--M\r\nContent-Type: application/pdf; name=\"..\\..\\evil.pdf\"\r\nContent-Disposition: attachment; filename=\"..\\..\\evil.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--M--\r\n".to_vec();
    state.lock().unwrap()[0].msgs.push(Msg { deleted: false, uid: 7, seen: false, raw });
    let port = start_server(state, "good");
    let mut s = connect(port, "good").unwrap();
    let raw = mail_sync::fetch_raw(&mut s, "INBOX", 7).unwrap();
    let body = mail_sync::fetch_body(&mut s, "INBOX", 7).unwrap();
    assert_eq!(body.text, "See file");
    assert_eq!(body.attachments.len(), 1);
    let (name, _, bytes) = mailcore::html_mail::extract_attachment(&raw, 0).unwrap();
    assert_eq!(bytes, b"%PDF-1.4");
    let dir = std::env::temp_dir().join(format!("mailcore-dl-{port}"));
    let path = mailcore::files::save_file(&dir, &name, &bytes).unwrap();
    assert!(path.starts_with(&dir), "stays inside the folder: {path:?}");
    assert_eq!(std::fs::read(path).unwrap(), b"%PDF-1.4");
}

#[test]
fn idle_reports_new_mail_at_once_and_times_out_quietly() {
    let state = initial_state();
    let port = start_server(state.clone(), "good");
    let mut s = connect(port, "good").unwrap();
    s.select("INBOX").unwrap();
    let st2 = state.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        st2.lock().unwrap().2.push("* 4 EXISTS".into());
    });
    let t0 = std::time::Instant::now();
    assert_eq!(mail_sync::idle_wait(&mut s, Duration::from_secs(5)).unwrap(), IdleEvent::Changed);
    assert!(t0.elapsed() < Duration::from_secs(3), "must return when the server pushes, not at the timeout");
    assert_eq!(mail_sync::idle_wait(&mut s, Duration::from_millis(600)).unwrap(), IdleEvent::Timeout);
    assert!(s.uid_search("ALL").is_ok(), "the connection still works after idling");
}
