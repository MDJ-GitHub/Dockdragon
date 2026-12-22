//! Calendar sync and the `calendar_*` methods of the engine.
//!  - Gmail: Google Calendar API (primary calendar): read, and add new events.
//!  - Outlook: Microsoft Graph (default calendar): read, and add new events.
//!  - Yahoo: has no calendar sign-in we can use; it is listed as "unsupported".
//! The page always reads the local copy, so the calendar works offline.
use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};

use crate::{
    caldate as cd,
    calendar::{parse_google, parse_graph, LocalEvent, RemoteEvent},
    http,
    oauth::random_string,
    rpc::Engine,
};

const PAST_DAYS: i64 = 60;
const FUTURE_DAYS: i64 = 365;
const GRAPH_SCOPE_RW: &str = "https://graph.microsoft.com/Calendars.ReadWrite offline_access";
const GRAPH_SCOPE_R: &str = "https://graph.microsoft.com/Calendars.Read offline_access";

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Errors that need the person to sign in again start with this.
const REAUTH: &str = "reauth: ";

fn with_params(base: &str, params: &[(&str, &str)]) -> Result<String, String> {
    url::Url::parse_with_params(base, params).map(|u| u.to_string()).map_err(|e| e.to_string())
}

fn events_base(provider: &str) -> &'static str {
    if provider == "gmail" {
        "https://www.googleapis.com/calendar/v3/calendars/primary/events"
    } else {
        "https://graph.microsoft.com/v1.0/me/events"
    }
}

/// Outlook answers in UTC when asked to.
fn prefer(provider: &str) -> Vec<(&'static str, &'static str)> {
    if provider == "gmail" {
        vec![]
    } else {
        vec![("Prefer", "outlook.timezone=\"UTC\"")]
    }
}

/// Address of one event (the id is encoded: Outlook ids contain characters like "=" and "/").
fn event_url(provider: &str, id: &str) -> Result<String, String> {
    let mut u = url::Url::parse(events_base(provider)).map_err(|e| e.to_string())?;
    u.path_segments_mut().map_err(|_| "bad address".to_string())?.push(id);
    Ok(u.to_string())
}

fn parse_one(provider: &str, made: &Value, account_id: &str) -> Vec<RemoteEvent> {
    if provider == "gmail" {
        parse_google(&json!([made]), account_id)
    } else {
        parse_graph(&json!([made]), account_id)
    }
}

/// Start day, end day (last day, as typed) and, for a timed event, the start and end moments the page worked out
/// (it knows the daylight saving time of that day).
fn event_moments(ev: &LocalEvent, v: &Value) -> Result<(i64, i64, Option<(i64, i64)>), String> {
    let (sd, ed) = (cd::parse_date(&ev.sdate).ok_or("The start date is not valid.")?, cd::parse_date(&ev.edate).ok_or("The end date is not valid.")?);
    if ev.all_day {
        return Ok((sd, ed.max(sd), None));
    }
    let (Some(a), Some(b)) = (v.get("s_ts").and_then(Value::as_i64), v.get("e_ts").and_then(Value::as_i64)) else {
        return Err("The start and end moments are missing.".into());
    };
    let ok = |t: i64| (946_684_800..4_102_444_800).contains(&t); // years 2000..2100
    if !ok(a) || !ok(b) || b < a {
        return Err("The start or end time is not valid.".into());
    }
    Ok((sd, ed, Some((a, b))))
}

/// The JSON the provider wants for a new event or (`patch`) for a change. Notes are left out when `notes` is false.
fn event_body(provider: &str, ev: &LocalEvent, sd: i64, ed: i64, timed: Option<(i64, i64)>, notes: bool, patch: bool) -> Value {
    if provider == "gmail" {
        let mut b = json!({ "summary": ev.title, "location": ev.location });
        if notes {
            b["description"] = json!(ev.notes);
        }
        match timed {
            None => {
                b["start"] = json!({ "date": cd::fmt_date(sd) });
                b["end"] = json!({ "date": cd::fmt_date(ed + 1) });
                if patch {
                    b["start"]["dateTime"] = Value::Null; // a timed event turned into a whole-day one
                    b["end"]["dateTime"] = Value::Null;
                }
            }
            Some((a, e)) => {
                b["start"] = json!({ "dateTime": cd::fmt_rfc3339(a) });
                b["end"] = json!({ "dateTime": cd::fmt_rfc3339(e) });
                if patch {
                    b["start"]["date"] = Value::Null;
                    b["end"]["date"] = Value::Null;
                }
            }
        }
        b["reminders"] = match ev.remind {
            crate::calendar::REMIND_DEFAULT => json!({ "useDefault": true }),
            crate::calendar::REMIND_NONE => json!({ "useDefault": false, "overrides": [] }),
            m => json!({ "useDefault": false, "overrides": [{ "method": "popup", "minutes": m }] }),
        };
        b
    } else {
        let z = |t: i64| cd::fmt_rfc3339(t).trim_end_matches('Z').to_string();
        let mut b = json!({ "subject": ev.title, "location": { "displayName": ev.location }, "isAllDay": ev.all_day });
        if notes {
            b["body"] = json!({ "contentType": "text", "content": ev.notes });
        }
        match timed {
            None => {
                b["start"] = json!({ "dateTime": format!("{}T00:00:00", cd::fmt_date(sd)), "timeZone": "UTC" });
                b["end"] = json!({ "dateTime": format!("{}T00:00:00", cd::fmt_date(ed + 1)), "timeZone": "UTC" });
            }
            Some((a, e)) => {
                b["start"] = json!({ "dateTime": z(a), "timeZone": "UTC" });
                b["end"] = json!({ "dateTime": z(e), "timeZone": "UTC" });
            }
        }
        match ev.remind {
            crate::calendar::REMIND_DEFAULT => {}
            crate::calendar::REMIND_NONE => b["isReminderOn"] = json!(false),
            m => {
                b["isReminderOn"] = json!(true);
                b["reminderMinutesBeforeStart"] = json!(m);
            }
        }
        b
    }
}

