//! End-to-end test of the POP3 client and sync against a small fake POP3 server (no network needed).
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
};

use mailcore::{
    cache::{Cache, Query},
    pop3_client::Pop3,
    pop3_sync,
};

struct Mail {
    uidl: String,
    raw: Vec<u8>,
}
struct World {
    mails: Vec<Mail>,
    /// Whether the server knows TOP (it is an optional command).
    top: bool,
}
type State = Arc<Mutex<World>>;

fn mail(from: &str, subject: &str, body: &str) -> Vec<u8> {
    format!("From: {from}\r\nSubject: {subject}\r\nDate: Mon, 02 Mar 2026 10:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}").into_bytes()
}

fn world(top: bool) -> State {
    Arc::new(Mutex::new(World {
        top,
        mails: vec![
            Mail { uidl: "u1".into(), raw: mail("Sara <sara@x.com>", "Lunch tomorrow?", "Are you free at one?") },
            Mail { uidl: "u2".into(), raw: mail("=?UTF-8?B?SsO8cmdlbg==?= <j@x.de>", "=?UTF-8?Q?Gr=C3=BC=C3=9Fe?=", "line one\r\n.hidden dot\r\nend") },
            Mail { uidl: "u3".into(), raw: mail("news@x.com", "Weekly news", "news") },
        ],
    }))
}

fn serve(state: State) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap().to_string();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(c) = c else { break };
            let st = state.clone();
            std::thread::spawn(move || session(c, st));
        }
    });
    addr
}

fn session(mut c: TcpStream, st: State) {
    let reader = BufReader::new(c.try_clone().unwrap());
    let _ = c.write_all(b"+OK fake pop3 ready\r\n");
    // message numbers are fixed when the session starts
    let snapshot: Vec<String> = st.lock().unwrap().mails.iter().map(|m| m.uidl.clone()).collect();
    let mut gone: Vec<usize> = vec![];
    for line in reader.lines() {
        let Ok(line) = line else { return };
        let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let number = || arg.split_whitespace().next().and_then(|n| n.parse::<usize>().ok()).filter(|n| *n >= 1 && *n <= snapshot.len() && !gone.contains(n));
        let out: Vec<u8> = match cmd.to_ascii_uppercase().as_str() {
            "USER" => b"+OK\r\n".to_vec(),
            "PASS" if arg == "pw" => b"+OK logged in\r\n".to_vec(),
            "PASS" => b"-ERR [AUTH] Username and password not accepted.\r\n".to_vec(),
            "UIDL" => {
                let mut o = b"+OK\r\n".to_vec();
                for (i, u) in snapshot.iter().enumerate() {
                    if !gone.contains(&(i + 1)) {
                        o.extend(format!("{} {}\r\n", i + 1, u).bytes());
                    }
                }
                o.extend(b".\r\n");
                o
            }
            "TOP" | "RETR" => {
                let top = cmd.eq_ignore_ascii_case("TOP");
                let w = st.lock().unwrap();
                match number().and_then(|n| w.mails.iter().find(|m| m.uidl == snapshot[n - 1])) {
                    _ if top && !w.top => b"-ERR unknown command\r\n".to_vec(),
                    None => b"-ERR no such message\r\n".to_vec(),
                    Some(m) => {
                        let body: Vec<u8> = if top {
                            let end = m.raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap_or(m.raw.len());
                            [&m.raw[..end], &b"\r\n"[..]].concat()
                        } else {
                            m.raw.clone()
                        };
                        let mut o = b"+OK\r\n".to_vec();
                        for l in body.split_inclusive(|b| *b == b'\n') {
                            if l.starts_with(b".") {
                                o.push(b'.');
                            }
                            o.extend(l);
                        }
                        if !o.ends_with(b"\r\n") {
                            o.extend(b"\r\n");
                        }
                        o.extend(b".\r\n");
                        o
                    }
                }
            }
            "DELE" => match number() {
                Some(n) => {
                    gone.push(n);
                    b"+OK marked\r\n".to_vec()
                }
                None => b"-ERR no such message\r\n".to_vec(),
            },
            "QUIT" => {
                // deletions only happen when the session ends with QUIT
                let dead: Vec<&String> = gone.iter().map(|n| &snapshot[n - 1]).collect();
                st.lock().unwrap().mails.retain(|m| !dead.contains(&&m.uidl));
                let _ = c.write_all(b"+OK bye\r\n");
                return;
            }
            _ => b"-ERR unknown command\r\n".to_vec(),
        };
        if c.write_all(&out).is_err() {
            return;
        }
    }
}

