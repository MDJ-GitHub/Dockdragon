use std::{net::TcpStream, sync::atomic::{AtomicBool, Ordering}};

use native_tls::{TlsConnector, TlsStream};

use crate::oauth::xoauth2_string;

pub type TlsSession = imap::Session<TlsStream<TcpStream>>;

/// SASL XOAUTH2. On a failed login the server sends an error challenge; answering it with
/// an empty line makes the server finish with a normal "NO", so only the first answer is real.
pub struct XOAuth2 {
    user: String,
    token: String,
    sent: AtomicBool,
}

impl XOAuth2 {
    pub fn new(user: &str, token: &str) -> Self {
        XOAuth2 { user: user.into(), token: token.into(), sent: AtomicBool::new(false) }
    }
}

impl imap::Authenticator for XOAuth2 {
    type Response = String;
    fn process(&self, _challenge: &[u8]) -> Self::Response {
        if self.sent.swap(true, Ordering::SeqCst) {
            String::new()
        } else {
            xoauth2_string(&self.user, &self.token)
        }
    }
}

/// Connects over implicit TLS and signs in with an OAuth2 access token.
pub fn connect(host: &str, port: u16, user: &str, access_token: &str) -> Result<TlsSession, String> {
    let tls = TlsConnector::builder().build().map_err(|e| e.to_string())?;
    let client = imap::connect((host, port), host, &tls).map_err(|e| e.to_string())?;
    client
        .authenticate("XOAUTH2", &XOAuth2::new(user, access_token))
        .map_err(|(e, _)| format!("sign-in to the mail server failed: {e}"))
}

/// Connects with a user name and password (classic IMAP LOGIN). `starttls`: start plain on the port (usually
/// 143) and switch to encryption; otherwise encrypted from the first byte (usually 993). There is no way
/// to send the password unencrypted.
pub fn connect_password(host: &str, port: u16, starttls: bool, user: &str, password: &str) -> Result<TlsSession, String> {
    let tls = TlsConnector::builder().build().map_err(|e| e.to_string())?;
    let client = if starttls { imap::connect_starttls((host, port), host, &tls) } else { imap::connect((host, port), host, &tls) }
        .map_err(|e| format!("could not connect to {host}:{port}: {e}"))?;
    client.login(user, password).map_err(|(e, _)| format!("the mail server refused the user name or password: {e}"))
}
