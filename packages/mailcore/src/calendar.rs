//! The calendar: the local calendar, a copy of each account's events (so it works offline),
//! and the reminders that are due. Stored in <data dir>/calendar.sqlite.
//!
//! Local events keep a wall-clock date and time (no time zone), so a weekly 09:00 meeting stays
//! at 09:00 across daylight saving changes. Account events are real moments (unix seconds), or
//! whole days (`sdate` .. `edate`, where `edate` is the day AFTER the last day).
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Mutex,
};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::caldate as cd;

/// Reminder: -1 = none, -2 = use the default setting, otherwise minutes before the start.
pub const REMIND_NONE: i64 = -1;
pub const REMIND_DEFAULT: i64 = -2;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct LocalEvent {
    pub id: String,
    pub title: String,
    pub location: String,
    pub notes: String,
    pub all_day: bool,
    pub sdate: String,
    pub stime: String,
    /// Last day of the event (inclusive).
    pub edate: String,
    pub etime: String,
    /// "none" | "daily" | "weekly" | "monthly" | "yearly"
    pub repeat: String,
    /// Last day a repeating event happens, "" = forever.
    pub until: String,
    pub remind: i64,
}

impl LocalEvent {
    /// Checks and tidies an event sent by the page. `id` is used when the page gave none.
    pub fn from_json(v: &Value, new_id: impl FnOnce() -> String) -> Result<LocalEvent, String> {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
        let id = match s("id") {
            i if i.is_empty() => new_id(),
            i if i.len() <= 64 && i.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => i,
            _ => return Err("bad event id".into()),
        };
        let all_day = v.get("all_day").and_then(Value::as_bool).unwrap_or(false);
        let sdate = s("sdate");
        let sd = cd::parse_date(&sdate).ok_or("The start date is not valid.")?;
        let mut edate = s("edate");
        if edate.is_empty() {
            edate = sdate.clone();
        }
        let ed = cd::parse_date(&edate).ok_or("The end date is not valid.")?;
        let (mut stime, mut etime) = (String::new(), String::new());
        let (mut edate, mut ed) = (edate, ed);
        if !all_day {
            stime = s("stime");
            let sm = cd::parse_hm(&stime).ok_or("The start time is not valid.")?;
            etime = s("etime");
            if etime.is_empty() {
                etime = cd::fmt_hm(sm + 60);
                if sm + 60 >= 1440 {
                    etime = "23:59".into();
                }
            }
            let em = cd::parse_hm(&etime).ok_or("The end time is not valid.")?;
            // an end before the start is moved to the start
            if ed < sd || (ed == sd && em < sm) {
                edate = sdate.clone();
                ed = sd;
                etime = stime.clone();
            }
        } else if ed < sd {
            edate = sdate.clone();
            ed = sd;
        }
        let _ = ed;
        let repeat = match s("repeat").as_str() {
            r @ ("daily" | "weekly" | "monthly" | "yearly") => r.to_string(),
            _ => "none".into(),
        };
        let until = s("until");
        if !until.is_empty() && cd::parse_date(&until).is_none() {
            return Err("The repeat end date is not valid.".into());
        }
        let remind = v.get("remind").and_then(Value::as_i64).unwrap_or(REMIND_NONE);
        if remind != REMIND_DEFAULT && !(-1..=60 * 24 * 14).contains(&remind) {
            return Err("The reminder is not valid.".into());
        }
        let clip = |t: String, n: usize| t.chars().take(n).collect::<String>();
        let title = clip(s("title"), 200);
        Ok(LocalEvent {
            id,
            title: if title.is_empty() { "(no title)".into() } else { title },
            location: clip(s("location"), 200),
            notes: clip(v.get("notes").and_then(Value::as_str).unwrap_or("").trim().to_string(), 5000),
            all_day,
            sdate,
            stime,
            edate,
            etime,
            until: if repeat == "none" { String::new() } else { until },
            repeat,
            remind,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct RemoteEvent {
    pub account: String,
    pub uid: String,
    pub title: String,
    pub location: String,
    pub all_day: bool,
    /// Moments (unix seconds); 0 for whole-day events.
    pub s: i64,
    pub e: i64,
    /// Days, "YYYY-MM-DD" (`edate` is the day after the last day); "" for timed events.
    pub sdate: String,
    pub edate: String,
    pub remind: i64,
    /// For an occurrence of a repeating event: the id of the whole series (\"\" otherwise).
    pub series: String,
}

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").trim().chars().take(300).collect()
}

/// Google Calendar API "events.list" (with singleEvents=true) -> events.
pub fn parse_google(items: &Value, account: &str) -> Vec<RemoteEvent> {
    let mut out = vec![];
    for it in items.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        if it["status"].as_str() == Some("cancelled") {
            continue;
        }
        let Some(uid) = it["id"].as_str() else { continue };
        let (st, en) = (&it["start"], &it["end"]);
        let mut e = RemoteEvent { account: account.into(), uid: uid.into(), title: text(it, "summary"), location: text(it, "location"), series: text(it, "recurringEventId"), ..Default::default() };
        if e.title.is_empty() {
            e.title = "(no title)".into();
        }
        if let Some(d) = st["date"].as_str() {
            let (Some(a), Some(b)) = (cd::parse_date(d), en["date"].as_str().and_then(cd::parse_date)) else { continue };
            e.all_day = true;
            e.sdate = cd::fmt_date(a);
            e.edate = cd::fmt_date(b.max(a + 1));
        } else {
            let (Some(a), Some(b)) = (st["dateTime"].as_str().and_then(cd::parse_rfc3339), en["dateTime"].as_str().and_then(cd::parse_rfc3339)) else { continue };
            e.s = a;
            e.e = b.max(a);
        }
        let r = &it["reminders"];
        e.remind = if r["useDefault"].as_bool().unwrap_or(false) {
            REMIND_DEFAULT
        } else {
            r["overrides"].as_array().and_then(|o| o.iter().filter_map(|x| x["minutes"].as_i64()).min()).unwrap_or(REMIND_NONE)
        };
        out.push(e);
    }
    out
}

/// Microsoft Graph "calendarView" (asked for UTC) -> events.
pub fn parse_graph(items: &Value, account: &str) -> Vec<RemoteEvent> {
    let mut out = vec![];
    for it in items.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        if it["isCancelled"].as_bool().unwrap_or(false) {
            continue;
        }
        let Some(uid) = it["id"].as_str() else { continue };
        let (Some(st), Some(en)) = (it["start"]["dateTime"].as_str(), it["end"]["dateTime"].as_str()) else { continue };
        let mut e = RemoteEvent {
            account: account.into(),
            uid: uid.into(),
            title: text(it, "subject"),
            location: it["location"]["displayName"].as_str().unwrap_or("").trim().chars().take(300).collect(),
            series: text(it, "seriesMasterId"),
            ..Default::default()
        };
        if e.title.is_empty() {
            e.title = "(no title)".into();
        }
        if it["isAllDay"].as_bool().unwrap_or(false) {
            let (Some(a), Some(b)) = (st.get(0..10).and_then(cd::parse_date), en.get(0..10).and_then(cd::parse_date)) else { continue };
            e.all_day = true;
            e.sdate = cd::fmt_date(a);
            e.edate = cd::fmt_date(b.max(a + 1));
        } else {
            let (Some(a), Some(b)) = (cd::parse_rfc3339(st), cd::parse_rfc3339(en)) else { continue };
            e.s = a;
            e.e = b.max(a);
        }
        e.remind = if it["isReminderOn"].as_bool().unwrap_or(false) { it["reminderMinutesBeforeStart"].as_i64().unwrap_or(15).max(0) } else { REMIND_NONE };
        out.push(e);
    }
    out
}

#[derive(Debug, Clone, Default)]
pub struct AccountState {
    pub status: String, // "ok" | "error" | "reauth" | "unsupported"
    pub error: String,
    pub last_ok: i64,
}

pub struct Calendar {
    conn: Mutex<Connection>,
    busy: Mutex<HashSet<String>>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS local_events(
  id TEXT PRIMARY KEY, title TEXT, location TEXT, notes TEXT, all_day INTEGER,
  sdate TEXT, stime TEXT, edate TEXT, etime TEXT, repeat TEXT, until TEXT, remind INTEGER);
CREATE TABLE IF NOT EXISTS remote_events(
  account TEXT, uid TEXT, title TEXT, location TEXT, all_day INTEGER,
  s INTEGER, e INTEGER, sdate TEXT, edate TEXT, remind INTEGER, series TEXT,
  PRIMARY KEY(account, uid));
CREATE INDEX IF NOT EXISTS remote_s ON remote_events(s);
CREATE TABLE IF NOT EXISTS cal_state(account TEXT PRIMARY KEY, status TEXT, error TEXT, last_ok INTEGER);
CREATE TABLE IF NOT EXISTS nags(key TEXT PRIMARY KEY, ts INTEGER, next INTEGER, done INTEGER);
CREATE TABLE IF NOT EXISTS nag_snooze(key TEXT PRIMARY KEY, until INTEGER);
";

/// One occurrence of an event that can remind, before it is turned into the JSON the browser gets.
struct Candidate {
    key: String,
    title: String,
    calendar: String,
    start: i64,
    end: i64,
    /// Day (local) the event starts on.
    day: i64,
    all_day: bool,
}

/// Reminder phases per occurrence, each with its own "Done":
///  - phase "a": the whole day before the event (from 00:00 local on that day) ...
///  - phase "a": the day before, from 00:00 to 23:30 local
///  - phase "c": one forced "DON'T FORGET" at 23:30 the day before, whatever was pressed (Done only, no snooze)
///  - phase "b": the day of the event, from 00:00 local until the event is over; it starts again
///    even if "a" was marked done.
/// Inside "a" and "b" the reminder repeats on the half hour of the clock (00:00, 00:30, 01:00 ...)
/// until "Done"; "Snooze" just keeps it coming on the next half hour. "Done" in phase "b" ends the
/// reminders for good (until the next repetition of the event, which has its own keys).
const NAG_EVERY: i64 = 30 * 60;
pub const SNOOZE_DEFAULT: i64 = 30 * 60;
/// When the one-off "DON'T FORGET" comes on the day before (minutes after local midnight).
const DONT_FORGET_MIN: i64 = 23 * 60 + 30;

impl Calendar {
    pub fn open(path: &Path) -> Result<Calendar, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        // A copy made before repeating events were known has no series column: add it (the next sync fills it).
        let has_series = conn
            .prepare("PRAGMA table_info(remote_events)")
            .and_then(|mut st| st.query_map([], |r| r.get::<_, String>(1))?.collect::<Result<Vec<_>, _>>())
            .map(|names| names.iter().any(|n| n == "series"))
            .unwrap_or(true);
        if !has_series {
            conn.execute("ALTER TABLE remote_events ADD COLUMN series TEXT", []).map_err(|e| e.to_string())?;
        }
        Ok(Calendar { conn: Mutex::new(conn), busy: Mutex::new(HashSet::new()) })
    }

