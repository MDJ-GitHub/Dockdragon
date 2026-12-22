//! Copies mail from a POP3 server into the local cache.
//!
//! POP3 is simpler than IMAP: one mailbox (the Inbox), no read flags and no folders. So read/unread, Spam,
//! Trash and the copies in Sent live only in the local cache (nothing is queued for the server), and a message
//! is told apart by its UIDL, which the cache keeps as a number per account (`pop_map`) because the rest of the
//! engine addresses mail by a number.
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{
    cache::{Cache, NewMsg, Query},
    mail_sync::{parse_header, SyncReport},
    pop3_client::Pop3,
};

type Res<T> = Result<T, String>;

/// The "unique id" of a copy of a sent mail that exists only here (it has no place on the server).
pub const LOCAL_PREFIX: &str = "local-";

/// The folders every account has locally; the server only knows the Inbox.
const FOLDERS: [(&str, &str); 4] = [("inbox", "INBOX"), ("sent", "Sent"), ("spam", "Spam"), ("trash", "Trash")];

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Makes sure the account has its local folders (so reading, moving and attachments find them).
pub fn ensure_folders(cache: &Cache, acct: &str) -> Res<()> {
    for (kind, name) in FOLDERS {
        if cache.folder_name(acct, kind).is_none() {
            cache.set_folder(acct, kind, name, 1)?;
        }
    }
    Ok(())
}

/// Forgets messages (in every folder) and their numbers.
fn forget(cache: &Cache, acct: &str, uids: &[u32]) -> Res<()> {
    if uids.is_empty() {
        return Ok(());
    }
    for (kind, _) in FOLDERS {
        cache.delete_uids(acct, kind, uids)?;
    }
    cache.pop_remove(acct, uids)
}

/// Brings the Inbox up to date: new mail comes in, mail that left the server (or fell out of the newest
/// `limit`) goes. With `delete_after` ("do not keep a copy on the server") every new mail is downloaded in
/// full, stored here and then deleted on the server; nothing is ever dropped from here in that mode, because
/// this computer then holds the only copy.
pub fn sync_account<T: Read + Write>(p: &mut Pop3<T>, acct: &str, cache: &Cache, limit: usize, delete_after: bool) -> Res<SyncReport> {
    let mut report = SyncReport::default();
    // The very first sync brings old mail, which is not "new mail".
    let first = cache.set_folder(acct, "inbox", "INBOX", 1)?.is_none();
    ensure_folders(cache, acct)?;

    let list = p.uidl()?; // oldest first
    let known = cache.pop_list(acct);
    let known_uidl: HashSet<&str> = known.iter().map(|(_, u)| u.as_str()).collect();
    let window: Vec<&(u32, String)> = list.iter().rev().take(limit).collect(); // newest first

    if !delete_after {
        let keep: HashSet<&str> = window.iter().map(|(_, u)| u.as_str()).collect();
        let gone: Vec<u32> = known.iter().filter(|(_, u)| !u.starts_with(LOCAL_PREFIX) && !keep.contains(u.as_str())).map(|(uid, _)| *uid).collect();
        forget(cache, acct, &gone)?;
    }

    let mut next = known.iter().map(|(uid, _)| *uid).max().unwrap_or(0) + 1;
    for (num, uidl) in window.iter().rev().filter(|(_, u)| !known_uidl.contains(u.as_str())).map(|e| (&e.0, &e.1)) {
        match download_one(p, acct, cache, *num, uidl, next, delete_after) {
            Ok(m) => {
                next += 1;
                report.new_messages += 1;
                if !first {
                    report.new_inbox.push(m);
                }
            }
            Err(e) => {
                report.errors.push(e);
                break; // the connection is most likely gone; the next sync continues here
            }
        }
    }
    Ok(report)
}