/// A time zone name from the page (like "Africa/Tunis"): only the characters such names have, else UTC.
fn clean_tzid(v: &Value) -> String {
    let t = v.get("tzid").and_then(Value::as_str).unwrap_or("").trim();
    if !t.is_empty() && t.len() <= 64 && t.chars().all(|c| c.is_ascii_alphanumeric() || "_/+-".contains(c)) {
        t.to_string()
    } else {
        "UTC".to_string()
    }
}

/// Makes the body of a NEW event repeat (daily / weekly / monthly / yearly, until a day or for ever).
/// A timed event is sent as the wall-clock time of the person plus their time zone, so that it stays at
/// the same hour across daylight saving changes; the provider then makes every occurrence.
fn add_recurrence(provider: &str, body: &mut Value, ev: &LocalEvent, sd: i64, timed: Option<(i64, i64)>, tzid: &str) -> Result<(), String> {
    let freq = match ev.repeat.as_str() {
        "daily" => "DAILY",
        "weekly" => "WEEKLY",
        "monthly" => "MONTHLY",
        "yearly" => "YEARLY",
        _ => return Ok(()),
    };
    let until = if ev.until.is_empty() { None } else { cd::parse_date(&ev.until) };
    if until.is_some_and(|u| u < sd) {
        return Err("The repeat end date is before the start date.".into());
    }
    let wall = |d: &str, t: &str| format!("{d}T{t}:00");
    if provider == "gmail" {
        let mut rule = format!("RRULE:FREQ={freq}");
        if let Some(u) = until {
            match timed {
                // a whole-day event ends on a date; a timed one on a moment (UTC): the last occurrence's
                // start plus 12 hours, which is after that day's occurrence and before the next one
                None => rule.push_str(&format!(";UNTIL={}", cd::fmt_date(u).replace('-', ""))),
                Some((a, _)) => rule.push_str(&format!(";UNTIL={}", cd::fmt_rfc3339(a + (u - sd) * 86400 + 43200).replace(['-', ':'], ""))),
            }
        }
        body["recurrence"] = json!([rule]);
        if timed.is_some() {
            body["start"] = json!({ "dateTime": wall(&ev.sdate, &ev.stime), "timeZone": tzid });
            body["end"] = json!({ "dateTime": wall(&ev.edate, &ev.etime), "timeZone": tzid });
        }
    } else {
        let (_, month, day) = cd::civil_from_days(sd);
        const DAYS: [&str; 7] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        let pattern = match freq {
            "DAILY" => json!({ "type": "daily", "interval": 1 }),
            "WEEKLY" => json!({ "type": "weekly", "interval": 1, "daysOfWeek": [DAYS[(sd + 4).rem_euclid(7) as usize]], "firstDayOfWeek": "monday" }),
            "MONTHLY" => json!({ "type": "absoluteMonthly", "interval": 1, "dayOfMonth": day }),
            _ => json!({ "type": "absoluteYearly", "interval": 1, "dayOfMonth": day, "month": month }),
        };
        let range = match until {
            Some(_) => json!({ "type": "endDate", "startDate": ev.sdate, "endDate": ev.until }),
            None => json!({ "type": "noEnd", "startDate": ev.sdate }),
        };
        body["recurrence"] = json!({ "pattern": pattern, "range": range });
        if timed.is_some() {
            body["start"] = json!({ "dateTime": wall(&ev.sdate, &ev.stime), "timeZone": tzid });
            body["end"] = json!({ "dateTime": wall(&ev.edate, &ev.etime), "timeZone": tzid });
        }
    }
    Ok(())
}

/// What to tell the person when the provider refuses a change (`what`: "adding events" ...).
fn write_error(code: u16, text: &str, what: &str) -> String {
    let low = text.to_ascii_lowercase();
    match code {
        401 => format!("{REAUTH}sign in again to allow {what}"),
        403 if low.contains("accessnotconfigured") || low.contains("has not been used") => "The Google Calendar API is not turned on for your Google Cloud project.".to_string(),
        403 if low.contains("insufficient") || low.contains("scope") || low.contains("forbidden") || low.contains("accessdenied") => format!("{REAUTH}sign in again to allow {what}"),
        404 | 410 => "That event no longer exists in the account's calendar.".to_string(),
        0 => format!("offline or unreachable ({text})"),
        _ => format!("the calendar refused the change (HTTP {code})"),
    }
}