    pub fn open_memory() -> Calendar {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        Calendar { conn: Mutex::new(conn), busy: Mutex::new(HashSet::new()) }
    }

    /// Marks an account as being synced; false if it already is.
    pub fn begin_sync(&self, account: &str) -> bool {
        self.busy.lock().unwrap().insert(account.to_string())
    }
    pub fn end_sync(&self, account: &str) {
        self.busy.lock().unwrap().remove(account);
    }
    pub fn is_syncing(&self, account: &str) -> bool {
        self.busy.lock().unwrap().contains(account)
    }

    pub fn local_all(&self) -> Vec<LocalEvent> {
        let c = self.conn.lock().unwrap();
        let Ok(mut st) = c.prepare("SELECT id,title,location,notes,all_day,sdate,stime,edate,etime,repeat,until,remind FROM local_events ORDER BY sdate, stime") else { return vec![] };
        let rows = st.query_map([], |r| {
            Ok(LocalEvent {
                id: r.get(0)?,
                title: r.get(1)?,
                location: r.get(2)?,
                notes: r.get(3)?,
                all_day: r.get::<_, i64>(4)? != 0,
                sdate: r.get(5)?,
                stime: r.get(6)?,
                edate: r.get(7)?,
                etime: r.get(8)?,
                repeat: r.get(9)?,
                until: r.get(10)?,
                remind: r.get(11)?,
            })
        });
        match rows {
            Ok(it) => it.filter_map(Result::ok).collect(),
            Err(_) => vec![],
        }
    }

