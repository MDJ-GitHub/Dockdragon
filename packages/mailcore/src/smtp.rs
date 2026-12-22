//! Writing and sending mail (SMTP with OAuth2 or a password).
use std::time::Duration;

use lettre::{
    address::Envelope,
    message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart},
    transport::smtp::{
        authentication::{Credentials, Mechanism},
        client::Tls,
    },
    Address, Message, SmtpTransport, Transport,
};

use crate::oauth::random_string;

#[derive(Debug)]
pub struct Attach {
    pub name: String,
    pub mime: String,
    pub data: Vec<u8>,
}

pub struct Outgoing {
    pub from: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub body: String,
    /// Optional HTML version; when set the mail is sent as multipart/alternative (plain text + HTML).
    pub html: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
    pub attachments: Vec<Attach>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Security {
    /// Encrypted from the first byte (port 465).
    Wrapper,
    /// Starts plain, then switches to encryption (port 587).
    StartTls,
    /// Tests only.
    None,
}

fn mailbox(a: &str) -> Result<Mailbox, String> {
    a.trim().parse::<Mailbox>().map_err(|_| format!("\"{}\" is not a valid email address", a.trim()))
}

/// Returns the finished message and the addresses it must be delivered to.
pub fn build_message(o: &Outgoing) -> Result<(Vec<u8>, Vec<String>), String> {
    if o.to.is_empty() {
        return Err("Add at least one recipient.".into());
    }
    let from = mailbox(&o.from)?;
    let domain = o.from.rsplit('@').next().unwrap_or("localhost");
    let mut b = Message::builder().from(from).message_id(Some(format!("<{}@{}>", random_string(24), domain))).subject(o.subject.clone());
    let mut rcpts = vec![];
    for t in &o.to {
        let m = mailbox(t)?;
        rcpts.push(m.email.to_string());
        b = b.to(m);
    }
    for c in &o.cc {
        let m = mailbox(c)?;
        rcpts.push(m.email.to_string());
        b = b.cc(m);
    }
    if let Some(id) = o.in_reply_to.as_ref().filter(|s| !s.is_empty()) {
        b = b.in_reply_to(id.clone());
    }
    if let Some(r) = o.references.as_ref().filter(|s| !s.is_empty()) {
        b = b.references(r.clone());
    }
    let html = o.html.as_ref().filter(|h| !h.trim().is_empty());
    let add_files = |mut parts: MultiPart| -> MultiPart {
        for a in &o.attachments {
            let ct = ContentType::parse(&a.mime).unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
            parts = parts.singlepart(Attachment::new(crate::files::sanitize_filename(&a.name)).body(a.data.clone(), ct));
        }
        parts
    };
    let msg = match (html, o.attachments.is_empty()) {
        (None, true) => b.header(ContentType::TEXT_PLAIN).body(o.body.clone()).map_err(|e| e.to_string())?,
        (None, false) => {
            let parts = MultiPart::mixed().singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(o.body.clone()));
            b.multipart(add_files(parts)).map_err(|e| e.to_string())?
        }
        (Some(h), true) => b.multipart(MultiPart::alternative_plain_html(o.body.clone(), h.clone())).map_err(|e| e.to_string())?,
        (Some(h), false) => {
            let parts = MultiPart::mixed().multipart(MultiPart::alternative_plain_html(o.body.clone(), h.clone()));
            b.multipart(add_files(parts)).map_err(|e| e.to_string())?
        }
    };
    Ok((msg.formatted(), rcpts))
}

/// How to sign in to the SMTP server.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Auth {
    /// SASL XOAUTH2 with an access token.
    OAuth2,
    /// User name and password (PLAIN, else LOGIN); only ever sent over an encrypted connection.
    Password,
}

fn transport(host: &str, port: u16, sec: Security, user: &str, secret: &str, auth: Auth) -> Result<SmtpTransport, String> {
    let b = match sec {
        Security::Wrapper => SmtpTransport::relay(host).map_err(|e| e.to_string())?.port(port),
        Security::StartTls => SmtpTransport::starttls_relay(host).map_err(|e| e.to_string())?.port(port),
        Security::None => SmtpTransport::builder_dangerous(host).port(port).tls(Tls::None),
    };
    let mechs = match auth {
        Auth::OAuth2 => vec![Mechanism::Xoauth2],
        Auth::Password => vec![Mechanism::Plain, Mechanism::Login],
    };
    Ok(b.credentials(Credentials::new(user.to_string(), secret.to_string())).authentication(mechs).timeout(Some(Duration::from_secs(30))).build())
}