impl Engine {
    /// A token that may read the account's calendar (`write` = may also add events).
    /// Outlook: accounts that only allowed reading before still read fine (the read-only scope is the fallback).
    fn calendar_token(&self, account_id: &str, write: bool) -> Result<String, String> {
        let (provider, email) = {
            let st = self.store.lock().unwrap();
            let a = st.list().iter().find(|a| a.id == account_id).ok_or("unknown account")?;
            (a.provider.clone(), a.email.clone())
        };
        match provider.as_str() {
            "gmail" => self.access_token(account_id),
            "outlook" => {
                let key = format!("{account_id}:graph{}", if write { "w" } else { "" });
                if let Some((t, until)) = self.tokens.lock().unwrap().get(&key) {
                    if *until > Instant::now() {
                        return Ok(t.clone());
                    }
                }
                let rt = self.store.lock().unwrap().refresh_token(account_id).ok_or("the saved sign-in cannot be read; sign in again")?;
                let cfg = crate::provider::Provider::Outlook.config().ok_or("unknown provider")?;
                let (cid, secret) = self.client("outlook")?;
                let scopes: &[&str] = if write { &[GRAPH_SCOPE_RW] } else { &[GRAPH_SCOPE_RW, GRAPH_SCOPE_R] };
                let mut last = String::new();
                let mut got = None;
                for sc in scopes {
                    match http::refresh_scoped(cfg.token_url, &cid, secret.as_deref(), &rt, sc) {
                        Ok(t) => {
                            got = Some(t);
                            break;
                        }
                        Err(e) => last = e,
                    }
                }
                let Some(t) = got else {
                    let low = last.to_ascii_lowercase();
                    return Err(if ["aadsts65001", "consent", "invalid_grant", "interaction_required", "invalid_scope"].iter().any(|k| low.contains(k)) {
                        format!("{REAUTH}sign in again to allow {}", if write { "adding events" } else { "calendar access" })
                    } else {
                        last
                    });
                };
                if let Some(new_rt) = &t.refresh_token {
                    if *new_rt != rt {
                        let _ = self.store.lock().unwrap().add_or_replace(&provider, &email, new_rt);
                    }
                }
                let until = Instant::now() + Duration::from_secs(t.expires_in.saturating_sub(60).max(30));
                self.tokens.lock().unwrap().insert(key, (t.access_token.clone(), until));
                Ok(t.access_token)
            }
            _ => Err("unsupported: this provider has no calendar access".into()),
        }
    }

    /// The provider of an account that has a writable calendar (Google or Outlook).
    fn calendar_provider(&self, account_id: &str) -> Result<String, String> {
        let provider = self.store.lock().unwrap().list().iter().find(|a| a.id == account_id).map(|a| a.provider.clone()).ok_or("unknown account")?;
        if provider != "gmail" && provider != "outlook" {
            return Err("This account has no calendar access.".into());
        }
        Ok(provider)
    }

    /// Adds one new event to the account's own calendar (Google primary / Outlook default) and
    /// keeps the stored copy in step. A repeating event is sent as a series (`repeat`, `until`, and the page's time zone name in `tzid`).
    fn calendar_create(&self, account_id: &str, v: &Value) -> Result<(), String> {
        let provider = self.calendar_provider(account_id)?;
        let ev = LocalEvent::from_json(v, || random_string(12))?;
        let (sd, ed, timed) = event_moments(&ev, v)?;
        let token = self.calendar_token(account_id, true)?;
        let mut body = event_body(&provider, &ev, sd, ed, timed, true, false);
        let repeating = ev.repeat != "none";
        if repeating {
            add_recurrence(&provider, &mut body, &ev, sd, timed, &clean_tzid(v))?;
        }
        let made = http::send_json("POST", events_base(&provider), &token, &prefer(&provider), Some(&body)).map_err(|(c, t)| write_error(c, &t, "adding events"))?;
        for e in parse_one(&provider, &made, account_id) {
            let _ = self.cal.add_remote(&e);
        }
        if repeating {
            // the answer is the series itself: fetch the account's calendar again to get every occurrence
            self.calendar_sync_blocking(account_id);
        }
        Ok(())
    }

    /// Changes one event of the account's calendar. For a repeating event only this occurrence changes.
    /// The notes are only sent when `notes_changed` (the page may not have been able to load them).
    fn calendar_update(&self, account_id: &str, uid: &str, v: &Value, notes_changed: bool) -> Result<(), String> {
        let provider = self.calendar_provider(account_id)?;
        let ev = LocalEvent::from_json(v, || random_string(12))?;
        let (sd, ed, timed) = event_moments(&ev, v)?;
        let token = self.calendar_token(account_id, true)?;
        let url = event_url(&provider, uid)?;
        let body = event_body(&provider, &ev, sd, ed, timed, notes_changed, true);
        let made = http::send_json("PATCH", &url, &token, &prefer(&provider), Some(&body)).map_err(|(c, t)| write_error(c, &t, "changing events"))?;
        let parsed = parse_one(&provider, &made, account_id);
        if !parsed.is_empty() {
            self.cal.remove_remote(account_id, uid);
        }
        for e in &parsed {
            let _ = self.cal.add_remote(e);
        }
        Ok(())
    }