fn session_to(addr: &str) -> Pop3<TcpStream> {
    let mut p = Pop3::new(TcpStream::connect(addr).unwrap()).unwrap();
    p.login("me", "pw").unwrap();
    p
}

fn inbox(cache: &Cache) -> Vec<mailcore::cache::MsgRow> {
    cache.list(&Query { account_id: Some("a".into()), folder: "inbox".into(), limit: 100, ..Default::default() })
}

fn sync(addr: &str, cache: &Cache, limit: usize, delete_after: bool) -> mailcore::mail_sync::SyncReport {
    let mut p = session_to(addr);
    let r = pop3_sync::sync_account(&mut p, "a", cache, limit, delete_after).unwrap();
    p.quit().unwrap();
    r
}

#[test]
fn a_wrong_password_is_reported_and_a_right_one_signs_in() {
    let addr = serve(world(true));
    let mut p = Pop3::new(TcpStream::connect(&addr).unwrap()).unwrap();
    let e = p.login("me", "nope").unwrap_err();
    assert!(e.contains("user name or password") && e.contains("not accepted"), "{e}");
    session_to(&addr).quit().unwrap();
}

#[test]
fn first_sync_brings_old_mail_quietly_and_later_mail_is_announced() {
    let state = world(true);
    let addr = serve(state.clone());
    let cache = Cache::open_memory().unwrap();

    let r = sync(&addr, &cache, 200, false);
    assert_eq!((r.new_messages, r.new_inbox.len(), r.errors.len()), (3, 0, 0), "old mail is not new mail");
    let rows = inbox(&cache);
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|m| m.unread), "POP3 has no read flags: everything starts unread");
    let j = rows.iter().find(|m| m.from_addr == "j@x.de").unwrap();
    assert_eq!((j.from_name.as_str(), j.subject.as_str()), ("Jürgen", "Grüße"));
    assert!(rows.iter().all(|m| m.ts > 1_700_000_000));
    // the account has the four local folders
    for k in ["inbox", "sent", "spam", "trash"] {
        assert!(cache.folder_name("a", k).is_some(), "{k}");
    }

    assert_eq!(sync(&addr, &cache, 200, false).new_messages, 0, "nothing new, nothing downloaded again");

    state.lock().unwrap().mails.push(Mail { uidl: "u4".into(), raw: mail("Bob <bob@x.com>", "Hello", "hi") });
    let r = sync(&addr, &cache, 200, false);
    assert_eq!(r.new_inbox.len(), 1);
    assert_eq!(r.new_inbox[0].subject, "Hello");
    assert_eq!(inbox(&cache).len(), 4);
}

#[test]
fn read_state_and_trash_are_kept_here_and_survive_syncs() {
    let addr = serve(world(true));
    let cache = Cache::open_memory().unwrap();
    sync(&addr, &cache, 200, false);
    let rows = inbox(&cache);
    let (a, b) = (rows[0].uid, rows[1].uid);
    cache.set_unread("a", "inbox", a, false).unwrap();
    cache.move_message("a", "inbox", "trash", b);
    sync(&addr, &cache, 200, false);
    let rows = inbox(&cache);
    assert_eq!(rows.len(), 2, "the trashed mail is not brought back into the Inbox");
    assert!(!rows.iter().find(|m| m.uid == a).unwrap().unread, "a sync does not make it unread again");
    let trash = cache.list(&Query { account_id: Some("a".into()), folder: "trash".into(), limit: 10, ..Default::default() });
    assert_eq!(trash.len(), 1);
}

#[test]
fn mail_that_left_the_server_leaves_the_cache_and_a_wider_window_brings_older_mail() {
    let state = world(true);
    let addr = serve(state.clone());
    let cache = Cache::open_memory().unwrap();

    sync(&addr, &cache, 2, false);
    let subjects = |c: &Cache| {
        let mut v: Vec<String> = inbox(c).into_iter().map(|m| m.subject).collect();
        v.sort();
        v
    };
    assert_eq!(subjects(&cache), vec!["Grüße", "Weekly news"], "only the newest two");

    sync(&addr, &cache, 3, false); // "Load more"
    assert_eq!(subjects(&cache), vec!["Grüße", "Lunch tomorrow?", "Weekly news"]);

    // deleted on the server (for example by webmail), and the one in the trash goes too
    let j = inbox(&cache).into_iter().find(|m| m.subject == "Grüße").unwrap();
    cache.move_message("a", "inbox", "trash", j.uid);
    state.lock().unwrap().mails.retain(|m| m.uidl != "u2" && m.uidl != "u1");
    sync(&addr, &cache, 200, false);
    assert_eq!(subjects(&cache), vec!["Weekly news"]);
    assert!(cache.list(&Query { account_id: Some("a".into()), folder: "trash".into(), limit: 10, ..Default::default() }).is_empty());
    assert_eq!(cache.pop_list("a").len(), 1);
}