/// Connects and signs in, without sending anything.
pub fn test_login(host: &str, port: u16, sec: Security, user: &str, secret: &str, auth: Auth) -> Result<(), String> {
    match transport(host, port, sec, user, secret, auth)?.test_connection() {
        Ok(true) => Ok(()),
        Ok(false) => Err("the server did not accept the connection".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// Delivers an already built message through an SMTP server.
#[allow(clippy::too_many_arguments)]
pub fn send_raw_with(host: &str, port: u16, sec: Security, user: &str, secret: &str, auth: Auth, from: &str, to: &[String], raw: &[u8]) -> Result<(), String> {
    let addr = |a: &str| a.parse::<Address>().map_err(|_| format!("bad address {a}"));
    let envelope = Envelope::new(Some(addr(from)?), to.iter().map(|a| addr(a)).collect::<Result<Vec<_>, _>>()?).map_err(|e| e.to_string())?;
    transport(host, port, sec, user, secret, auth)?.send_raw(&envelope, raw).map(|_| ()).map_err(|e| e.to_string())
}

/// Delivers an already built message through the provider's SMTP server (OAuth2).
#[allow(clippy::too_many_arguments)]
pub fn send_raw(host: &str, port: u16, sec: Security, user: &str, token: &str, from: &str, to: &[String], raw: &[u8]) -> Result<(), String> {
    send_raw_with(host, port, sec, user, token, Auth::OAuth2, from, to, raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out() -> Outgoing {
        Outgoing {
            from: "me@x.com".into(),
            to: vec!["Bob <bob@x.com>".into()],
            cc: vec!["carol@x.com".into()],
            subject: "Grüße & more".into(),
            body: "Hello Bob,\nsecond line ünïcode".into(),
            html: None,
            in_reply_to: Some("<orig@x.com>".into()),
            references: Some("<orig@x.com>".into()),
            attachments: vec![],
        }
    }

    #[test]
    fn builds_an_html_alternative() {
        let mut o = out();
        o.html = Some("<div>Hello <b>Bob</b></div>".into());
        let (raw, _) = build_message(&o).unwrap();
        let text = String::from_utf8_lossy(&raw).to_string();
        assert!(text.contains("multipart/alternative"));
        assert!(text.contains("text/html"));
        o.attachments.push(Attach { name: "a.txt".into(), mime: "text/plain".into(), data: b"hi".to_vec() });
        let (raw, _) = build_message(&o).unwrap();
        let text = String::from_utf8_lossy(&raw).to_string();
        assert!(text.contains("multipart/mixed") && text.contains("multipart/alternative"));
    }

    #[test]
    fn builds_a_message_with_attachments() {
        let mut o = out();
        o.attachments = vec![
            Attach { name: "Rechnung Öl.pdf".into(), mime: "application/pdf".into(), data: b"%PDF-1.4 binary \x00\xff".to_vec() },
            Attach { name: "../../evil name?.txt".into(), mime: "not/a valid type!".into(), data: b"hello".to_vec() },
        ];
        let (raw, _) = build_message(&o).unwrap();
        let mail = mailparse::parse_mail(&raw).unwrap();
        assert_eq!(mail.ctype.mimetype, "multipart/mixed");
        assert_eq!(mail.subparts.len(), 3);
        assert_eq!(mail.subparts[0].get_body().unwrap().replace("\r\n", "\n").trim(), "Hello Bob,\nsecond line ünïcode");
        let list = crate::html_mail::list_attachments(&raw);
        assert_eq!(list.len(), 2, "{list:?}");
        assert_eq!((list[0].name.as_str(), list[0].mime.as_str()), ("Rechnung Öl.pdf", "application/pdf"));
        assert_eq!(list[1].name, ".._.._evil name_.txt", "hostile names are cleaned");
        let (_, _, bytes) = crate::html_mail::extract_attachment(&raw, 0).unwrap();
        assert_eq!(bytes, b"%PDF-1.4 binary \x00\xff");
        assert_eq!(list[1].mime, "application/octet-stream", "an invalid type becomes a generic one");
    }

    #[test]
    fn builds_a_proper_message() {
        let (raw, rcpts) = build_message(&out()).unwrap();
        let text = String::from_utf8_lossy(&raw).to_string();
        assert_eq!(rcpts, ["bob@x.com", "carol@x.com"]);
        for h in ["From: me@x.com", "To: Bob <bob@x.com>", "Cc: carol@x.com", "In-Reply-To: <orig@x.com>", "References: <orig@x.com>", "Message-ID: <", "Date: "] {
            assert!(text.contains(h), "missing {h}\n{text}");
        }
        // the subject and body survive (round trip through a real parser)
        let parsed = mailparse::parse_mail(&raw).unwrap();
        use mailparse::MailHeaderMap;
        assert_eq!(parsed.headers.get_first_value("Subject").unwrap(), "Grüße & more");
        assert_eq!(parsed.get_body().unwrap().replace("\r\n", "\n").trim(), "Hello Bob,\nsecond line ünïcode");
    }

    #[test]
    fn rejects_bad_input() {
        let mut o = out();
        o.to = vec![];
        assert!(build_message(&o).is_err());
        let mut o = out();
        o.to = vec!["not an address".into()];
        assert!(build_message(&o).unwrap_err().contains("not a valid email"));
    }
}