    /// Deletes one event of the account's calendar: this occurrence, or the whole series of a repeating event.
    fn calendar_delete_remote(&self, account_id: &str, uid: &str, series: bool) -> Result<(), String> {
        let provider = self.calendar_provider(account_id)?;
        let stored = self.cal.remote_get(account_id, uid);
        let master = stored.as_ref().map(|e| e.series.clone()).filter(|s| series && !s.is_empty());
        let target = master.clone().unwrap_or_else(|| uid.to_string());
        let token = self.calendar_token(account_id, true)?;
        let url = event_url(&provider, &target)?;
        match http::send_json("DELETE", &url, &token, &[], None) {
            Ok(_) => {}
            Err((404 | 410, _)) => {} // already gone
            Err((c, t)) => return Err(write_error(c, &t, "deleting events")),
        }
        match &master {
            Some(m) => self.cal.remove_remote_series(account_id, m),
            None => self.cal.remove_remote(account_id, uid),
        }
        Ok(())
    }

    /// What the stored copy does not have: the notes of an event, and whether it belongs to a series.
    fn calendar_get_remote(&self, account_id: &str, uid: &str) -> Result<Value, String> {
        let provider = self.calendar_provider(account_id)?;
        let token = self.calendar_token(account_id, false)?;
        let url = event_url(&provider, uid)?;
        let got = if provider == "gmail" {
            http::get_json(&url, &token, &[])
        } else {
            let u = with_params(&url, &[("$select", "id,body,seriesMasterId")])?;
            http::get_json(&u, &token, &[("Prefer", "outlook.body-content-type=\"text\"")])
        }
        .map_err(|(c, t)| match c {
            404 | 410 => "That event no longer exists in the account's calendar.".to_string(),
            401 => format!("{REAUTH}sign in again to allow calendar access"),
            0 => format!("offline or unreachable ({t})"),
            _ => format!("the calendar did not answer (HTTP {c})"),
        })?;
        let raw = if provider == "gmail" { got["description"].as_str() } else { got["body"]["content"].as_str() }.unwrap_or("");
        let text = if raw.contains('<') { crate::rss::strip_tags(raw) } else { raw.to_string() };
        let notes: String = text.trim().chars().take(5000).collect();
        let series = if provider == "gmail" { got["recurringEventId"].as_str() } else { got["seriesMasterId"].as_str() }.is_some_and(|s| !s.is_empty());
        Ok(json!({ "notes": notes, "series": series }))
    }

    fn calendar_fetch(&self, account_id: &str) -> Result<Vec<RemoteEvent>, String> {
        let provider = self.store.lock().unwrap().list().iter().find(|a| a.id == account_id).map(|a| a.provider.clone()).ok_or("unknown account")?;
        let token = self.calendar_token(account_id, false)?;
        let today = now().div_euclid(86400);
        let (from, to) = (cd::fmt_rfc3339((today - PAST_DAYS) * 86400), cd::fmt_rfc3339((today + FUTURE_DAYS) * 86400));
        let mut out = vec![];
        let mut next: Option<String> = None;
        for _ in 0..40 {
            let (url, headers): (String, Vec<(&str, &str)>) = match (&next, provider.as_str()) {
                (Some(n), "gmail") => (n.clone(), vec![]),
                (Some(n), _) => (n.clone(), vec![("Prefer", "outlook.timezone=\"UTC\"")]),
                (None, "gmail") => (
                    with_params(
                        "https://www.googleapis.com/calendar/v3/calendars/primary/events",
                        &[("singleEvents", "true"), ("showDeleted", "false"), ("maxResults", "250"), ("timeMin", &from), ("timeMax", &to)],
                    )?,
                    vec![],
                ),
                (None, _) => (
                    with_params(
                        "https://graph.microsoft.com/v1.0/me/calendarView",
                        &[
                            ("startDateTime", &from),
                            ("endDateTime", &to),
                            ("$top", "100"),
                            ("$select", "id,subject,start,end,isAllDay,location,isReminderOn,reminderMinutesBeforeStart,isCancelled,seriesMasterId"),
                        ],
                    )?,
                    vec![("Prefer", "outlook.timezone=\"UTC\"")],
                ),
            };
            let page = http::get_json(&url, &token, &headers).map_err(|(code, body)| {
                let low = body.to_ascii_lowercase();
                match code {
                    401 => format!("{REAUTH}sign in again to allow calendar access"),
                    403 if low.contains("insufficient") || low.contains("scope") || low.contains("forbidden") && provider == "outlook" => {
                        format!("{REAUTH}sign in again to allow calendar access")
                    }
                    403 if low.contains("accessnotconfigured") || low.contains("has not been used") => {
                        "The Google Calendar API is not turned on for your Google Cloud project.".to_string()
                    }
                    0 => format!("offline or unreachable ({body})"),
                    _ => format!("calendar request failed (HTTP {code})"),
                }
            })?;
            if provider == "gmail" {
                out.extend(parse_google(&page["items"], account_id));
                next = page["nextPageToken"].as_str().map(|t| t.to_string());
                if let Some(t) = &next {
                    // page tokens are added to the same request
                    next = Some(with_params(
                        "https://www.googleapis.com/calendar/v3/calendars/primary/events",
                        &[("singleEvents", "true"), ("showDeleted", "false"), ("maxResults", "250"), ("timeMin", &from), ("timeMax", &to), ("pageToken", t)],
                    )?);
                }
            } else {
                out.extend(parse_graph(&page["value"], account_id));
                next = page["@odata.nextLink"].as_str().filter(|l| l.starts_with("https://graph.microsoft.com/")).map(|l| l.to_string());
            }
            if next.is_none() {
                return Ok(out);
            }
        }
        Ok(out) // a huge calendar: what was read is kept
    }