#[test]
fn a_server_without_top_still_works() {
    let addr = serve(world(false));
    let cache = Cache::open_memory().unwrap();
    let r = sync(&addr, &cache, 200, false);
    assert_eq!((r.new_messages, r.errors.len()), (3, 0));
    assert!(inbox(&cache).iter().any(|m| m.subject == "Weekly news"));
}

#[test]
fn bodies_are_downloaded_for_offline_reading_and_dot_lines_are_unstuffed() {
    let addr = serve(world(true));
    let cache = Cache::open_memory().unwrap();
    sync(&addr, &cache, 200, false);
    let j = inbox(&cache).into_iter().find(|m| m.from_addr == "j@x.de").unwrap();
    assert!(cache.body("a", "inbox", j.uid).is_none());

    let mut p = session_to(&addr);
    pop3_sync::prefetch_bodies(&mut p, &cache, "a", 30).unwrap();
    p.quit().unwrap();
    let text = cache.body("a", "inbox", j.uid).unwrap().text;
    assert!(text.contains("line one") && text.contains(".hidden dot") && !text.contains("..hidden"), "{text:?}");

    let mut p = session_to(&addr);
    let raw = pop3_sync::fetch_raw(&mut p, &cache, "a", j.uid).unwrap();
    assert!(raw.starts_with(b"From: =?UTF-8?B?"));
    let body = pop3_sync::fetch_body(&mut p, &cache, "a", j.uid).unwrap();
    assert!(body.text.contains("Hallo") || body.text.contains(".hidden dot"));
    assert!(pop3_sync::fetch_raw(&mut p, &cache, "a", 9999).is_err());
    p.quit().unwrap();
}

#[test]
fn without_a_copy_on_the_server_mail_is_stored_here_before_it_is_deleted_there() {
    let state = world(true);
    let addr = serve(state.clone());
    let cache = Cache::open_memory().unwrap();
    let r = sync(&addr, &cache, 200, true);
    assert_eq!((r.new_messages, r.errors.len()), (3, 0));
    assert!(state.lock().unwrap().mails.is_empty(), "removed from the server after QUIT");
    // every body is already here, and an empty server does not empty the cache
    for m in inbox(&cache) {
        assert!(cache.body("a", "inbox", m.uid).is_some(), "{}", m.subject);
    }
    sync(&addr, &cache, 200, true);
    assert_eq!(inbox(&cache).len(), 3, "this computer holds the only copy");
}

#[test]
fn a_session_that_ends_without_quit_deletes_nothing() {
    let state = world(true);
    let addr = serve(state.clone());
    let cache = Cache::open_memory().unwrap();
    {
        let mut p = session_to(&addr);
        pop3_sync::sync_account(&mut p, "a", &cache, 200, true).unwrap();
        // dropped without QUIT
    }
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert_eq!(state.lock().unwrap().mails.len(), 3);
}

#[test]
fn a_sent_mail_gets_a_local_copy_that_syncs_do_not_remove() {
    let addr = serve(world(true));
    let cache = Cache::open_memory().unwrap();
    sync(&addr, &cache, 200, false);
    pop3_sync::add_sent_copy(&cache, "a", &mail("me@x.com", "Re: Invoice", "ok")).unwrap();
    let q = Query { account_id: Some("a".into()), folder: "sent".into(), limit: 10, ..Default::default() };
    let sent = cache.list(&q);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].subject, "Re: Invoice");
    assert!(!sent[0].unread);
    assert!(cache.body("a", "sent", sent[0].uid).unwrap().text.contains("ok"));
    assert!(inbox(&cache).iter().all(|m| m.uid != sent[0].uid), "its number is not used twice");
    sync(&addr, &cache, 200, false);
    assert_eq!(cache.list(&q).len(), 1);
    let mut p = session_to(&addr);
    assert!(pop3_sync::fetch_raw(&mut p, &cache, "a", sent[0].uid).is_err());
    p.quit().unwrap();
}