    pub fn local_save(&self, e: &LocalEvent) -> Result<(), String> {
        self.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO local_events(id,title,location,notes,all_day,sdate,stime,edate,etime,repeat,until,remind) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![e.id, e.title, e.location, e.notes, e.all_day as i64, e.sdate, e.stime, e.edate, e.etime, e.repeat, e.until, e.remind],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn local_delete(&self, id: &str) -> bool {
        self.conn.lock().unwrap().execute("DELETE FROM local_events WHERE id=?1", params![id]).map(|n| n > 0).unwrap_or(false)
    }

    /// Replaces everything stored for the account (all or nothing).
    pub fn replace_remote(&self, account: &str, events: &[RemoteEvent]) -> Result<(), String> {
        let mut c = self.conn.lock().unwrap();
        let tx = c.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM remote_events WHERE account=?1", params![account]).map_err(|e| e.to_string())?;
        {
            let mut st = tx
                .prepare("INSERT OR REPLACE INTO remote_events(account,uid,title,location,all_day,s,e,sdate,edate,remind,series) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)")
                .map_err(|e| e.to_string())?;
            for e in events {
                st.execute(params![e.account, e.uid, e.title, e.location, e.all_day as i64, e.s, e.e, e.sdate, e.edate, e.remind, e.series]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Adds (or replaces) one event, e.g. right after it was created in the account's calendar.
    pub fn add_remote(&self, e: &RemoteEvent) -> Result<(), String> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT OR REPLACE INTO remote_events(account,uid,title,location,all_day,s,e,sdate,edate,remind,series) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![e.account, e.uid, e.title, e.location, e.all_day as i64, e.s, e.e, e.sdate, e.edate, e.remind, e.series],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    fn remote_query(&self, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Vec<RemoteEvent> {
        let c = self.conn.lock().unwrap();
        let Ok(mut st) = c.prepare(sql) else { return vec![] };
        let rows = st.query_map(args, |r| {
            Ok(RemoteEvent {
                account: r.get(0)?,
                uid: r.get(1)?,
                title: r.get(2)?,
                location: r.get(3)?,
                all_day: r.get::<_, i64>(4)? != 0,
                s: r.get(5)?,
                e: r.get(6)?,
                sdate: r.get(7)?,
                edate: r.get(8)?,
                remind: r.get(9)?,
                series: r.get::<_, Option<String>>(10)?.unwrap_or_default(),
            })
        });
        match rows {
            Ok(it) => it.filter_map(Result::ok).collect(),
            Err(_) => vec![],
        }
    }

    /// One stored account event.
    pub fn remote_get(&self, account: &str, uid: &str) -> Option<RemoteEvent> {
        self.remote_query(
            "SELECT account,uid,title,location,all_day,s,e,sdate,edate,remind,series FROM remote_events WHERE account=?1 AND uid=?2",
            &[&account, &uid],
        )
        .into_iter()
        .next()
    }

    /// Forgets one stored account event (after it was deleted in the account's calendar).
    pub fn remove_remote(&self, account: &str, uid: &str) {
        let _ = self.conn.lock().unwrap().execute("DELETE FROM remote_events WHERE account=?1 AND uid=?2", params![account, uid]);
    }

    /// Forgets every stored occurrence of a repeating event (and its master, if stored).
    pub fn remove_remote_series(&self, account: &str, series: &str) {
        let _ = self.conn.lock().unwrap().execute("DELETE FROM remote_events WHERE account=?1 AND (series=?2 OR uid=?2)", params![account, series]);
    }

    /// Account events that touch the range [from_ts, to_ts].
    pub fn remote_in(&self, from_ts: i64, to_ts: i64) -> Vec<RemoteEvent> {
        let (fd, td) = (cd::fmt_date(from_ts.div_euclid(86400) - 1), cd::fmt_date(to_ts.div_euclid(86400) + 1));
        self.remote_query(
            "SELECT account,uid,title,location,all_day,s,e,sdate,edate,remind,series FROM remote_events \
             WHERE (all_day=0 AND e>=?1 AND s<=?2) OR (all_day=1 AND edate>=?3 AND sdate<=?4) ORDER BY all_day DESC, s, sdate",
            &[&from_ts, &to_ts, &fd, &td],
        )
    }

    pub fn set_state(&self, account: &str, status: &str, error: &str, last_ok: Option<i64>) {
        let c = self.conn.lock().unwrap();
        let prev: i64 = c.query_row("SELECT last_ok FROM cal_state WHERE account=?1", params![account], |r| r.get(0)).unwrap_or(0);
        let _ = c.execute(
            "INSERT OR REPLACE INTO cal_state(account,status,error,last_ok) VALUES(?1,?2,?3,?4)",
            params![account, status, error, last_ok.unwrap_or(prev)],
        );
    }

    pub fn state(&self, account: &str) -> Option<AccountState> {
        self.conn
            .lock()
            .unwrap()
            .query_row("SELECT status,error,last_ok FROM cal_state WHERE account=?1", params![account], |r| {
                Ok(AccountState { status: r.get(0)?, error: r.get(1)?, last_ok: r.get(2)? })
            })
            .ok()
    }

    pub fn remove_account(&self, account: &str) {
        let c = self.conn.lock().unwrap();
        let _ = c.execute("DELETE FROM remote_events WHERE account=?1", params![account]);
        let _ = c.execute("DELETE FROM cal_state WHERE account=?1", params![account]);
    }

    /// The next half hour of the local clock after `now` (so reminders come at :00 and :30,
    /// like 12:00, 12:30, 01:00, whatever time the first one was shown).
    fn next_slot(now: i64, tz: i64) -> i64 {
        ((now + tz * 60).div_euclid(NAG_EVERY) + 1) * NAG_EVERY - tz * 60
    }

    /// Is it time to remind about this occurrence? True at the first call and then on every half
    /// hour of the clock, unless it was marked done. `once` = only the first call (the forced
    /// "DON'T FORGET").
    fn nag_due(&self, key: &str, now: i64, tz: i64, once: bool, force: bool) -> bool {
        let c = self.conn.lock().unwrap();
        let row: Option<(i64, i64)> = c.query_row("SELECT next,done FROM nags WHERE key=?1", params![key], |r| Ok((r.get(0)?, r.get(1)?))).ok();
        let next = Self::next_slot(now, tz);
        match row {
            None => c.execute("INSERT OR IGNORE INTO nags(key,ts,next,done) VALUES(?1,?2,?3,0)", params![key, now, next]).map(|n| n == 1).unwrap_or(false),
            Some(_) if once => false,
            Some((_, done)) if done != 0 => false,
            Some((n, _)) if force || now >= n => c.execute("UPDATE nags SET next=?2 WHERE key=?1", params![key, next]).is_ok(),
            Some(_) => false,
        }
    }

    /// A key that came back from a toast: the toast layer may put "calendar-" in front (once or twice)
    /// and may leave the "%7C" / "%25" escapes in. Real keys start with "l|" or "r|".
    pub fn clean_key(key: &str) -> String {
        let mut k = key.trim();
        while let Some(rest) = k.strip_prefix("calendar-") {
            k = rest;
        }
        k.replace("%7C", "|").replace("%7c", "|").replace("%25", "%")
    }

    /// For a press made in the page (not on a toast): makes sure the occurrence has a reminder row,
    /// even when its toast was never shown, so Done / Snooze always have something to act on.
    pub fn ensure(&self, key: &str, now: i64, secs: i64) {
        let key = Self::clean_key(key);
        let c = self.conn.lock().unwrap();
        let _ = c.execute("INSERT OR IGNORE INTO nags(key,ts,next,done) VALUES(?1,?2,?3,0)", params![key, now, now + secs]);
    }

    /// The person pressed "Done" (the reminders for this occurrence stop) or "Snooze" (they keep
    /// coming on every half hour; the Upcoming list shows "Snoozed" until Done). Returns false for
    /// an unknown action or for a key the engine never showed (so a mangled key is an error in the
    /// log instead of a silent "ok" that changes nothing). `snooze_secs` is only a fallback.
    pub fn ack(&self, key: &str, action: &str, now: i64, snooze_secs: i64) -> bool {
        let key = Self::clean_key(key);
        let key = key.as_str();
        let c = self.conn.lock().unwrap();
        let known: bool = c.query_row("SELECT 1 FROM nags WHERE key=?1", params![key], |_| Ok(true)).unwrap_or(false);
        if !known {
            return false;
        }
        match action {
            "done" => {
                let _ = c.execute("DELETE FROM nag_snooze WHERE key=?1", params![key]);
                c.execute("UPDATE nags SET done=1 WHERE key=?1", params![key]).is_ok()
            }
            // the page's Done button pressed again: the reminders for this occurrence come back
            "undone" => {
                let _ = c.execute("DELETE FROM nag_snooze WHERE key=?1", params![key]);
                c.execute("UPDATE nags SET done=0 WHERE key=?1", params![key]).is_ok()
            }
            "snooze" => {
                let next: i64 = c.query_row("SELECT next FROM nags WHERE key=?1", params![key], |r| r.get(0)).unwrap_or(now + snooze_secs);
                let _ = c.execute("INSERT OR REPLACE INTO nag_snooze(key,until) VALUES(?1,?2)", params![key, next]);
                c.execute("UPDATE nags SET done=0 WHERE key=?1", params![key]).is_ok()
            }
            _ => false,
        }
    }

    /// What the person did with the reminders of each occurrence, for the "Upcoming" list:
    /// { "<occurrence key>": { "state": "done" | "snoozed", "until": <unix seconds, snoozed only> } }.
    /// The occurrence key is a reminder key without its "#a" / "#b" ending. The day-of reminder
    /// (phase "b") wins over the day-before one ("a"); an occurrence that is neither done nor
    /// snoozed is left out.
    pub fn reminder_states(&self, now: i64) -> Value {
        let c = self.conn.lock().unwrap();
        let mut st = c.prepare("SELECT n.key, n.done, CASE WHEN s.key IS NULL THEN 0 ELSE MAX(s.until,1) END FROM nags n LEFT JOIN nag_snooze s ON s.key=n.key").unwrap();
        let rows: Vec<(String, i64, i64)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().filter_map(Result::ok).collect();
        let mut best: HashMap<String, (u8, i64, i64)> = HashMap::new();
        for (key, done, until) in rows {
            let Some((base, phase)) = key.rsplit_once('#') else { continue };
            let rank = match phase { "b" => 2, "a" => 1, _ => 0 };
            if rank == 0 {
                continue;
            }
            if best.get(base).map(|b| b.0 < rank).unwrap_or(true) {
                best.insert(base.to_string(), (rank, done, until));
            }
        }
        let mut out = serde_json::Map::new();
        for (base, (_, done, until)) in best {
            if done != 0 {
                out.insert(base, json!({ "state": "done" }));
            } else if until > 0 {
                // stays "snoozed" until Done; `until` is the next half hour it comes back
                out.insert(base, json!({ "state": "snoozed", "until": until.max(now) }));
            }
        }
        Value::Object(out)
    }

    /// Reminders that should be shown now. Every event with a reminder (not "None") reminds
    /// all the day before (phase "a") and again on the day itself (phase "b"), every 30 minutes
    /// in each phase until that phase is marked done; a phase also ends when the event is over.
    /// At 23:30 the day before one forced "DON'T FORGET" (phase "c") comes, even after "Done".
    /// Each item's `key` ends in "#a", "#c" or "#b", and that key is what `ack` takes.
    /// `tz` = minutes east of UTC. `emails` maps account ids to addresses (for the "calendar" label).
    pub fn due(&self, now: i64, tz: i64, emails: &HashMap<String, String>) -> Vec<Value> {
        self.due_with(now, tz, emails, false)
    }

    /// `due`, but with `startup` every reminder that is active now and not marked done is returned
    /// at once (the browser has just started), not only the ones whose half hour has come. The
    /// next regular reminder then waits for the next half hour of the clock.
    pub fn due_with(&self, now: i64, tz: i64, emails: &HashMap<String, String>, startup: bool) -> Vec<Value> {
        let mut cands: Vec<Candidate> = vec![];

        // account events
        for e in self.remote_in(now - 3600, now + 3 * 86400) {
            if e.remind == REMIND_NONE {
                continue;
            }
            let who = emails.get(&e.account).cloned().unwrap_or_default();
            if e.all_day {
                let Some(d) = cd::parse_date(&e.sdate) else { continue };
                cands.push(Candidate { key: format!("r|{}|{}|{}", e.account, e.uid, e.sdate), title: e.title, calendar: who, start: cd::local_to_utc(d, 0, tz), end: cd::local_to_utc(d + 1, 0, tz), day: d, all_day: true });
            } else {
                let day = cd::utc_to_local(e.s, tz).0;
                cands.push(Candidate { key: format!("r|{}|{}|{}", e.account, e.uid, e.s), title: e.title, calendar: who, start: e.s, end: e.e.max(e.s + 60), day, all_day: false });
            }
        }

        // local events: look at the days around today
        let today = cd::utc_to_local(now, tz).0;
        for ev in self.local_all() {
            if ev.remind == REMIND_NONE {
                continue;
            }
            let (Some(sd), Some(ed)) = (cd::parse_date(&ev.sdate), cd::parse_date(&ev.edate)) else { continue };
            let until = cd::parse_date(&ev.until);
            let span = ed - sd;
            for d in (today - 1 - span.min(30))..=(today + 3) {
                if !cd::occurs(&ev.repeat, sd, until, d) {
                    continue;
                }
                if ev.all_day {
                    cands.push(Candidate { key: format!("l|{}|{}", ev.id, d), title: ev.title.clone(), calendar: "Local".into(), start: cd::local_to_utc(d, 0, tz), end: cd::local_to_utc(d + span + 1, 0, tz), day: d, all_day: true });
                } else {
                    let (Some(sm), Some(em)) = (cd::parse_hm(&ev.stime), cd::parse_hm(&ev.etime)) else { continue };
                    let start = cd::local_to_utc(d, sm, tz);
                    let end = cd::local_to_utc(d + span, em, tz).max(start + 60);
                    cands.push(Candidate { key: format!("l|{}|{}", ev.id, d), title: ev.title.clone(), calendar: "Local".into(), start, end, day: d, all_day: false });
                }
            }
        }

        let mut out = vec![];
        cands.sort_by_key(|c| (c.start, c.title.clone()));
        for c in cands {
            // (phase, begins, ends)
            let phases = [
                ("a", cd::local_to_utc(c.day - 1, 0, tz), cd::local_to_utc(c.day - 1, DONT_FORGET_MIN, tz).min(c.end)),
                ("c", cd::local_to_utc(c.day - 1, DONT_FORGET_MIN, tz), cd::local_to_utc(c.day, 0, tz).min(c.end)),
                ("b", cd::local_to_utc(c.day, 0, tz), c.end),
            ];
            for (phase, begin, end) in phases {
                let key = format!("{}#{}", c.key, phase);
                if !(begin <= now && now < end) {
                    continue;
                }
                // the "DON'T FORGET" at 23:30 is forced: it comes once whatever was pressed before
                if !self.nag_due(&key, now, tz, phase == "c", startup) {
                    continue;
                }
                let clock = cd::fmt_hm(cd::utc_to_local(c.start, tz).1);
                let message = if now >= c.start {
                    if c.all_day { "All day today".to_string() } else { format!("Started at {clock}") }
                } else {
                    match (c.day - today, c.all_day) {
                        (0, true) => "All day today".to_string(),
                        (0, false) => format!("Today at {clock}"),
                        (1, true) => "All day tomorrow".to_string(),
                        (1, false) => format!("Tomorrow at {clock}"),
                        (_, true) => format!("On {}", cd::fmt_date(c.day)),
                        (_, false) => format!("On {} at {clock}", cd::fmt_date(c.day)),
                    }
                };
                let message = if phase == "c" { format!("DON'T FORGET \u{2014} {message}") } else { message };
                out.push(json!({ "key": key, "phase": phase, "title": c.title, "message": message, "calendar": c.calendar, "start": c.start, "all_day": c.all_day }));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> i64 {
        cd::parse_date(s).unwrap()
    }
    fn ev(v: Value) -> LocalEvent {
        LocalEvent::from_json(&v, || "newid".into()).unwrap()
    }

    #[test]
    fn local_events_are_checked_and_tidied() {
        let e = ev(json!({ "title": "  Lunch  ", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }));
        assert_eq!((e.id.as_str(), e.title.as_str(), e.etime.as_str(), e.edate.as_str()), ("newid", "Lunch", "14:00", "2026-11-12"));
        // end before start -> moved to the start
        let e = ev(json!({ "title": "x", "sdate": "2026-11-12", "stime": "13:00", "edate": "2026-11-12", "etime": "12:00" }));
        assert_eq!(e.etime, "13:00");
        let e = ev(json!({ "title": "", "all_day": true, "sdate": "2026-11-12", "edate": "2026-11-10" }));
        assert_eq!((e.title.as_str(), e.edate.as_str(), e.stime.as_str()), ("(no title)", "2026-11-12", ""));
        // until only matters for repeating events
        let e = ev(json!({ "title": "x", "sdate": "2026-11-12", "stime": "09:00", "repeat": "weekly", "until": "2026-12-31" }));
        assert_eq!((e.repeat.as_str(), e.until.as_str()), ("weekly", "2026-12-31"));
        let e = ev(json!({ "title": "x", "sdate": "2026-11-12", "stime": "09:00", "until": "2026-12-31" }));
        assert_eq!((e.repeat.as_str(), e.until.as_str()), ("none", ""));
        for bad in [
            json!({ "sdate": "nope" }),
            json!({ "sdate": "2026-11-12", "stime": "25:00" }),
            json!({ "sdate": "2026-11-12", "stime": "09:00", "remind": 999999 }),
            json!({ "sdate": "2026-11-12", "stime": "09:00", "id": "../x" }),
            json!({ "sdate": "2026-11-12", "stime": "09:00", "repeat": "daily", "until": "soon" }),
        ] {
            assert!(LocalEvent::from_json(&bad, || "i".into()).is_err(), "{bad}");
        }
    }

    #[test]
    fn saves_lists_and_deletes_local_events() {
        let c = Calendar::open_memory();
        let e = ev(json!({ "id": "a1", "title": "Dentist", "sdate": "2026-11-12", "stime": "10:00", "notes": "bring card" }));
        c.local_save(&e).unwrap();
        c.local_save(&LocalEvent { title: "Dentist 2".into(), ..e.clone() }).unwrap(); // same id: replaced
        let all = c.local_all();
        assert_eq!((all.len(), all[0].title.as_str(), all[0].notes.as_str()), (1, "Dentist 2", "bring card"));
        assert!(c.local_delete("a1") && !c.local_delete("a1"));
        assert!(c.local_all().is_empty());
    }

    #[test]
    fn reads_google_events() {
        let items = json!([
            { "id": "g1", "summary": "Standup", "location": "Room 4", "start": { "dateTime": "2026-11-12T10:00:00+01:00" }, "end": { "dateTime": "2026-11-12T10:30:00+01:00" }, "reminders": { "useDefault": true } },
            { "id": "g2", "summary": "Holiday", "start": { "date": "2026-11-20" }, "end": { "date": "2026-11-21" }, "reminders": { "useDefault": false, "overrides": [{ "method": "popup", "minutes": 30 }, { "method": "email", "minutes": 60 }] } },
            { "id": "g3", "status": "cancelled", "summary": "Gone", "start": { "date": "2026-11-20" }, "end": { "date": "2026-11-21" } },
            { "id": "g4", "start": { "dateTime": "2026-11-12T10:00:00Z" }, "end": { "dateTime": "2026-11-12T11:00:00Z" } },
            { "summary": "no id", "start": { "date": "2026-11-20" }, "end": { "date": "2026-11-21" } }
        ]);
        let r = parse_google(&items, "acc");
        assert_eq!(r.len(), 3);
        assert_eq!((r[0].title.as_str(), r[0].s, r[0].e - r[0].s, r[0].remind), ("Standup", cd::parse_rfc3339("2026-11-12T09:00:00Z").unwrap(), 1800, REMIND_DEFAULT));
        assert_eq!((r[1].all_day, r[1].sdate.as_str(), r[1].edate.as_str(), r[1].remind), (true, "2026-11-20", "2026-11-21", 30));
        assert_eq!((r[2].title.as_str(), r[2].remind), ("(no title)", REMIND_NONE));
    }

    #[test]
    fn reads_graph_events() {
        let items = json!([
            { "id": "m1", "subject": "Review", "location": { "displayName": "Teams" }, "isAllDay": false, "isReminderOn": true, "reminderMinutesBeforeStart": 15,
              "start": { "dateTime": "2026-11-12T14:00:00.0000000", "timeZone": "UTC" }, "end": { "dateTime": "2026-11-12T15:00:00.0000000", "timeZone": "UTC" } },
            { "id": "m2", "subject": "Conference", "isAllDay": true, "isReminderOn": false,
              "start": { "dateTime": "2026-11-18T00:00:00.0000000" }, "end": { "dateTime": "2026-11-20T00:00:00.0000000" } },
            { "id": "m3", "subject": "Cancelled", "isCancelled": true, "start": { "dateTime": "2026-11-18T00:00:00.0000000" }, "end": { "dateTime": "2026-11-18T01:00:00.0000000" } }
        ]);
        let r = parse_graph(&items, "acc");
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].location.as_str(), r[0].s, r[0].remind), ("Teams", cd::parse_rfc3339("2026-11-12T14:00:00Z").unwrap(), 15));
        assert_eq!((r[1].all_day, r[1].sdate.as_str(), r[1].edate.as_str(), r[1].remind), (true, "2026-11-18", "2026-11-20", REMIND_NONE));
    }

    #[test]
    fn stores_account_events_and_finds_them_by_range() {
        let c = Calendar::open_memory();
        let t = |s: &str| cd::parse_rfc3339(s).unwrap();
        let mk = |uid: &str, s: i64, e: i64| RemoteEvent { account: "a".into(), uid: uid.into(), title: uid.into(), s, e, ..Default::default() };
        let all_day = RemoteEvent { account: "a".into(), uid: "hol".into(), title: "hol".into(), all_day: true, sdate: "2026-11-20".into(), edate: "2026-11-22".into(), ..Default::default() };
        c.replace_remote("a", &[mk("x", t("2026-11-12T10:00:00Z"), t("2026-11-12T11:00:00Z")), mk("y", t("2026-12-30T10:00:00Z"), t("2026-12-30T11:00:00Z")), all_day]).unwrap();
        let names = |v: Vec<RemoteEvent>| v.into_iter().map(|e| e.uid).collect::<Vec<_>>();
        assert_eq!(names(c.remote_in(t("2026-11-01T00:00:00Z"), t("2026-11-30T00:00:00Z"))), vec!["hol", "x"]);
        assert_eq!(names(c.remote_in(t("2026-11-21T00:00:00Z"), t("2026-11-21T01:00:00Z"))), vec!["hol"]);
        assert!(c.remote_in(t("2027-01-01T00:00:00Z"), t("2027-02-01T00:00:00Z")).is_empty());
        // a new sync replaces the old copy
        c.replace_remote("a", &[]).unwrap();
        assert!(c.remote_in(0, i64::MAX / 4).is_empty());
        c.set_state("a", "ok", "", Some(5));
        c.set_state("a", "error", "offline", None);
        let s = c.state("a").unwrap();
        assert_eq!((s.status.as_str(), s.error.as_str(), s.last_ok), ("error", "offline", 5));
        c.remove_account("a");
        assert!(c.state("a").is_none());
    }

    #[test]
    fn reminders_run_the_day_before_and_the_day_of_each_with_its_own_done() {
        let c = Calendar::open_memory();
        let tz = 60; // Tunis
        let d = day("2026-11-12");
        let at = |dd: i64, h: i64, m: i64| cd::local_to_utc(dd, h * 60 + m, tz);
        c.local_save(&ev(json!({ "id": "e1", "title": "Lunch", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }))).unwrap();
        c.local_save(&ev(json!({ "id": "e2", "title": "Quiet", "sdate": "2026-11-12", "stime": "13:00", "remind": -1 }))).unwrap();
        c.local_save(&ev(json!({ "id": "e4", "title": "Birthday", "all_day": true, "sdate": "2026-11-12", "remind": 0 }))).unwrap();
        let emails: HashMap<String, String> = HashMap::new();
        let titles = |v: &[Value]| v.iter().map(|x| x["title"].as_str().unwrap().to_string()).collect::<Vec<_>>();

        // day before: starts at 00:00, every 30 minutes
        assert!(c.due(at(d - 2, 23, 59), tz, &emails).is_empty(), "nothing two days before");
        let r = c.due(at(d - 1, 0, 0), tz, &emails);
        assert_eq!(titles(&r), vec!["Birthday", "Lunch"], "'Quiet' has no reminder");
        assert_eq!((r[0]["message"].as_str(), r[1]["message"].as_str()), (Some("All day tomorrow"), Some("Tomorrow at 13:00")));
        assert!(r[1]["key"].as_str().unwrap().ends_with("#a"));
        assert!(c.due(at(d - 1, 0, 29), tz, &emails).is_empty(), "not again within 30 minutes");
        assert_eq!(titles(&c.due(at(d - 1, 0, 30), tz, &emails)), vec!["Birthday", "Lunch"]);

        // Snooze on Lunch at 00:35: it keeps coming on the half hour (01:00), tagged "Snoozed" until Done
        let lunch_a = r[1]["key"].as_str().unwrap().to_string();
        assert!(c.ack(&lunch_a, "snooze", at(d - 1, 0, 35), SNOOZE_DEFAULT));
        let base = lunch_a.rsplit_once('#').unwrap().0.to_string();
        assert_eq!(c.reminder_states(at(d - 1, 0, 36))[base.as_str()]["state"], "snoozed");
        assert!(c.due(at(d - 1, 0, 59), tz, &emails).is_empty());
        assert_eq!(titles(&c.due(at(d - 1, 1, 0), tz, &emails)), vec!["Birthday", "Lunch"]);
        assert_eq!(c.reminder_states(at(d - 1, 1, 1))[base.as_str()]["state"], "snoozed", "still snoozed after it came back");

        // Done in the day-before phase stops that phase only
        assert!(c.ack(&lunch_a, "done", at(d - 1, 1, 10), SNOOZE_DEFAULT));
        assert_eq!(c.reminder_states(at(d - 1, 12, 0))[base.as_str()]["state"], "done");
        assert_eq!(titles(&c.due(at(d - 1, 12, 0), tz, &emails)), vec!["Birthday"]);

        // 23:30: a forced "DON'T FORGET" for both, even though Lunch was marked done; once only
        let r = c.due(at(d - 1, 23, 30), tz, &emails);
        assert_eq!(titles(&r), vec!["Birthday", "Lunch"]);
        assert_eq!(r[1]["message"].as_str(), Some("DON'T FORGET \u{2014} Tomorrow at 13:00"));
        assert!(r.iter().all(|x| x["key"].as_str().unwrap().ends_with("#c")));
        assert!(c.ack(r[1]["key"].as_str().unwrap(), "done", at(d - 1, 23, 31), SNOOZE_DEFAULT));
        assert!(c.due(at(d - 1, 23, 59), tz, &emails).is_empty(), "the DON'T FORGET does not repeat");

        // the day itself: a new phase starts at 00:00
        let r = c.due(at(d, 0, 0), tz, &emails);
        assert_eq!(titles(&r), vec!["Birthday", "Lunch"]);
        assert_eq!((r[0]["message"].as_str(), r[1]["message"].as_str()), (Some("All day today"), Some("Today at 13:00")));
        let lunch_b = r[1]["key"].as_str().unwrap().to_string();
        assert!(c.reminder_states(at(d, 0, 1)).get(base.as_str()).is_none(), "a new day, nothing pressed yet");
        assert!(lunch_b.ends_with("#b") && lunch_b != lunch_a);

        // Done on the day stops it for good
        assert!(c.ack(&lunch_b, "done", at(d, 0, 5), SNOOZE_DEFAULT));
        assert_eq!(c.reminder_states(at(d, 9, 0))[base.as_str()]["state"], "done");
        assert!(!titles(&c.due(at(d, 9, 0), tz, &emails)).contains(&"Lunch".to_string()));
        assert!(!c.ack(&lunch_b, "dance", at(d, 9, 0), 0));

        // once an event is over its reminders stop by themselves; the all-day one runs to midnight
        assert_eq!(titles(&c.due(at(d, 15, 0), tz, &emails)), vec!["Birthday"]);
        assert!(c.due(at(d + 1, 0, 30), tz, &emails).is_empty());
    }

    #[test]
    fn reminders_come_on_the_half_hour_of_the_clock() {
        let c = Calendar::open_memory();
        let tz = 60;
        let d = day("2026-11-12");
        let at = |dd: i64, h: i64, m: i64| cd::local_to_utc(dd, h * 60 + m, tz);
        c.local_save(&ev(json!({ "id": "e1", "title": "Lunch", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }))).unwrap();
        let emails: HashMap<String, String> = HashMap::new();
        // first seen at 00:12: shown at once, then at 00:30, 01:00 (not 00:42, 01:12)
        assert_eq!(c.due(at(d - 1, 0, 12), tz, &emails).len(), 1);
        assert!(c.due(at(d - 1, 0, 29), tz, &emails).is_empty());
        assert_eq!(c.due(at(d - 1, 0, 31), tz, &emails).len(), 1);
        assert!(c.due(at(d - 1, 0, 59), tz, &emails).is_empty());
        assert_eq!(c.due(at(d - 1, 1, 2), tz, &emails).len(), 1);
    }

    #[test]
    fn at_browser_start_every_active_reminder_that_is_not_done_comes_at_once() {
        let c = Calendar::open_memory();
        let tz = 60;
        let d = day("2026-11-12");
        let at = |dd: i64, h: i64, m: i64| cd::local_to_utc(dd, h * 60 + m, tz);
        c.local_save(&ev(json!({ "id": "e1", "title": "Lunch", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }))).unwrap();
        c.local_save(&ev(json!({ "id": "e3", "title": "Gym", "sdate": "2026-11-12", "stime": "18:00", "remind": 10 }))).unwrap();
        let emails: HashMap<String, String> = HashMap::new();
        let titles = |v: &[Value]| v.iter().map(|x| x["title"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        // both were shown at 00:00; at 00:10 the regular poll has nothing, but a browser start shows both
        assert_eq!(c.due(at(d - 1, 0, 0), tz, &emails).len(), 2);
        assert!(c.due(at(d - 1, 0, 10), tz, &emails).is_empty());
        // Gym is marked done: the start shows Lunch only
        let gym = format!("l|e3|{}#a", d);
        assert!(c.ack(&gym, "done", at(d - 1, 0, 11), SNOOZE_DEFAULT));
        assert_eq!(titles(&c.due_with(at(d - 1, 0, 12), tz, &emails, true)), vec!["Lunch"]);
        // and the next regular one waits for the half hour
        assert!(c.due(at(d - 1, 0, 20), tz, &emails).is_empty());
        assert_eq!(titles(&c.due(at(d - 1, 0, 30), tz, &emails)), vec!["Lunch"]);
    }

    #[test]
    fn a_key_from_a_toast_is_cleaned_and_an_unknown_key_is_refused() {
        let c = Calendar::open_memory();
        let tz = 60;
        let d = day("2026-11-12");
        let at = |dd: i64, h: i64, m: i64| cd::local_to_utc(dd, h * 60 + m, tz);
        c.local_save(&ev(json!({ "id": "e1", "title": "Lunch", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }))).unwrap();
        let emails: HashMap<String, String> = HashMap::new();
        let r = c.due(at(d - 1, 0, 0), tz, &emails);
        let key = r[0]["key"].as_str().unwrap().to_string();
        let base = key.rsplit_once('#').unwrap().0.to_string();
        let mangled = format!("calendar-calendar-{}", key.replace('|', "%7C"));
        assert!(c.ack(&mangled, "done", at(d - 1, 0, 1), SNOOZE_DEFAULT));
        assert_eq!(c.reminder_states(at(d - 1, 0, 2))[base.as_str()]["state"], "done");
        assert!(!c.ack("l|nothing|1#a", "done", at(d - 1, 0, 3), SNOOZE_DEFAULT), "never shown");
    }

    #[test]
    fn done_can_be_taken_back() {
        let c = Calendar::open_memory();
        let tz = 60;
        let d = day("2026-11-12");
        let at = |dd: i64, h: i64, m: i64| cd::local_to_utc(dd, h * 60 + m, tz);
        c.local_save(&ev(json!({ "id": "e1", "title": "Lunch", "sdate": "2026-11-12", "stime": "13:00", "remind": 10 }))).unwrap();
        let emails: HashMap<String, String> = HashMap::new();
        let key = c.due(at(d - 1, 0, 0), tz, &emails)[0]["key"].as_str().unwrap().to_string();
        let base = key.rsplit_once('#').unwrap().0.to_string();
        assert!(c.ack(&key, "done", at(d - 1, 0, 1), SNOOZE_DEFAULT));
        assert!(c.due(at(d - 1, 0, 30), tz, &emails).is_empty());
        assert!(c.ack(&key, "undone", at(d - 1, 0, 31), SNOOZE_DEFAULT));
        assert!(c.reminder_states(at(d - 1, 0, 32)).get(base.as_str()).is_none());
        assert_eq!(c.due(at(d - 1, 1, 0), tz, &emails).len(), 1, "the reminders are back");
    }
}