fn download_one<T: Read + Write>(p: &mut Pop3<T>, acct: &str, cache: &Cache, num: u32, uidl: &str, uid: u32, delete_after: bool) -> Res<NewMsg> {
    let (head, full): (Vec<u8>, Option<Vec<u8>>) = if delete_after {
        let raw = p.retr(num)?;
        (raw.clone(), Some(raw))
    } else {
        // TOP is optional in POP3: when the server does not have it, the whole message is read and only its header kept.
        match p.top(num, 0) {
            Ok(h) => (h, None),
            Err(_) => (p.retr(num)?, None),
        }
    };
    let h = parse_header(&head);
    let t = now();
    let m = NewMsg {
        uid,
        from_name: h.from_name,
        from_addr: h.from_addr,
        to_addrs: h.to,
        cc_addrs: h.cc,
        message_id: h.message_id,
        subject: h.subject,
        ts: h.date.filter(|d| *d > 0 && *d <= t + 86_400).unwrap_or(t),
        unread: true, // POP3 has no read flags: everything starts unread
    };
    cache.upsert(acct, "inbox", std::slice::from_ref(&m))?;
    cache.pop_add(acct, uid, uidl)?;
    if let Some(raw) = full {
        store_body(cache, acct, "inbox", uid, &raw)?;
        // only now, with a safe copy here, is it removed from the server (at QUIT)
        p.dele(num)?;
    }
    Ok(m)
}

/// Stores a downloaded message's text, HTML and attachment list.
pub fn store_body(cache: &Cache, acct: &str, folder: &str, uid: u32, raw: &[u8]) -> Res<()> {
    let t = crate::html_mail::extract(raw);
    cache.set_body(acct, folder, uid, &t.text, t.html.as_deref(), &serde_json::to_string(&t.attachments).unwrap_or_else(|_| "[]".into()))
}

fn numbers<T: Read + Write>(p: &mut Pop3<T>) -> Res<HashMap<String, u32>> {
    Ok(p.uidl()?.into_iter().map(|(n, u)| (u, n)).collect())
}

/// Downloads the whole raw message with this number (see `pop_map`).
pub fn fetch_raw<T: Read + Write>(p: &mut Pop3<T>, cache: &Cache, acct: &str, uid: u32) -> Res<Vec<u8>> {
    let uidl = cache.pop_uidl(acct, uid).ok_or("the message is no longer known")?;
    if uidl.starts_with(LOCAL_PREFIX) {
        return Err("this message exists only on this computer".into());
    }
    let num = *numbers(p)?.get(&uidl).ok_or("the message is no longer on the server")?;
    p.retr(num)
}

/// Downloads one message and returns its text and cleaned HTML.
pub fn fetch_body<T: Read + Write>(p: &mut Pop3<T>, cache: &Cache, acct: &str, uid: u32) -> Res<crate::html_mail::Extracted> {
    Ok(crate::html_mail::extract(&fetch_raw(p, cache, acct, uid)?))
}

/// Downloads the bodies of the newest `count` Inbox messages that have none yet, so they can be read offline.
pub fn prefetch_bodies<T: Read + Write>(p: &mut Pop3<T>, cache: &Cache, acct: &str, count: usize) -> Res<()> {
    let q = Query { account_id: Some(acct.into()), folder: "inbox".into(), limit: count, ..Default::default() };
    let todo: Vec<u32> = cache.list(&q).into_iter().filter(|r| cache.body(acct, "inbox", r.uid).is_none()).map(|r| r.uid).collect();
    if todo.is_empty() {
        return Ok(());
    }
    let nums = numbers(p)?;
    for uid in todo {
        let Some(num) = cache.pop_uidl(acct, uid).and_then(|u| nums.get(&u).copied()) else { continue };
        if let Ok(raw) = p.retr(num) {
            let _ = store_body(cache, acct, "inbox", uid, &raw);
        }
    }
    Ok(())
}

/// Keeps a copy of a mail that was just sent in the local Sent folder (a POP3 server has no Sent folder).
pub fn add_sent_copy(cache: &Cache, acct: &str, raw: &[u8]) -> Res<()> {
    ensure_folders(cache, acct)?;
    let uid = cache.pop_list(acct).iter().map(|(u, _)| *u).max().unwrap_or(0) + 1;
    let h = parse_header(raw);
    let m = NewMsg {
        uid,
        from_name: h.from_name,
        from_addr: h.from_addr,
        to_addrs: h.to,
        cc_addrs: h.cc,
        message_id: h.message_id,
        subject: h.subject,
        ts: now(),
        unread: false,
    };
    cache.pop_add(acct, uid, &format!("{LOCAL_PREFIX}{uid}"))?;
    cache.upsert(acct, "sent", std::slice::from_ref(&m))?;
    store_body(cache, acct, "sent", uid, raw)
}
