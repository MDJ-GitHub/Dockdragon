//! Copies mail from an IMAP server into the local cache, and pushes local
//! changes (read/unread) back. Generic over the connection so tests can use a
//! plain socket.
use std::{
    collections::HashSet,
    io::{Read, Write},
};

use imap::types::{Flag, NameAttribute};
use mailparse::MailHeaderMap;

use crate::{
    cache::{Cache, NewMsg},
    folders::{classify, Folder},
};

type Res<T> = Result<T, String>;
fn s_err<E: ToString>(e: E) -> String {
    e.to_string()
}

fn kind_of(f: Folder) -> Option<&'static str> {
    match f {
        Folder::Inbox => Some("inbox"),
        Folder::Sent => Some("sent"),
        Folder::Spam => Some("spam"),
        Folder::Trash => Some("trash"),
        Folder::Other => None,
    }
}

/// (server folder name, standard kind) for inbox, sent, spam and trash.
pub fn standard_folders<T: Read + Write>(s: &mut imap::Session<T>) -> Res<Vec<(String, &'static str)>> {
    let names = s.list(None, Some("*")).map_err(s_err)?;
    let mut out: Vec<(String, &'static str)> = vec![];
    for n in names.iter() {
        if n.attributes().iter().any(|a| matches!(a, NameAttribute::NoSelect)) {
            continue;
        }
        let attrs: Vec<String> = n
            .attributes()
            .iter()
            .filter_map(|a| match a {
                NameAttribute::Custom(c) => Some(c.to_string()),
                _ => None,
            })
            .collect();
        let refs: Vec<&str> = attrs.iter().map(String::as_str).collect();
        if let Some(k) = kind_of(classify(n.name(), &refs)) {
            if !out.iter().any(|(_, kk)| *kk == k) {
                out.push((n.name().to_string(), k));
            }
        }
    }
    Ok(out)
}

pub(crate) struct Hdr {
    pub(crate) from_name: String,
    pub(crate) from_addr: String,
    pub(crate) to: String,
    pub(crate) cc: String,
    pub(crate) message_id: String,
    pub(crate) subject: String,
    pub(crate) date: Option<i64>,
}

fn addr_list(v: &str) -> String {
    mailparse::addrparse(v)
        .map(|l| {
            l.iter()
                .flat_map(|a| match a {
                    mailparse::MailAddr::Single(i) => vec![i.addr.clone()],
                    mailparse::MailAddr::Group(g) => g.addrs.iter().map(|i| i.addr.clone()).collect(),
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
}

pub(crate) fn parse_header(raw: &[u8]) -> Hdr {
    let (hs, _) = mailparse::parse_headers(raw).unwrap_or((vec![], 0));
    let subject = hs.get_first_value("Subject").unwrap_or_default().trim().to_string();
    let from = hs.get_first_value("From").unwrap_or_default();
    let (mut name, mut addr) = (String::new(), from.trim().to_string());
    if let Ok(list) = mailparse::addrparse(&from) {
        for a in list.iter() {
            match a {
                mailparse::MailAddr::Single(i) => {
                    name = i.display_name.clone().unwrap_or_default();
                    addr = i.addr.clone();
                    break;
                }
                mailparse::MailAddr::Group(g) => {
                    if let Some(i) = g.addrs.first() {
                        name = i.display_name.clone().unwrap_or_default();
                        addr = i.addr.clone();
                        break;
                    }
                }
            }
        }
    }
    Hdr {
        from_name: name,
        from_addr: addr,
        to: addr_list(&hs.get_first_value("To").unwrap_or_default()),
        cc: addr_list(&hs.get_first_value("Cc").unwrap_or_default()),
        message_id: hs.get_first_value("Message-ID").unwrap_or_default().trim().to_string(),
        subject,
        date: hs.get_first_value("Date").and_then(|d| mailparse::dateparse(&d).ok()),
    }
}

fn uid_list(uids: &[u32]) -> String {
    uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

fn fetch_new_headers<T: Read + Write>(s: &mut imap::Session<T>, uids: &[u32]) -> Res<Vec<NewMsg>> {
    let mut out = vec![];
    for chunk in uids.chunks(50) {
        let fetched = s.uid_fetch(uid_list(chunk), "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER])").map_err(s_err)?;
        for f in fetched.iter() {
            let Some(uid) = f.uid else { continue };
            let h = parse_header(f.header().unwrap_or(b""));
            let ts = f.internal_date().map(|d| d.timestamp()).or(h.date).unwrap_or(0);
            out.push(NewMsg {
                uid,
                from_name: h.from_name,
                from_addr: h.from_addr,
                to_addrs: h.to,
                cc_addrs: h.cc,
                message_id: h.message_id,
                subject: h.subject,
                ts,
                unread: !f.flags().contains(&Flag::Seen),
            });
        }
    }
    Ok(out)
}

fn refresh_flags<T: Read + Write>(s: &mut imap::Session<T>, acct: &str, kind: &str, uids: &[u32], cache: &Cache) -> Res<()> {
    for chunk in uids.chunks(200) {
        let fetched = s.uid_fetch(uid_list(chunk), "(UID FLAGS)").map_err(s_err)?;
        for f in fetched.iter() {
            if let Some(uid) = f.uid {
                cache.set_unread(acct, kind, uid, !f.flags().contains(&Flag::Seen))?;
            }
        }
    }
    Ok(())
}

/// What a folder sync found: the messages seen for the first time, and whether this was the
/// very first sync of the folder (then they are old mail, not "new" mail).
pub struct FolderSync {
    pub fresh: Vec<NewMsg>,
    pub first: bool,
}

/// Brings one folder up to date: new mail, changed flags, removed mail.
/// Only the newest `limit` messages are kept.
pub fn sync_folder<T: Read + Write>(
    s: &mut imap::Session<T>,
    acct: &str,
    cache: &Cache,
    name: &str,
    kind: &str,
    limit: usize,
) -> Res<FolderSync> {
    let mb = s.select(name).map_err(s_err)?;
    let validity = mb.uid_validity.unwrap_or(0);
    let prev = cache.set_folder(acct, kind, name, validity)?;
    if prev.is_some() && prev != Some(validity) {
        cache.clear_folder(acct, kind)?; // the server renumbered its messages
    }
    let mut all: Vec<u32> = s.uid_search("ALL").map_err(s_err)?.into_iter().collect();
    all.sort_unstable();
    let window: Vec<u32> = all.iter().rev().take(limit).cloned().collect();
    let in_window: HashSet<u32> = window.iter().cloned().collect();
    let known: HashSet<u32> = cache.known_uids(acct, kind).into_iter().collect();
    let first = prev.is_none() && known.is_empty();

    let stale: Vec<u32> = known.iter().filter(|u| !in_window.contains(u)).cloned().collect();
    cache.delete_uids(acct, kind, &stale)?;

    let fresh: Vec<u32> = window.iter().filter(|u| !known.contains(u)).cloned().collect();
    let kept: Vec<u32> = window.iter().filter(|u| known.contains(u)).cloned().collect();
    if !kept.is_empty() {
        refresh_flags(s, acct, kind, &kept, cache)?;
    }
    let mut msgs = vec![];
    if !fresh.is_empty() {
        msgs = fetch_new_headers(s, &fresh)?;
        cache.upsert(acct, kind, &msgs)?;
    }
    Ok(FolderSync { fresh: msgs, first })
}

fn message_exists<T: Read + Write>(s: &mut imap::Session<T>, uid: u32) -> bool {
    s.uid_fetch(uid.to_string(), "(UID)").map(|f| f.iter().any(|m| m.uid == Some(uid))).unwrap_or(true)
}

/// Moves a message: the MOVE command when the server has it, otherwise copy + delete.
fn move_uid<T: Read + Write>(s: &mut imap::Session<T>, uid: u32, dst: &str) -> Res<()> {
    if s.uid_mv(uid.to_string(), dst).is_ok() {
        return Ok(());
    }
    s.uid_copy(uid.to_string(), dst).map_err(s_err)?;
    s.uid_store(uid.to_string(), "+FLAGS (\\Deleted)").map_err(s_err)?;
    s.uid_expunge(uid.to_string()).map_err(s_err)?;
    Ok(())
}

#[derive(Debug, PartialEq)]
pub enum IdleEvent {
    /// The server says the mailbox changed (new mail, deleted mail, changed flags).
    Changed,
    Timeout,
}

/// Waits (IMAP IDLE) in the selected folder until the server reports a change or `timeout` passes.
/// Servers drop idle connections after about 30 minutes, so call it with something shorter.
pub fn idle_wait<T: Read + Write + imap::extensions::idle::SetReadTimeout>(
    s: &mut imap::Session<T>,
    timeout: std::time::Duration,
) -> Res<IdleEvent> {
    use imap::extensions::idle::WaitOutcome;
    match s.idle().map_err(s_err)?.wait_with_timeout(timeout).map_err(s_err)? {
        WaitOutcome::MailboxChanged => Ok(IdleEvent::Changed),
        WaitOutcome::TimedOut => Ok(IdleEvent::Timeout),
    }
}

/// Sends the queued changes (read/unread, moves) to the server. A change for a message
/// that no longer exists is dropped; other failures stay queued for the next sync.
pub fn push_ops<T: Read + Write>(s: &mut imap::Session<T>, acct: &str, cache: &Cache) -> Res<()> {
    let mut first_error: Option<String> = None;
    for op in cache.pending_ops(acct) {
        let Some(name) = cache.folder_name(acct, &op.folder) else {
            cache.delete_op(op.id);
            continue;
        };
        let result: Res<()> = (|| {
            s.select(&name).map_err(s_err)?;
            match op.kind.as_str() {
                "seen" => s.uid_store(op.uid.to_string(), "+FLAGS (\\Seen)").map(|_| ()).map_err(s_err),
                "unseen" => s.uid_store(op.uid.to_string(), "-FLAGS (\\Seen)").map(|_| ()).map_err(s_err),
                "move" => {
                    let dst = cache.folder_name(acct, &op.arg).ok_or(format!("the server has no {} folder", op.arg))?;
                    move_uid(s, op.uid, &dst)
                }
                _ => Ok(()),
            }
        })();
        match result {
            Ok(()) => cache.delete_op(op.id),
            Err(e) => {
                if !message_exists(s, op.uid) {
                    cache.delete_op(op.id);
                } else if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

#[derive(Debug, Default)]
pub struct SyncReport {
    /// Unread inbox messages that arrived since the last sync (empty on the first sync).
    pub new_inbox: Vec<NewMsg>,
    pub new_messages: usize,
    pub errors: Vec<String>,
}

pub fn sync_account<T: Read + Write>(s: &mut imap::Session<T>, acct: &str, cache: &Cache, limit: usize) -> Res<SyncReport> {
    let mut report = SyncReport::default();
    if let Err(e) = push_ops(s, acct, cache) {
        report.errors.push(e);
    }
    for (name, kind) in standard_folders(s)? {
        match sync_folder(s, acct, cache, &name, kind, limit) {
            Ok(f) => {
                report.new_messages += f.fresh.len();
                if kind == "inbox" && !f.first {
                    report.new_inbox.extend(f.fresh.into_iter().filter(|m| m.unread));
                }
            }
            Err(e) => report.errors.push(format!("{name}: {e}")),
        }
    }
    // Changes that could not be sent yet stay visible locally.
    for op in cache.pending_ops(acct) {
        match op.kind.as_str() {
            "seen" => drop(cache.set_unread(acct, &op.folder, op.uid, false)),
            "unseen" => drop(cache.set_unread(acct, &op.folder, op.uid, true)),
            "move" => drop(cache.delete_uids(acct, &op.folder, &[op.uid])),
            _ => {}
        }
    }
    Ok(report)
}

/// Downloads one message and returns its text and cleaned HTML.
pub fn fetch_body<T: Read + Write>(s: &mut imap::Session<T>, name: &str, uid: u32) -> Res<crate::html_mail::Extracted> {
    s.select(name).map_err(s_err)?;
    let fetched = s.uid_fetch(uid.to_string(), "BODY.PEEK[]").map_err(s_err)?;
    let raw = fetched.iter().find_map(|m| m.body()).ok_or("the message is no longer on the server")?;
    Ok(crate::html_mail::extract(raw))
}

/// Downloads the whole raw message.
pub fn fetch_raw<T: Read + Write>(s: &mut imap::Session<T>, name: &str, uid: u32) -> Res<Vec<u8>> {
    s.select(name).map_err(s_err)?;
    let fetched = s.uid_fetch(uid.to_string(), "BODY.PEEK[]").map_err(s_err)?;
    let raw = fetched.iter().find_map(|m| m.body()).ok_or("the message is no longer on the server")?;
    Ok(raw.to_vec())
}

/// The readable text of a raw mail.
pub fn extract_text(raw: &[u8]) -> String {
    crate::html_mail::extract(raw).text
}

pub fn html_to_text(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut cleaned = String::with_capacity(html.len());
    let mut i = 0;
    while i < html.len() {
        let skip = ["<style", "<script", "<head"].iter().find(|t| lower[i..].starts_with(**t));
        if let Some(t) = skip {
            let close = format!("</{}>", &t[1..]);
            match lower[i..].find(&close) {
                Some(end) => i += end + close.len(),
                None => break,
            }
            continue;
        }
        let ch = html[i..].chars().next().unwrap();
        cleaned.push(ch);
        i += ch.len_utf8();
    }
    let mut out = String::new();
    let mut in_tag = false;
    let mut tag = String::new();
    for ch in cleaned.chars() {
        match ch {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                let t = tag.trim_start_matches('/').to_ascii_lowercase();
                if t.starts_with("br") || t.starts_with("p") && !t.starts_with("pre") || t.starts_with("div") || t.starts_with("tr") || t.starts_with("li") || t.starts_with('h') {
                    out.push('\n');
                }
            }
            _ if in_tag => tag.push(ch),
            _ => out.push(ch),
        }
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    let mut lines: Vec<&str> = out.lines().map(str::trim).collect();
    lines.dedup_by(|a, b| a.is_empty() && b.is_empty());
    lines.join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_parsing_decodes_words() {
        let raw = b"From: =?UTF-8?B?SsO8cmdlbg==?= <j@x.de>\r\nSubject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe?=\r\nDate: Mon, 02 Mar 2026 10:00:00 +0000\r\n\r\n";
        let h = parse_header(raw);
        assert_eq!((h.from_name.as_str(), h.from_addr.as_str(), h.subject.as_str()), ("Jürgen", "j@x.de", "Grüße"));
        assert!(h.date.unwrap() > 1_700_000_000);
    }

    #[test]
    fn header_parsing_reads_recipients_and_message_id() {
        let raw = b"From: a@x.com\r\nTo: Bob <bob@x.com>, carol@x.com\r\nCc: \"Dan, D\" <dan@x.com>\r\nMessage-ID: <abc@x.com>\r\n\r\n";
        let h = parse_header(raw);
        assert_eq!(h.to, "bob@x.com, carol@x.com");
        assert_eq!(h.cc, "dan@x.com");
        assert_eq!(h.message_id, "<abc@x.com>");
    }

    #[test]
    fn text_from_plain_html_and_multipart() {
        assert_eq!(extract_text(b"Subject: x\r\n\r\nhello there"), "hello there");
        let html = b"Content-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>p{}</style></head><body><p>Hi &amp; bye</p><div>Line<br>two</div><script>x()</script></body></html>";
        let t = extract_text(html);
        assert!(t.contains("Hi & bye") && t.contains("Line\ntwo") && !t.contains("x()") && !t.contains("p{}"), "{t:?}");
        let multi = b"Content-Type: multipart/alternative; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nplain part\r\n--B\r\nContent-Type: text/html\r\n\r\n<b>html part</b>\r\n--B--\r\n";
        assert_eq!(extract_text(multi), "plain part");
    }
}