    fn calendar_sync_blocking(&self, account_id: &str) {
        let r = self.calendar_fetch(account_id).and_then(|ev| self.cal.replace_remote(account_id, &ev));
        match r {
            Ok(()) => self.cal.set_state(account_id, "ok", "", Some(now())),
            Err(e) => {
                let (status, msg) = if let Some(m) = e.strip_prefix(REAUTH) {
                    ("reauth", m.to_string())
                } else if let Some(m) = e.strip_prefix("unsupported: ") {
                    ("unsupported", m.to_string())
                } else {
                    ("error", e)
                };
                // the stored copy is kept, so the calendar still shows the last known events
                self.cal.set_state(account_id, status, &msg, None);
            }
        }
    }

    /// Syncs one account (or all) in the background.
    pub fn calendar_sync(self: &Arc<Self>, account_id: Option<&str>) {
        let ids: Vec<String> = match account_id {
            Some(id) => vec![id.to_string()],
            None => self.store.lock().unwrap().list().iter().map(|a| a.id.clone()).collect(),
        };
        for id in ids {
            if !self.cal.begin_sync(&id) {
                continue;
            }
            let me = self.clone();
            std::thread::spawn(move || {
                me.calendar_sync_blocking(&id);
                me.cal.end_sync(&id);
            });
        }
    }

