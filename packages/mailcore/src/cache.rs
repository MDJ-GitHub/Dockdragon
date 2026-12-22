//! Local copy of the mail (SQLite): the page reads from here, so it works offline.
//! Also holds the changes waiting to be sent to the server (ops) and the outgoing mail (outbox).
use crate::lockx::LockExt;
use std::{path::Path, sync::Mutex};

use rusqlite::{params, params_from_iter, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MsgRow {
    pub account_id: String,
    pub folder: String,
    pub uid: u32,
    pub from_name: String,
    pub from_addr: String,
    pub to_addrs: String, // comma separated
    pub cc_addrs: String,
    pub message_id: String,
    pub subject: String,
    pub ts: i64,
    pub unread: bool,
}

#[derive(Debug, Clone, Default)]
pub struct NewMsg {
    pub uid: u32,
    pub from_name: String,
    pub from_addr: String,
    pub to_addrs: String,
    pub cc_addrs: String,
    pub message_id: String,
    pub subject: String,
    pub ts: i64,
    pub unread: bool,
}

/// A change waiting to be sent to the server. kind: "seen", "unseen" or "move" (arg = target folder kind).
#[derive(Debug, Clone, PartialEq)]
pub struct PendingOp {
    pub id: i64,
    pub folder: String,
    pub uid: u32,
    pub kind: String,
    pub arg: String,
}

#[derive(Debug, Clone)]
pub struct OutboxItem {
    pub id: i64,
    pub from: String,
    pub to: Vec<String>,
    pub raw: Vec<u8>,
    pub attempts: u32,
}

/// What was downloaded of a message.
#[derive(Debug, Clone, PartialEq)]
pub struct Body {
    pub text: String,
    pub html: Option<String>,
    pub attachments: String, // JSON list
}

#[derive(Default)]
pub struct Query {
    pub account_id: Option<String>,
    /// "all" (inbox + sent), "inbox", "unread", "spam", "sent", "trash", "every" (all four)
    pub folder: String,
    pub search: Option<String>,
    pub limit: usize,
}

/// One RSS / Atom feed of an RSS account.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeedRow {
    pub id: i64,
    pub account_id: String,
    pub url: String,
    pub title: String,
    pub last_check: i64,
    pub last_ok: i64,
    pub error: Option<String>,
    /// Minutes between fetches of this feed; 0 = use the default from Settings.
    pub every: i64,
    /// A limited feed takes in only this many of the newest new items per fetch; 0 = not limited.
    pub limit: i64,
}

pub struct Cache(Mutex<Connection>);

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS folders(account_id TEXT, kind TEXT, name TEXT, validity INTEGER, PRIMARY KEY(account_id, kind));
CREATE TABLE IF NOT EXISTS messages(
  account_id TEXT, folder TEXT, uid INTEGER, from_name TEXT, from_addr TEXT, subject TEXT,
  ts INTEGER, unread INTEGER, body TEXT, to_addrs TEXT, cc_addrs TEXT, message_id TEXT, html TEXT, attachments TEXT,
  PRIMARY KEY(account_id, folder, uid));
CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts DESC);
CREATE TABLE IF NOT EXISTS ops(id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, folder TEXT, uid INTEGER, seen INTEGER, kind TEXT, arg TEXT);
CREATE TABLE IF NOT EXISTS images(url TEXT PRIMARY KEY, mime TEXT, data BLOB, size INTEGER, ts INTEGER);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, uid INTEGER, from_name TEXT, subject TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS feeds(id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, url TEXT, title TEXT, last_check INTEGER DEFAULT 0, last_ok INTEGER DEFAULT 0, error TEXT, every INTEGER DEFAULT 0, limit_items INTEGER DEFAULT 0, UNIQUE(account_id, url));
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, sender TEXT, recipients TEXT, raw BLOB, attempts INTEGER DEFAULT 0, last_error TEXT);
CREATE TABLE IF NOT EXISTS pop_map(account_id TEXT, uid INTEGER, uidl TEXT, PRIMARY KEY(account_id, uid));
CREATE INDEX IF NOT EXISTS pop_map_uidl ON pop_map(account_id, uidl);
";

fn e(x: rusqlite::Error) -> String {
    x.to_string()
}

fn has_column(c: &Connection, table: &str, col: &str) -> bool {
    let mut st = c.prepare(&format!("PRAGMA table_info({table})")).unwrap();
    let names: Vec<String> = st.query_map([], |r| r.get::<_, String>(1)).unwrap().filter_map(Result::ok).collect();
    names.iter().any(|n| n == col)
}

