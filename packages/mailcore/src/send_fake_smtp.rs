//! Sends a message through a small fake SMTP server (no network needed).
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{mpsc, Arc, Mutex},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use mailcore::smtp::{build_message, send_raw, Attach, Outgoing, Security};

#[derive(Default, Debug)]
struct Seen {
    auth: String,
    from: String,
    rcpts: Vec<String>,
    data: String,
}

fn serve(stream: TcpStream, seen: Arc<Mutex<Seen>>, done: mpsc::Sender<()>, accept_token: bool) {
    let mut out = stream.try_clone().unwrap();
    let mut rd = BufReader::new(stream);
    let _ = write!(out, "220 fake smtp ready\r\n");
    let mut line = String::new();
    loop {
        line.clear();
        if rd.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let l = line.trim_end().to_string();
        let up = l.to_ascii_uppercase();
        if up.starts_with("EHLO") || up.starts_with("HELO") {
            let _ = write!(out, "250-fake\r\n250-AUTH XOAUTH2 PLAIN LOGIN\r\n250 8BITMIME\r\n");
        } else if up.starts_with("AUTH XOAUTH2") {
            let b64 = l.split_whitespace().nth(2).unwrap_or("");
            let decoded = String::from_utf8_lossy(&STANDARD.decode(b64).unwrap_or_default()).to_string();
            seen.lock().unwrap().auth = decoded;
            if accept_token {
                let _ = write!(out, "235 2.7.0 Accepted\r\n");
            } else {
                let _ = write!(out, "535 5.7.8 Username and Password not accepted\r\n");
            }
        } else if up.starts_with("MAIL FROM:") {
            seen.lock().unwrap().from = l[10..].trim().to_string();
            let _ = write!(out, "250 ok\r\n");
        } else if up.starts_with("RCPT TO:") {
            seen.lock().unwrap().rcpts.push(l[8..].trim().to_string());
            let _ = write!(out, "250 ok\r\n");
        } else if up == "DATA" {
            let _ = write!(out, "354 go ahead\r\n");
            let mut data = String::new();
            loop {
                let mut d = String::new();
                if rd.read_line(&mut d).unwrap_or(0) == 0 {
                    return;
                }
                if d == ".\r\n" {
                    break;
                }
                data.push_str(&d);
            }
            seen.lock().unwrap().data = data;
            let _ = write!(out, "250 queued\r\n");
        } else if up == "QUIT" {
            let _ = write!(out, "221 bye\r\n");
            let _ = done.send(());
            return;
        } else {
            let _ = write!(out, "250 ok\r\n");
        }
    }
}

fn start(accept_token: bool) -> (u16, Arc<Mutex<Seen>>, mpsc::Receiver<()>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let (tx, rx) = mpsc::channel();
    let s2 = seen.clone();
    std::thread::spawn(move || {
        if let Ok((s, _)) = l.accept() {
            serve(s, s2, tx, accept_token);
        }
    });
    (port, seen, rx)
}

fn message() -> (Vec<u8>, Vec<String>) {
    build_message(&Outgoing {
        html: None,
        from: "me@x.com".into(),
        to: vec!["bob@x.com".into()],
        cc: vec!["carol@x.com".into()],
        subject: "Re: Lunch".into(),
        body: "Sounds good!".into(),
        in_reply_to: Some("<orig@x.com>".into()),
        references: Some("<orig@x.com>".into()),
        attachments: vec![],
    })
    .unwrap()
}

#[test]
fn sends_with_xoauth2_to_all_recipients() {
    let (port, seen, done) = start(true);
    let (raw, rcpts) = message();
    send_raw("127.0.0.1", port, Security::None, "me@x.com", "tok123", "me@x.com", &rcpts, &raw).unwrap();
    done.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.auth, "user=me@x.com\u{1}auth=Bearer tok123\u{1}\u{1}");
    assert!(s.from.contains("me@x.com"));
    assert_eq!(s.rcpts.len(), 2);
    assert!(s.rcpts.iter().any(|r| r.contains("bob@x.com")) && s.rcpts.iter().any(|r| r.contains("carol@x.com")));
    assert!(s.data.contains("Subject: Re: Lunch") && s.data.contains("In-Reply-To: <orig@x.com>") && s.data.contains("Sounds good!"));
}

#[test]
fn a_refused_login_is_an_error_not_a_hang() {
    let (port, _seen, _done) = start(false);
    let (raw, rcpts) = message();
    let err = send_raw("127.0.0.1", port, Security::None, "me@x.com", "bad", "me@x.com", &rcpts, &raw).unwrap_err();
    assert!(!err.is_empty());
}

#[test]
fn sends_a_message_with_an_attachment() {
    let (port, seen, done) = start(true);
    let (raw, rcpts) = build_message(&Outgoing {
        html: None,
        from: "me@x.com".into(),
        to: vec!["bob@x.com".into()],
        cc: vec![],
        subject: "With file".into(),
        body: "see attached".into(),
        in_reply_to: None,
        references: None,
        attachments: vec![Attach { name: "invoice.pdf".into(), mime: "application/pdf".into(), data: b"%PDF-1.4 hello".to_vec() }],
    })
    .unwrap();
    send_raw("127.0.0.1", port, Security::None, "me@x.com", "tok", "me@x.com", &rcpts, &raw).unwrap();
    done.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    let data = seen.lock().unwrap().data.clone();
    assert!(data.contains("multipart/mixed") && data.contains("invoice.pdf") && data.contains("application/pdf") && data.contains("see attached"), "{data}");
    let list = mailcore::html_mail::list_attachments(data.as_bytes());
    assert_eq!(list.len(), 1);
    assert_eq!(mailcore::html_mail::extract_attachment(data.as_bytes(), 0).unwrap().2, b"%PDF-1.4 hello");
}