    /// Syncs all accounts a few seconds after start and then every 15 minutes.
    pub fn calendar_start_background(self: &Arc<Self>) {
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(8));
            loop {
                me.calendar_sync(None);
                std::thread::sleep(Duration::from_secs(15 * 60));
            }
        });
    }

    /// Reminders to show now: all the day before an event (every half hour of the clock, then a
    /// forced "DON'T FORGET" at 23:30) and again from 00:00 on the day, until the person marks
    /// that phase done or the event is over.
    /// Empty when switched off.
    pub fn calendar_due_now(&self) -> Vec<Value> {
        self.calendar_due(false)
    }

    /// For the browser start: every active reminder that is not marked done, right away.
    pub fn calendar_due_startup(&self) -> Vec<Value> {
        self.calendar_due(true)
    }

    fn calendar_due(&self, startup: bool) -> Vec<Value> {
        let (on, tz) = {
            let s = self.settings.lock().unwrap();
            (s["calendar_notifications"].as_bool().unwrap_or(true), s["tz"].as_i64().unwrap_or(0))
        };
        if !on {
            return vec![];
        }
        let emails = self.store.lock().unwrap().list().iter().map(|a| (a.id.clone(), a.email.clone())).collect();
        self.cal.due_with(now(), tz, &emails, startup)
    }

    pub fn calendar_handle(self: &Arc<Self>, method: &str, params: &Value) -> Value {
        let ok = |v: Value| json!({ "ok": true, "result": v });
        let err = |m: &str| json!({ "ok": false, "error": m });
        match method {
            // params: { from_ts?, to_ts? } (unix seconds)
            "calendar_list" => {
                let n = now();
                let from = params.get("from_ts").and_then(Value::as_i64).unwrap_or(n - 31 * 86400);
                let to = params.get("to_ts").and_then(Value::as_i64).unwrap_or(n + 62 * 86400);
                if to < from || to - from > 800 * 86400 {
                    return err("bad range");
                }
                let accounts: serde_json::Map<String, Value> = self
                    .store
                    .lock()
                    .unwrap()
                    .list()
                    .iter()
                    .map(|a| {
                        let st = self.cal.state(&a.id);
                        let (status, error, last_ok) = match (&st, a.provider.as_str()) {
                            (_, "yahoo") => ("unsupported".to_string(), "Yahoo has no calendar access through sign-in.".to_string(), 0),
                            (_, "imap" | "pop3") => ("unsupported".to_string(), "Accounts with a password have mail only, no calendar.".to_string(), 0),
                            (Some(s), _) => (s.status.clone(), s.error.clone(), s.last_ok),
                            (None, _) => ("pending".to_string(), String::new(), 0),
                        };
                        (a.id.clone(), json!({ "status": status, "error": error, "last_ok": last_ok, "syncing": self.cal.is_syncing(&a.id) }))
                    })
                    .collect();
                ok(json!({ "local": self.cal.local_all(), "remote": self.cal.remote_in(from, to), "accounts": accounts, "reminders": self.cal.reminder_states(n) }))
            }
            // params: { event: {...} }  (the local calendar)
            "calendar_save" => match LocalEvent::from_json(&params["event"], || random_string(12)) {
                Ok(e) => match self.cal.local_save(&e) {
                    Ok(()) => ok(json!(e)),
                    Err(m) => err(&m),
                },
                Err(m) => err(&m),
            },
            // params: { account_id, event: {..same fields as calendar_save.., s_ts, e_ts} }  (a new event in the account's own calendar)
            "calendar_create" => match params.get("account_id").and_then(Value::as_str) {
                Some(id) => match self.calendar_create(id, &params["event"]) {
                    Ok(()) => ok(json!(true)),
                    Err(m) => err(&m),
                },
                None => err("account_id is required"),
            },
            // params: { account_id, uid, event: {..same fields as calendar_create..}, notes_changed? }  (one event of the account's calendar)
            "calendar_update_remote" => match (params.get("account_id").and_then(Value::as_str), params.get("uid").and_then(Value::as_str)) {
                (Some(a), Some(u)) => match self.calendar_update(a, u, &params["event"], params.get("notes_changed").and_then(Value::as_bool).unwrap_or(false)) {
                    Ok(()) => ok(json!(true)),
                    Err(m) => err(&m),
                },
                _ => err("account_id and uid are required"),
            },
            // params: { account_id, uid, series? }  series: delete the whole repeating event, not just this occurrence
            "calendar_delete_remote" => match (params.get("account_id").and_then(Value::as_str), params.get("uid").and_then(Value::as_str)) {
                (Some(a), Some(u)) => match self.calendar_delete_remote(a, u, params.get("series").and_then(Value::as_bool).unwrap_or(false)) {
                    Ok(()) => ok(json!(true)),
                    Err(m) => err(&m),
                },
                _ => err("account_id and uid are required"),
            },
            // params: { account_id, uid } -> { notes, series }
            "calendar_get_remote" => match (params.get("account_id").and_then(Value::as_str), params.get("uid").and_then(Value::as_str)) {
                (Some(a), Some(u)) => match self.calendar_get_remote(a, u) {
                    Ok(v) => ok(v),
                    Err(m) => err(&m),
                },
                _ => err("account_id and uid are required"),
            },
            "calendar_delete" => match params.get("id").and_then(Value::as_str) {
                Some(id) => ok(json!(self.cal.local_delete(id))),
                None => err("id is required"),
            },
            // params: { account_id? }
            "calendar_sync" => {
                self.calendar_sync(params.get("account_id").and_then(Value::as_str));
                ok(json!(true))
            }
            // params: { country: "TN" } -> { country, items: [{ date: "YYYY-MM-DD", name }] }; the engine
            // downloads the list (and keeps it on disk for a month), the page only shows it
            "calendar_holidays" => match params.get("country").and_then(Value::as_str) {
                Some(c) => match crate::holidays::get(&self.data_dir, c, now()) {
                    Ok(v) => ok(v),
                    Err(m) => err(&m),
                },
                None => err("country is required"),
            },
            "calendar_due" => ok(json!(self.calendar_due_now())),
            // the browser has just started: all active reminders that are not done, at once
            "calendar_startup" => ok(json!(self.calendar_due_startup())),
            // params: { key, action: "done" | "snooze", minutes? }  (what the notification buttons send)
            "calendar_ack" => {
                let (Some(key), Some(action)) = (params.get("key").and_then(Value::as_str), params.get("action").and_then(Value::as_str)) else {
                    return err("key and action are required");
                };
                let minutes = params.get("minutes").and_then(Value::as_i64).filter(|m| (1..=1440).contains(m));
                let secs = minutes.map(|m| m * 60).unwrap_or(crate::calendar::SNOOZE_DEFAULT);
                // "create": the press came from the page's Upcoming list, not from a toast
                if params.get("create").and_then(Value::as_bool).unwrap_or(false) {
                    self.cal.ensure(key, now(), secs);
                }
                if self.cal.ack(key, action, now(), secs) {
                    ok(json!(true))
                } else {
                    err("unknown reminder, or the action is not done / snooze")
                }
            }
            _ => err("unknown method"),
        }
    }
}

#[cfg(test)]
mod write_tests {
    use super::*;
    use crate::calendar::{Calendar, REMIND_DEFAULT, REMIND_NONE};

    fn ev(extra: Value) -> (LocalEvent, Value) {
        let mut v = json!({ "title": "Dentist", "all_day": false, "sdate": "2026-11-20", "stime": "10:00", "edate": "2026-11-20", "etime": "11:00",
                            "repeat": "none", "until": "", "remind": 15, "location": "Main St", "notes": "Bring card", "s_ts": 1_795_000_000i64, "e_ts": 1_795_003_600i64 });
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        (LocalEvent::from_json(&v, || "x".into()).unwrap(), v)
    }

    #[test]
    fn event_addresses_are_encoded() {
        let u = event_url("outlook", "AAMk=/x_1").unwrap();
        assert!(u.starts_with("https://graph.microsoft.com/v1.0/me/events/") && u.contains("%2F") && !u.ends_with("/x_1"), "{u}");
        assert_eq!(event_url("gmail", "abc_20261120T100000Z").unwrap(), "https://www.googleapis.com/calendar/v3/calendars/primary/events/abc_20261120T100000Z");
    }