/// Brings a database made by an older version up to date.
fn migrate(c: &Connection) -> Result<(), String> {
    if !has_column(c, "messages", "message_id") {
        for col in ["to_addrs", "cc_addrs", "message_id"] {
            c.execute(&format!("ALTER TABLE messages ADD COLUMN {col} TEXT"), []).map_err(e)?;
        }
        // The cache is only a copy: start it again so the new fields get filled.
        c.execute_batch("DELETE FROM messages; DELETE FROM folders;").map_err(e)?;
    }
    if !has_column(c, "messages", "html") {
        c.execute("ALTER TABLE messages ADD COLUMN html TEXT", []).map_err(e)?;
        // Bodies saved before HTML support have no HTML part: download them again when needed.
        c.execute("UPDATE messages SET body=NULL", []).map_err(e)?;
    }
    if !has_column(c, "messages", "attachments") {
        c.execute("ALTER TABLE messages ADD COLUMN attachments TEXT", []).map_err(e)?;
        c.execute("UPDATE messages SET body=NULL", []).map_err(e)?; // download again to learn the attachments
    }
    if !has_column(c, "ops", "kind") {
        c.execute("ALTER TABLE ops ADD COLUMN kind TEXT", []).map_err(e)?;
        c.execute("ALTER TABLE ops ADD COLUMN arg TEXT", []).map_err(e)?;
        c.execute("UPDATE ops SET kind=CASE seen WHEN 1 THEN 'seen' ELSE 'unseen' END", []).map_err(e)?;
    }
    if !has_column(c, "feeds", "every") {
        c.execute("ALTER TABLE feeds ADD COLUMN every INTEGER DEFAULT 0", []).map_err(e)?;
    }
    if !has_column(c, "feeds", "limit_items") {
        c.execute("ALTER TABLE feeds ADD COLUMN limit_items INTEGER DEFAULT 0", []).map_err(e)?;
        // an earlier test version had a yes/no "limited" (always 10 items): keep those feeds limited
        if has_column(c, "feeds", "limited") {
            c.execute("UPDATE feeds SET limit_items=10 WHERE limited=1", []).map_err(e)?;
        }
    }
    Ok(())
}

// Created after `migrate`, because an older database gets some of these columns only there.
//  - messages_uid:    the new-mail events look a message up by (account, uid) without its folder
//  - messages_unread: the unread badge / unread counts only ever look at unread rows
//  - messages_feed:   RSS: per-feed counts, trimming and removal
fn add_indexes(c: &Connection) -> Result<(), String> {
    c.execute_batch(
        "CREATE INDEX IF NOT EXISTS messages_uid ON messages(account_id, uid);
         CREATE INDEX IF NOT EXISTS messages_unread ON messages(account_id, folder) WHERE unread=1;
         CREATE INDEX IF NOT EXISTS messages_feed ON messages(account_id, folder, from_addr);",
    )
    .map_err(e)
}

const MSG_COLS: &str = "account_id,folder,uid,from_name,from_addr,to_addrs,cc_addrs,message_id,subject,ts,unread";

impl Cache {
    pub fn open(path: &Path) -> Result<Self, String> {
        let c = Connection::open(path).map_err(e)?;
        c.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
             PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16384; PRAGMA journal_size_limit=67108864;",
        )
        .map_err(e)?;
        c.execute_batch(SCHEMA).map_err(e)?;
        migrate(&c)?;
        add_indexes(&c)?;
        let _ = c.execute_batch("PRAGMA optimize;");
        Ok(Cache(Mutex::new(c)))
    }

    pub fn open_memory() -> Result<Self, String> {
        let c = Connection::open_in_memory().map_err(e)?;
        c.execute_batch(SCHEMA).map_err(e)?;
        migrate(&c)?;
        add_indexes(&c)?;
        Ok(Cache(Mutex::new(c)))
    }

    /// Remembers the server's name for a standard folder; returns the previous UIDVALIDITY.
    pub fn set_folder(&self, acct: &str, kind: &str, name: &str, validity: u32) -> Result<Option<u32>, String> {
        let c = self.0.relock();
        let old: Option<i64> = c
            .query_row("SELECT validity FROM folders WHERE account_id=?1 AND kind=?2", params![acct, kind], |r| r.get(0))
            .ok();
        c.execute(
            "INSERT INTO folders(account_id,kind,name,validity) VALUES(?1,?2,?3,?4)
             ON CONFLICT(account_id,kind) DO UPDATE SET name=?3, validity=?4",
            params![acct, kind, name, validity as i64],
        )
        .map_err(e)?;
        Ok(old.map(|v| v as u32))
    }

    pub fn folder_name(&self, acct: &str, kind: &str) -> Option<String> {
        let c = self.0.relock();
        c.query_row("SELECT name FROM folders WHERE account_id=?1 AND kind=?2", params![acct, kind], |r| r.get(0)).ok()
    }

    pub fn clear_folder(&self, acct: &str, kind: &str) -> Result<(), String> {
        self.0.relock().execute("DELETE FROM messages WHERE account_id=?1 AND folder=?2", params![acct, kind]).map_err(e)?;
        Ok(())
    }

    pub fn remove_account(&self, acct: &str) -> Result<(), String> {
        let c = self.0.relock();
        for t in ["folders", "messages", "ops", "outbox", "feeds", "pop_map"] {
            c.execute(&format!("DELETE FROM {t} WHERE account_id=?1"), params![acct]).map_err(e)?;
        }
        Ok(())
    }

    /// POP3 accounts: (number used here, the server's UIDL) of every message known, local Sent copies included.
    pub fn pop_list(&self, acct: &str) -> Vec<(u32, String)> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT uid, uidl FROM pop_map WHERE account_id=?1 ORDER BY uid").unwrap();
        st.query_map(params![acct], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))).unwrap().filter_map(Result::ok).collect()
    }

    pub fn pop_add(&self, acct: &str, uid: u32, uidl: &str) -> Result<(), String> {
        self.0.relock().execute("INSERT OR REPLACE INTO pop_map(account_id,uid,uidl) VALUES(?1,?2,?3)", params![acct, uid as i64, uidl]).map_err(e)?;
        Ok(())
    }

    pub fn pop_remove(&self, acct: &str, uids: &[u32]) -> Result<(), String> {
        let mut c = self.0.relock();
        let tx = c.transaction().map_err(e)?;
        for u in uids {
            tx.execute("DELETE FROM pop_map WHERE account_id=?1 AND uid=?2", params![acct, *u as i64]).map_err(e)?;
        }
        tx.commit().map_err(e)
    }

    pub fn pop_uidl(&self, acct: &str, uid: u32) -> Option<String> {
        self.0.relock().query_row("SELECT uidl FROM pop_map WHERE account_id=?1 AND uid=?2", params![acct, uid as i64], |r| r.get(0)).ok()
    }

    pub fn known_uids(&self, acct: &str, kind: &str) -> Vec<u32> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT uid FROM messages WHERE account_id=?1 AND folder=?2").unwrap();
        st.query_map(params![acct, kind], |r| r.get::<_, i64>(0)).unwrap().filter_map(Result::ok).map(|u| u as u32).collect()
    }

    /// Inserts or updates headers and flags; keeps an already downloaded body.
    pub fn upsert(&self, acct: &str, kind: &str, msgs: &[NewMsg]) -> Result<(), String> {
        let mut c = self.0.relock();
        let tx = c.transaction().map_err(e)?;
        for m in msgs {
            tx.execute(
                "INSERT INTO messages(account_id,folder,uid,from_name,from_addr,to_addrs,cc_addrs,message_id,subject,ts,unread)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                 ON CONFLICT(account_id,folder,uid) DO UPDATE SET
                   from_name=?4, from_addr=?5, to_addrs=?6, cc_addrs=?7, message_id=?8, subject=?9, ts=?10, unread=?11",
                params![acct, kind, m.uid as i64, m.from_name, m.from_addr, m.to_addrs, m.cc_addrs, m.message_id, m.subject, m.ts, m.unread as i64],
            )
            .map_err(e)?;
        }
        tx.commit().map_err(e)
    }

    pub fn delete_uids(&self, acct: &str, kind: &str, uids: &[u32]) -> Result<(), String> {
        let mut c = self.0.relock();
        let tx = c.transaction().map_err(e)?;
        for u in uids {
            tx.execute("DELETE FROM messages WHERE account_id=?1 AND folder=?2 AND uid=?3", params![acct, kind, *u as i64]).map_err(e)?;
        }
        tx.commit().map_err(e)
    }

    pub fn set_unread(&self, acct: &str, kind: &str, uid: u32, unread: bool) -> Result<(), String> {
        self.0.relock().execute(
            "UPDATE messages SET unread=?4 WHERE account_id=?1 AND folder=?2 AND uid=?3",
            params![acct, kind, uid as i64, unread as i64],
        ).map_err(e)?;
        Ok(())
    }

    pub fn list(&self, q: &Query) -> Vec<MsgRow> {
        let mut sql = format!("SELECT {MSG_COLS} FROM messages WHERE 1=1");
        let mut args: Vec<String> = vec![];
        if let Some(a) = &q.account_id {
            args.push(a.clone());
            sql += &format!(" AND account_id=?{}", args.len());
        }
        match q.folder.as_str() {
            "" | "all" => sql += " AND folder IN ('inbox','sent')",
            "unread" => sql += " AND folder='inbox' AND unread=1",
            "every" => sql += " AND folder IN ('inbox','sent','spam','trash')", // the four mail folders (not RSS)
            f => {
                args.push(f.to_string());
                sql += &format!(" AND folder=?{}", args.len());
            }
        }
        if let Some(s) = q.search.as_ref().filter(|s| !s.is_empty()) {
            args.push(format!("%{s}%"));
            let n = args.len();
            sql += &format!(" AND (subject LIKE ?{n} OR from_name LIKE ?{n} OR from_addr LIKE ?{n})");
        }
        sql += &format!(" ORDER BY ts DESC LIMIT {}", q.limit.clamp(1, 5000));
        let c = self.0.relock();
        let mut st = c.prepare(&sql).unwrap();
        st.query_map(params_from_iter(args.iter()), |r| {
            let s = |i: usize| -> rusqlite::Result<String> { Ok(r.get::<_, Option<String>>(i)?.unwrap_or_default()) };
            Ok(MsgRow {
                account_id: s(0)?,
                folder: s(1)?,
                uid: r.get::<_, i64>(2)? as u32,
                from_name: s(3)?,
                from_addr: s(4)?,
                to_addrs: s(5)?,
                cc_addrs: s(6)?,
                message_id: s(7)?,
                subject: s(8)?,
                ts: r.get(9)?,
                unread: r.get::<_, i64>(10)? != 0,
            })
        })
        .unwrap()
        .filter_map(Result::ok)
        .collect()
    }

    pub fn row(&self, acct: &str, kind: &str, uid: u32) -> Option<MsgRow> {
        let q = Query { account_id: Some(acct.into()), folder: kind.into(), limit: 5000, ..Default::default() };
        self.list(&q).into_iter().find(|m| m.uid == uid)
    }

    /// The downloaded content of a message (None if it was not downloaded yet).
    pub fn body(&self, acct: &str, kind: &str, uid: u32) -> Option<Body> {
        let c = self.0.relock();
        c.query_row(
            "SELECT body, html, attachments FROM messages WHERE account_id=?1 AND folder=?2 AND uid=?3",
            params![acct, kind, uid as i64],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)),
        )
        .ok()
        .and_then(|(b, h, a)| b.map(|text| Body { text, html: h, attachments: a.unwrap_or_else(|| "[]".into()) }))
    }

    pub fn set_body(&self, acct: &str, kind: &str, uid: u32, text: &str, html: Option<&str>, attachments_json: &str) -> Result<(), String> {
        self.0.relock().execute(
            "UPDATE messages SET body=?4, html=?5, attachments=?6 WHERE account_id=?1 AND folder=?2 AND uid=?3",
            params![acct, kind, uid as i64, text, html, attachments_json],
        ).map_err(e)?;
        Ok(())
    }

    /// Queues a change for the server (done at the next sync, so it works offline).
    pub fn add_op(&self, acct: &str, folder: &str, uid: u32, kind: &str, arg: &str) -> Result<(), String> {
        self.0.relock().execute(
            "INSERT INTO ops(account_id,folder,uid,seen,kind,arg) VALUES(?1,?2,?3,?4,?5,?6)",
            params![acct, folder, uid as i64, (kind == "seen") as i64, kind, arg],
        ).map_err(e)?;
        Ok(())
    }

    pub fn pending_ops(&self, acct: &str) -> Vec<PendingOp> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT id,folder,uid,COALESCE(kind,''),COALESCE(arg,'') FROM ops WHERE account_id=?1 ORDER BY id").unwrap();
        st.query_map(params![acct], |r| Ok(PendingOp { id: r.get(0)?, folder: r.get(1)?, uid: r.get::<_, i64>(2)? as u32, kind: r.get(3)?, arg: r.get(4)? }))
            .unwrap().filter_map(Result::ok).collect()
    }

    pub fn delete_op(&self, id: i64) {
        let _ = self.0.relock().execute("DELETE FROM ops WHERE id=?1", params![id]);
    }

    /// Unread messages in the inbox (RSS: unread items), per account.
    pub fn unread_counts(&self) -> Vec<(String, u32)> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT account_id, COUNT(*) FROM messages WHERE folder IN ('inbox','rss') AND unread=1 GROUP BY account_id").unwrap();
        st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u32))).unwrap().filter_map(Result::ok).collect()
    }

    // ---- RSS feeds (their items are messages in the folder "rss"; deleted ones move to "rss_trash") ----

    /// Adds a feed; Ok(None) when the account already has it.
    pub fn add_feed(&self, acct: &str, url: &str, title: &str) -> Result<Option<i64>, String> {
        let c = self.0.relock();
        let n = c.execute("INSERT OR IGNORE INTO feeds(account_id,url,title) VALUES(?1,?2,?3)", params![acct, url, title]).map_err(e)?;
        if n == 0 {
            return Ok(None);
        }
        Ok(Some(c.last_insert_rowid()))
    }

    pub fn list_feeds(&self, acct: Option<&str>) -> Vec<FeedRow> {
        let c = self.0.relock();
        let mut st = c
            .prepare("SELECT id,account_id,url,COALESCE(title,''),COALESCE(last_check,0),COALESCE(last_ok,0),error,COALESCE(every,0),COALESCE(limit_items,0) FROM feeds WHERE (?1 IS NULL OR account_id=?1) ORDER BY LOWER(COALESCE(NULLIF(title,''),url)), id")
            .unwrap();
        st.query_map(params![acct], |r| {
            Ok(FeedRow { id: r.get(0)?, account_id: r.get(1)?, url: r.get(2)?, title: r.get(3)?, last_check: r.get(4)?, last_ok: r.get(5)?, error: r.get(6)?, every: r.get(7)?, limit: r.get(8)? })
        })
        .unwrap()
        .filter_map(Result::ok)
        .collect()
    }

    /// Sets how often a feed is fetched (minutes, 0 = the default) and how many new items it takes per fetch
    /// (0 = no limit). False when the feed does not exist.
    pub fn set_feed_options(&self, id: i64, every: i64, limit: i64) -> bool {
        self.0
            .lock()
            .unwrap()
            .execute("UPDATE feeds SET every=?2, limit_items=?3 WHERE id=?1", params![id, every, limit])
            .map(|n| n > 0)
            .unwrap_or(false)
    }

    /// Moves the feeds and items of one RSS account into another (used when older versions left several RSS accounts).
    /// Anything the target already has is kept as it is; the rest of the source is dropped.
    pub fn move_feeds_account(&self, from: &str, to: &str) {
        let c = self.0.relock();
        for q in [
            "UPDATE OR IGNORE feeds SET account_id=?2 WHERE account_id=?1",
            "DELETE FROM feeds WHERE account_id=?1",
            "UPDATE OR IGNORE messages SET account_id=?2 WHERE account_id=?1",
            "DELETE FROM messages WHERE account_id=?1",
            "UPDATE events SET account_id=?2 WHERE account_id=?1",
        ] {
            let _ = if q.contains("?2") { c.execute(q, params![from, to]) } else { c.execute(q, params![from]) };
        }
    }

    pub fn feed(&self, id: i64) -> Option<FeedRow> {
        self.list_feeds(None).into_iter().find(|f| f.id == id)
    }

    /// Records the outcome of fetching a feed (a new title is kept when given).
    pub fn feed_result(&self, id: i64, title: Option<&str>, error: Option<&str>, now: i64) {
        let c = self.0.relock();
        let _ = match error {
            None => c.execute(
                "UPDATE feeds SET last_check=?2, last_ok=?2, error=NULL, title=COALESCE(NULLIF(?3,''), title) WHERE id=?1",
                params![id, now, title.unwrap_or("")],
            ),
            Some(m) => c.execute("UPDATE feeds SET last_check=?2, error=?3 WHERE id=?1", params![id, now, m]),
        };
    }

    /// Removes a feed together with its items.
    pub fn remove_feed(&self, id: i64) -> bool {
        let Some(f) = self.feed(id) else { return false };
        let c = self.0.relock();
        let _ = c.execute("DELETE FROM messages WHERE account_id=?1 AND folder IN ('rss','rss_trash') AND from_addr=?2", params![f.account_id, f.url]);
        c.execute("DELETE FROM feeds WHERE id=?1", params![id]).is_ok()
    }

    /// Unread items per feed address.
    pub fn feed_unread(&self, acct: &str) -> std::collections::HashMap<String, u32> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT from_addr, COUNT(*) FROM messages WHERE account_id=?1 AND folder='rss' AND unread=1 GROUP BY from_addr").unwrap();
        st.query_map(params![acct], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u32))).unwrap().filter_map(Result::ok).collect()
    }

    /// All item ids of the feed, deleted ones included (so a deleted item does not come back).
    pub fn feed_known_uids(&self, acct: &str, url: &str) -> Vec<u32> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT uid FROM messages WHERE account_id=?1 AND folder IN ('rss','rss_trash') AND from_addr=?2").unwrap();
        st.query_map(params![acct, url], |r| r.get::<_, i64>(0)).unwrap().filter_map(Result::ok).map(|u| u as u32).collect()
    }

    pub fn move_message(&self, acct: &str, from: &str, to: &str, uid: u32) {
        let _ = self.0.relock().execute(
            "UPDATE messages SET folder=?3 WHERE account_id=?1 AND folder=?2 AND uid=?4",
            params![acct, from, to, uid as i64],
        );
    }

    /// Keeps the newest `keep` items of a feed (deleted ones count too, so their marks last as long as the items do).
    pub fn prune_feed(&self, acct: &str, url: &str, keep: usize) {
        let _ = self.0.relock().execute(
            "DELETE FROM messages WHERE account_id=?1 AND folder IN ('rss','rss_trash') AND from_addr=?2 AND uid NOT IN
               (SELECT uid FROM messages WHERE account_id=?1 AND folder IN ('rss','rss_trash') AND from_addr=?2 ORDER BY ts DESC LIMIT ?3)",
            params![acct, url, keep as i64],
        );
    }

    // ---- "new mail" events (the browser turns them into notifications) ----

    pub fn add_event(&self, acct: &str, uid: u32, from: &str, subject: &str, ts: i64) {
        let _ = self.0.relock().execute(
            "INSERT INTO events(account_id,uid,from_name,subject,ts) VALUES(?1,?2,?3,?4,?5)",
            params![acct, uid as i64, from, subject, ts],
        );
    }

    pub fn max_event_id(&self) -> i64 {
        self.0.relock().query_row("SELECT COALESCE(MAX(id),0) FROM events", [], |r| r.get(0)).unwrap_or(0)
    }

    /// Events after `since`, oldest first: (id, account id, sender, subject).
    pub fn events_since(&self, since: i64, limit: usize) -> Vec<(i64, String, String, String)> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT id, account_id, from_name, subject FROM events WHERE id>?1 ORDER BY id LIMIT ?2").unwrap();
        st.query_map(params![since, limit as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap().filter_map(Result::ok).collect()
    }

    /// Like `events_since`, plus when the mail was sent (its own date; the arrival time when the
    /// message is not in the cache): (id, account id, sender, subject, sent).
    pub fn events_since_sent(&self, since: i64, limit: usize) -> Vec<(i64, String, String, String, i64)> {
        let c = self.0.relock();
        let mut st = c
            .prepare(
                "SELECT e.id, e.account_id, e.from_name, e.subject, \
                 COALESCE((SELECT m.ts FROM messages m WHERE m.account_id=e.account_id AND m.uid=e.uid ORDER BY m.ts DESC LIMIT 1), e.ts) \
                 FROM events e WHERE e.id>?1 ORDER BY e.id LIMIT ?2",
            )
            .unwrap();
        st.query_map(params![since, limit as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap().filter_map(Result::ok).collect()
    }

    pub fn prune_events(&self, older_than_ts: i64) {
        let _ = self.0.relock().execute("DELETE FROM events WHERE ts<?1", params![older_than_ts]);
    }

    // ---- downloaded pictures (so they load at once next time, and offline) ----

    pub fn get_image(&self, url: &str) -> Option<(String, Vec<u8>)> {
        self.0.relock().query_row("SELECT mime, data FROM images WHERE url=?1", params![url], |r| Ok((r.get(0)?, r.get(1)?))).ok()
    }

    pub fn put_image(&self, url: &str, mime: &str, data: &[u8]) {
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        let _ = self.0.relock().execute(
            "INSERT OR REPLACE INTO images(url,mime,data,size,ts) VALUES(?1,?2,?3,?4,?5)",
            params![url, mime, data, data.len() as i64, ts],
        );
    }

    /// Deletes the oldest pictures until at most `max_bytes` are stored.
    pub fn trim_images(&self, max_bytes: i64) {
        let c = self.0.relock();
        let mut total: i64 = c.query_row("SELECT COALESCE(SUM(size),0) FROM images", [], |r| r.get(0)).unwrap_or(0);
        if total <= max_bytes {
            return;
        }
        let mut st = c.prepare("SELECT url, size FROM images ORDER BY ts ASC").unwrap();
        let rows: Vec<(String, i64)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().filter_map(Result::ok).collect();
        for (url, size) in rows {
            if total <= max_bytes {
                break;
            }
            let _ = c.execute("DELETE FROM images WHERE url=?1", params![url]);
            total -= size;
        }
    }

    // ---- outgoing mail ----

    pub fn add_outbox(&self, acct: &str, sender: &str, recipients: &[String], raw: &[u8]) -> Result<i64, String> {
        let c = self.0.relock();
        c.execute(
            "INSERT INTO outbox(account_id,sender,recipients,raw) VALUES(?1,?2,?3,?4)",
            params![acct, sender, serde_json::to_string(recipients).unwrap(), raw],
        ).map_err(e)?;
        Ok(c.last_insert_rowid())
    }

    pub fn pending_outbox(&self, acct: &str) -> Vec<OutboxItem> {
        let c = self.0.relock();
        let mut st = c.prepare("SELECT id,sender,recipients,raw,attempts FROM outbox WHERE account_id=?1 ORDER BY id").unwrap();
        st.query_map(params![acct], |r| {
            let to: Vec<String> = serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default();
            Ok(OutboxItem { id: r.get(0)?, from: r.get(1)?, to, raw: r.get(3)?, attempts: r.get::<_, i64>(4)? as u32 })
        })
        .unwrap().filter_map(Result::ok).collect()
    }

    pub fn delete_outbox(&self, id: i64) {
        let _ = self.0.relock().execute("DELETE FROM outbox WHERE id=?1", params![id]);
    }

    pub fn fail_outbox(&self, id: i64, error: &str) {
        let _ = self.0.relock().execute("UPDATE outbox SET attempts=attempts+1,last_error=?2 WHERE id=?1", params![id, error]);
    }

    pub fn outbox_count(&self) -> usize {
        self.0.relock().query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get::<_, i64>(0)).unwrap_or(0) as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(uid: u32, subj: &str, ts: i64, unread: bool) -> NewMsg {
        NewMsg { uid, from_name: "Sara".into(), from_addr: "sara@x.com".into(), subject: subj.into(), ts, unread, ..Default::default() }
    }

    #[test]
    fn upsert_list_filters_search_and_keep_body() {
        let c = Cache::open_memory().unwrap();
        c.upsert("a1", "inbox", &[m(1, "Lunch", 100, true), m(2, "Invoice", 200, false)]).unwrap();
        c.upsert("a1", "sent", &[m(1, "Re: Invoice", 300, false)]).unwrap();
        c.upsert("a1", "spam", &[m(1, "WIN", 50, true)]).unwrap();
        let q = |f: &str| Query { folder: f.into(), limit: 50, ..Default::default() };
        assert_eq!(c.list(&q("all")).iter().map(|r| r.subject.as_str()).collect::<Vec<_>>(), ["Re: Invoice", "Invoice", "Lunch"]);
        assert_eq!(c.list(&q("unread")).len(), 1);
        assert_eq!(c.list(&q("spam")).len(), 1);
        assert_eq!(c.list(&q("every")).len(), 4);
        assert_eq!(c.list(&Query { search: Some("invo".into()), ..q("all") }).len(), 2);
        c.set_body("a1", "inbox", 1, "hello", Some("<b>hello</b>"), "[]").unwrap();
        c.upsert("a1", "inbox", &[m(1, "Lunch (edited)", 100, false)]).unwrap();
        assert_eq!(c.body("a1", "inbox", 1), Some(Body { text: "hello".into(), html: Some("<b>hello</b>".into()), attachments: "[]".into() }));
        assert_eq!(c.body("a1", "inbox", 2), None);
        assert_eq!(c.row("a1", "inbox", 1).unwrap().subject, "Lunch (edited)");
        assert_eq!(c.unread_counts(), vec![]);
    }

    #[test]
    fn ops_folders_outbox_and_removal() {
        let c = Cache::open_memory().unwrap();
        assert_eq!(c.set_folder("a1", "inbox", "INBOX", 7).unwrap(), None);
        assert_eq!(c.set_folder("a1", "inbox", "INBOX", 8).unwrap(), Some(7));
        assert_eq!(c.folder_name("a1", "inbox").as_deref(), Some("INBOX"));
        c.add_op("a1", "inbox", 5, "seen", "").unwrap();
        c.add_op("a1", "inbox", 6, "move", "trash").unwrap();
        let ops = c.pending_ops("a1");
        assert_eq!((ops[0].kind.as_str(), ops[1].kind.as_str(), ops[1].arg.as_str()), ("seen", "move", "trash"));
        c.delete_op(ops[0].id);
        assert_eq!(c.pending_ops("a1").len(), 1);
        let id = c.add_outbox("a1", "me@x.com", &["you@x.com".to_string()], b"raw mail").unwrap();
        let items = c.pending_outbox("a1");
        assert_eq!((items[0].id, items[0].to.clone(), items[0].raw.clone()), (id, vec!["you@x.com".to_string()], b"raw mail".to_vec()));
        c.fail_outbox(id, "offline");
        assert_eq!(c.pending_outbox("a1")[0].attempts, 1);
        c.upsert("a1", "inbox", &[m(1, "x", 1, true)]).unwrap();
        c.remove_account("a1").unwrap();
        assert!(c.known_uids("a1", "inbox").is_empty() && c.folder_name("a1", "inbox").is_none());
        assert_eq!(c.outbox_count(), 0);
    }

    #[test]
    fn events_are_numbered_and_pruned() {
        let c = Cache::open_memory().unwrap();
        assert_eq!(c.max_event_id(), 0);
        c.add_event("a1", 1, "Sara", "Lunch", 1000);
        c.add_event("a1", 2, "Bob", "Invoice", 2000);
        assert_eq!(c.max_event_id(), 2);
        let all = c.events_since(0, 10);
        assert_eq!((all.len(), all[0].2.as_str(), all[1].3.as_str()), (2, "Sara", "Invoice"));
        assert_eq!(c.events_since(1, 10).len(), 1);
        assert_eq!(c.events_since(2, 10).len(), 0);
        c.prune_events(1500);
        assert_eq!(c.events_since(0, 10).len(), 1);
    }

    #[test]
    fn image_cache_stores_and_trims_oldest_first() {
        let c = Cache::open_memory().unwrap();
        assert!(c.get_image("https://a/1.png").is_none());
        c.put_image("https://a/1.png", "image/png", &[1u8; 600]);
        std::thread::sleep(std::time::Duration::from_millis(1100));
        c.put_image("https://a/2.png", "image/png", &[2u8; 600]);
        assert_eq!(c.get_image("https://a/1.png").unwrap(), ("image/png".to_string(), vec![1u8; 600]));
        c.trim_images(1000);
        assert!(c.get_image("https://a/1.png").is_none(), "the oldest goes first");
        assert!(c.get_image("https://a/2.png").is_some());
    }

    #[test]
    fn old_databases_are_upgraded() {
        let dir = std::env::temp_dir().join(format!("mailcore-mig-{}", crate::oauth::random_string(8)));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("old.sqlite");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE messages(account_id TEXT, folder TEXT, uid INTEGER, from_name TEXT, from_addr TEXT, subject TEXT, ts INTEGER, unread INTEGER, body TEXT, PRIMARY KEY(account_id, folder, uid));
                 CREATE TABLE folders(account_id TEXT, kind TEXT, name TEXT, validity INTEGER, PRIMARY KEY(account_id, kind));
                 CREATE TABLE ops(id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, folder TEXT, uid INTEGER, seen INTEGER);
                 INSERT INTO messages VALUES('a','inbox',1,'n','a@x.com','s',1,1,NULL);
                 INSERT INTO ops(account_id,folder,uid,seen) VALUES('a','inbox',1,1);",
            ).unwrap();
        }
        let c = Cache::open(&path).unwrap();
        assert!(c.known_uids("a", "inbox").is_empty(), "old rows are dropped so they get refilled");
        c.upsert("a", "inbox", &[m(7, "n", 1, true)]).unwrap();
        c.set_body("a", "inbox", 7, "t", None, "[]").unwrap();
        assert_eq!(c.body("a", "inbox", 7), Some(Body { text: "t".into(), html: None, attachments: "[]".into() }));
        let ops = c.pending_ops("a");
        assert_eq!((ops.len(), ops[0].kind.as_str()), (1, "seen"), "queued changes survive");
        c.upsert("a", "inbox", &[m(1, "new", 1, true)]).unwrap();
    }
}