    #[test]
    fn google_changes_clear_the_other_kind_of_time() {
        let (e, v) = ev(json!({}));
        let (sd, ed, timed) = event_moments(&e, &v).unwrap();
        let b = event_body("gmail", &e, sd, ed, timed, false, true);
        assert_eq!(b["summary"], "Dentist");
        assert!(b.get("description").is_none(), "notes untouched unless changed");
        assert!(b["start"]["dateTime"].is_string() && b["start"]["date"].is_null() && b["start"].get("date").is_some());
        assert_eq!(b["reminders"]["overrides"][0]["minutes"], 15);
        let b = event_body("gmail", &e, sd, ed, timed, true, true);
        assert_eq!(b["description"], "Bring card");
        let (e, v) = ev(json!({ "all_day": true, "stime": "", "etime": "", "edate": "2026-11-21", "remind": -1 }));
        let (sd, ed, timed) = event_moments(&e, &v).unwrap();
        assert!(timed.is_none());
        let b = event_body("gmail", &e, sd, ed, timed, true, true);
        assert_eq!((b["start"]["date"].as_str(), b["end"]["date"].as_str()), (Some("2026-11-20"), Some("2026-11-22")), "Google's end day is exclusive");
        assert!(b["start"]["dateTime"].is_null() && b["start"].get("dateTime").is_some());
        assert_eq!(b["reminders"]["overrides"].as_array().unwrap().len(), 0);
        let b = event_body("gmail", &e, sd, ed, timed, true, false);
        assert!(b["start"].get("dateTime").is_none(), "a new event has no nulls");
    }

    #[test]
    fn outlook_changes_are_in_utc() {
        let (e, v) = ev(json!({}));
        let (sd, ed, timed) = event_moments(&e, &v).unwrap();
        let b = event_body("outlook", &e, sd, ed, timed, false, true);
        assert_eq!(b["subject"], "Dentist");
        assert!(b.get("body").is_none());
        assert_eq!(b["start"]["timeZone"], "UTC");
        assert!(!b["start"]["dateTime"].as_str().unwrap().ends_with('Z'));
        assert_eq!((b["isReminderOn"].as_bool(), b["reminderMinutesBeforeStart"].as_i64()), (Some(true), Some(15)));
        let (e, v) = ev(json!({ "remind": REMIND_DEFAULT, "all_day": true, "stime": "", "etime": "" }));
        let (sd, ed, timed) = event_moments(&e, &v).unwrap();
        let b = event_body("outlook", &e, sd, ed, timed, true, true);
        assert_eq!((b["start"]["dateTime"].as_str(), b["end"]["dateTime"].as_str()), (Some("2026-11-20T00:00:00"), Some("2026-11-21T00:00:00")));
        assert!(b.get("isReminderOn").is_none());
        let (e, v) = ev(json!({ "remind": REMIND_NONE }));
        let (sd, ed, timed) = event_moments(&e, &v).unwrap();
        assert_eq!(event_body("outlook", &e, sd, ed, timed, true, true)["isReminderOn"], false);
    }

    #[test]
    fn bad_times_are_refused() {
        let (e, v) = ev(json!({ "e_ts": 5 }));
        assert!(event_moments(&e, &v).is_err());
        let (e, mut v) = ev(json!({}));
        v.as_object_mut().unwrap().remove("s_ts");
        assert!(event_moments(&e, &v).is_err());
    }

    #[test]
    fn refusals_are_explained_and_sign_in_is_asked_for() {
        assert!(write_error(401, "", "changing events").starts_with(REAUTH));
        assert!(write_error(403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "deleting events").starts_with(REAUTH));
        assert!(write_error(403, "accessNotConfigured", "x").contains("not turned on"));
        assert!(write_error(404, "", "x").contains("no longer exists"));
        assert!(write_error(0, "timed out", "x").starts_with("offline"));
        assert!(write_error(500, "", "x").contains("HTTP 500"));
    }

    #[test]
    fn repeating_events_know_their_series() {
        let g = parse_google(&json!([{ "id": "a_20261120", "recurringEventId": "a", "summary": "Gym", "start": { "dateTime": "2026-11-20T10:00:00Z" }, "end": { "dateTime": "2026-11-20T11:00:00Z" } },
                                      { "id": "b", "summary": "One-off", "start": { "date": "2026-11-21" }, "end": { "date": "2026-11-22" } }]), "acc");
        assert_eq!((g[0].series.as_str(), g[1].series.as_str()), ("a", ""));
        let o = parse_graph(&json!([{ "id": "o1", "seriesMasterId": "m1", "subject": "Gym", "isAllDay": false, "start": { "dateTime": "2026-11-20T10:00:00.0000000" }, "end": { "dateTime": "2026-11-20T11:00:00.0000000" } }]), "acc");
        assert_eq!(o[0].series, "m1");
    }

    #[test]
    fn stored_account_events_can_be_looked_up_and_forgotten() {
        let c = Calendar::open_memory();
        let mk = |uid: &str, series: &str| RemoteEvent { account: "a".into(), uid: uid.into(), title: uid.into(), s: 100, e: 200, series: series.into(), ..Default::default() };
        for e in [mk("m1", ""), mk("o1", "m1"), mk("o2", "m1"), mk("x", "")] {
            c.add_remote(&e).unwrap();
        }
        assert_eq!(c.remote_get("a", "o1").unwrap().series, "m1");
        assert!(c.remote_get("a", "zzz").is_none());
        c.remove_remote("a", "x");
        assert!(c.remote_get("a", "x").is_none());
        c.remove_remote_series("a", "m1");
        assert!(["m1", "o1", "o2"].iter().all(|u| c.remote_get("a", u).is_none()), "master and occurrences go");
    }

    #[test]
    fn a_calendar_copy_from_before_series_still_opens() {
        let dir = std::env::temp_dir().join(format!("mailcore-cal-{}", random_string(8)));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("calendar.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE remote_events(account TEXT, uid TEXT, title TEXT, location TEXT, all_day INTEGER, s INTEGER, e INTEGER, sdate TEXT, edate TEXT, remind INTEGER, PRIMARY KEY(account, uid));
                             INSERT INTO remote_events VALUES('a','old','Old',\"\",0,100,200,\"\",\"\",15);").unwrap();
        }
        let c = Calendar::open(&path).unwrap();
        assert_eq!(c.remote_get("a", "old").unwrap().series, "");
        c.add_remote(&RemoteEvent { account: "a".into(), uid: "n".into(), series: "s".into(), ..Default::default() }).unwrap();
        assert_eq!(c.remote_get("a", "n").unwrap().series, "s");
    }

    #[test]
    fn new_online_events_can_repeat() {
        let d = |s: &str| cd::parse_date(s).unwrap();
        let mk = |v: Value| LocalEvent::from_json(&v, || "x".to_string()).unwrap();
        // Google, timed, weekly until a day
        let ev = mk(json!({ "title": "Gym", "sdate": "2026-11-12", "stime": "18:00", "edate": "2026-11-12", "etime": "19:00", "repeat": "weekly", "until": "2026-12-31" }));
        let a = 1_794_000_000i64;
        let mut b = json!({ "summary": "Gym" });
        add_recurrence("gmail", &mut b, &ev, d("2026-11-12"), Some((a, a + 3600)), "Africa/Tunis").unwrap();
        let rule = b["recurrence"][0].as_str().unwrap();
        assert!(rule.starts_with("RRULE:FREQ=WEEKLY;UNTIL=") && rule.ends_with('Z'), "{rule}");
        assert_eq!(b["start"]["timeZone"], "Africa/Tunis");
        assert_eq!(b["start"]["dateTime"], "2026-11-12T18:00:00");
        // Google, whole day, yearly for ever: no UNTIL, no time zone
        let ev = mk(json!({ "title": "Birthday", "all_day": true, "sdate": "2026-11-12", "repeat": "yearly" }));
        let mut b = json!({});
        add_recurrence("gmail", &mut b, &ev, d("2026-11-12"), None, "UTC").unwrap();
        assert_eq!(b["recurrence"][0], "RRULE:FREQ=YEARLY");
        // Outlook: weekly on the weekday of the start (2026-11-12 is a Thursday), monthly on the day
        let ev = mk(json!({ "title": "x", "sdate": "2026-11-12", "stime": "09:00", "edate": "2026-11-12", "etime": "10:00", "repeat": "weekly", "until": "2026-12-31" }));
        let mut b = json!({});
        add_recurrence("outlook", &mut b, &ev, d("2026-11-12"), Some((a, a + 3600)), "Africa/Tunis").unwrap();
        assert_eq!(b["recurrence"]["pattern"]["daysOfWeek"][0], "thursday");
        assert_eq!(b["recurrence"]["range"]["endDate"], "2026-12-31");
        let ev = mk(json!({ "title": "x", "all_day": true, "sdate": "2026-11-12", "repeat": "monthly" }));
        let mut b = json!({});
        add_recurrence("outlook", &mut b, &ev, d("2026-11-12"), None, "UTC").unwrap();
        assert_eq!(b["recurrence"]["pattern"]["dayOfMonth"], 12);
        assert_eq!(b["recurrence"]["range"]["type"], "noEnd");
        // an end before the start is refused; no repeat leaves the body alone
        let ev = mk(json!({ "title": "x", "all_day": true, "sdate": "2026-11-12", "repeat": "daily", "until": "2026-11-01" }));
        assert!(add_recurrence("gmail", &mut json!({}), &ev, d("2026-11-12"), None, "UTC").is_err());
        let ev = mk(json!({ "title": "x", "all_day": true, "sdate": "2026-11-12" }));
        let mut b = json!({});
        add_recurrence("gmail", &mut b, &ev, d("2026-11-12"), None, "UTC").unwrap();
        assert!(b.get("recurrence").is_none());
        assert_eq!(clean_tzid(&json!({ "tzid": "Europe/Paris" })), "Europe/Paris");
        assert_eq!(clean_tzid(&json!({ "tzid": "x y; drop" })), "UTC");
    }
}
