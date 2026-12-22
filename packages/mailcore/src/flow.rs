//! One sign-in: opens a loopback listener, waits for the browser to come back
//! with the authorization code, exchanges it for tokens and hands them on.
use std::{
    collections::HashMap,
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use crate::{http, oauth};

#[derive(Debug, Clone, PartialEq)]
pub enum FlowState {
    Waiting,
    Done { email: String, account_id: String },
    Failed(String),
}

#[derive(Clone, Default)]
pub struct Flows(Arc<Mutex<HashMap<String, FlowState>>>, Arc<Mutex<HashMap<String, String>>>);

impl Flows {
    pub fn get(&self, id: &str) -> Option<FlowState> {
        self.0.lock().unwrap().get(id).cloned()
    }
    fn set(&self, id: &str, s: FlowState) {
        self.0.lock().unwrap().insert(id.to_string(), s);
    }
    /// The address of the page the browser ended on after signing in (for example https://localhost/?code=...&state=...),
    /// pasted by the person. Used when the return address is a fixed one that nothing on this computer listens on.
    pub fn paste(&self, id: &str, text: &str) -> Result<(), String> {
        if !matches!(self.get(id), Some(FlowState::Waiting)) {
            return Err("this sign-in is not waiting any more. Start it again.".into());
        }
        let t = text.trim();
        let query = match t.find('?') {
            Some(i) => &t[i + 1..],
            None => t,
        };
        let query = query.split('#').next().unwrap_or("");
        if !query.contains("code=") && !query.contains("error=") {
            return Err("That address has no sign-in code in it. Copy the whole address from the address bar.".into());
        }
        self.1.lock().unwrap().insert(id.to_string(), format!("/?{query}"));
        Ok(())
    }
    fn take_paste(&self, id: &str) -> Option<String> {
        self.1.lock().unwrap().remove(id)
    }
}

pub struct FlowParams {
    pub auth_url: String,
    pub token_url: String,
    pub scopes: Vec<String>,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub login_hint: Option<String>,
    pub timeout: Duration,
    /// A fixed https return address (Yahoo accepts only addresses that were registered exactly, and only https,
    /// for example https://localhost). Nothing on this computer listens there, so the person pastes the address
    /// the browser ends on (see `Flows::paste`).
    pub redirect: Option<String>,
}

fn respond(s: &mut TcpStream, code: u16, text: &str) {
    let safe = text.replace('&', "&amp;").replace('<', "&lt;");
    let body = format!("<!doctype html><meta charset=utf-8><title>Email</title><body style=\"font-family:sans-serif;padding:40px\"><p>{safe}</p>");
    let _ = write!(
        s,
        "HTTP/1.1 {code} X\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

/// Starts a sign-in. Returns (flow id, URL to open in a browser tab).
/// `finish` receives the tokens and the email address and returns the new account id.
pub fn start<F>(flows: &Flows, p: FlowParams, finish: F) -> Result<(String, String), String>
where
    F: FnOnce(http::Tokens, String) -> Result<String, String> + Send + 'static,
{
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (verifier, challenge) = oauth::pkce_pair();
    let state = oauth::random_string(24);
    let redirect = match p.redirect.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        Some(fixed) => fixed.to_string(),
        // "localhost" because Microsoft only accepts that for desktop apps.
        None => format!("http://localhost:{port}/"),
    };
    let id = oauth::random_string(16);
    let url = oauth::auth_url_raw(
        &p.auth_url,
        &p.scopes.join(" "),
        &p.client_id,
        &redirect,
        &challenge,
        &state,
        p.login_hint.as_deref(),
    );
    flows.set(&id, FlowState::Waiting);
    let (flows2, id2) = (flows.clone(), id.clone());
    std::thread::spawn(move || {
        let result = run(listener, &p, &redirect, &verifier, &state, (&flows2, &id2), finish);
        flows2.set(
            &id2,
            match result {
                Ok((email, account_id)) => FlowState::Done { email, account_id },
                Err(e) => FlowState::Failed(e),
            },
        );
    });
    Ok((id, url))
}

fn run<F>(
    listener: TcpListener,
    p: &FlowParams,
    redirect: &str,
    verifier: &str,
    state: &str,
    pasted: (&Flows, &str),
    finish: F,
) -> Result<(String, String), String>
where
    F: FnOnce(http::Tokens, String) -> Result<String, String>,
{
    let deadline = Instant::now() + p.timeout;
    let code = loop {
        if Instant::now() > deadline {
            return Err("the sign-in took too long and was cancelled".into());
        }
        if let Some(target) = pasted.0.take_paste(pasted.1) {
            match oauth::parse_callback(&target, state) {
                Ok(code) => break code,
                Err(e) => return Err(e),
            }
        }
        match listener.accept() {
            Ok((mut s, _)) => {
                let _ = s.set_nonblocking(false);
                let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
                // Read until the end of the request headers (it can arrive in pieces).
                let mut data = Vec::new();
                let mut buf = [0u8; 2048];
                while data.len() < 16 * 1024 && !data.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                }
                let req = String::from_utf8_lossy(&data).to_string();
                let target = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                if !target.contains("code=") && !target.contains("error=") {
                    respond(&mut s, 404, "Not found");
                    continue; // favicon and similar requests
                }
                match oauth::parse_callback(&target, state) {
                    Ok(code) => {
                        respond(&mut s, 200, "Signed in. You can close this tab and go back to the browser.");
                        break code;
                    }
                    Err(e) => {
                        respond(&mut s, 400, &format!("Sign-in failed: {e}"));
                        return Err(e);
                    }
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let tokens = http::exchange_code(&p.token_url, &p.client_id, p.client_secret.as_deref(), &code, verifier, redirect)?;
    let email = tokens
        .id_token
        .as_deref()
        .and_then(oauth::email_from_id_token)
        .ok_or("the provider did not return an email address")?;
    let account_id = finish(tokens, email.clone())?;
    Ok((email, account_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use std::sync::mpsc;

    /// Answers one HTTP request with `json` and reports the request body.
    fn mock_token_server(json: String) -> (String, mpsc::Receiver<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/token", l.local_addr().unwrap().port());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = s.read(&mut buf).unwrap();
                data.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&data).to_string();
                if let Some(i) = text.find("\r\n\r\n") {
                    let len = text.to_lowercase().split("content-length:").nth(1)
                        .and_then(|x| x.trim().split_whitespace().next().and_then(|n| n.parse::<usize>().ok())).unwrap_or(0);
                    if text.len() >= i + 4 + len {
                        tx.send(text[i + 4..].to_string()).unwrap();
                        break;
                    }
                }
            }
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}", json.len());
        });
        (url, rx)
    }

    fn params(token_url: String) -> FlowParams {
        FlowParams {
            auth_url: "https://accounts.example.test/auth".into(),
            token_url,
            scopes: vec!["mail".into(), "openid".into(), "email".into()],
            client_id: "cid".into(),
            client_secret: Some("sec".into()),
            login_hint: None,
            timeout: Duration::from_secs(10),
            redirect: None,
        }
    }

    fn browser_comes_back(auth_url: &str, query_tail: &str) -> String {
        let u = url::Url::parse(auth_url).unwrap();
        let q: HashMap<_, _> = u.query_pairs().into_owned().collect();
        let redirect = url::Url::parse(&q["redirect_uri"]).unwrap();
        let mut c = TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).unwrap();
        let tail = query_tail.replace("STATE", &q["state"]);
        let request = format!("GET /?{tail} HTTP/1.1\r\nHost: localhost\r\n\r\n");
        // Send it in two pieces on purpose: the engine must cope with that.
        let (a, b) = request.split_at(7);
        c.write_all(a.as_bytes()).unwrap();
        c.flush().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        c.write_all(b.as_bytes()).unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        out
    }

    fn wait(flows: &Flows, id: &str) -> FlowState {
        for _ in 0..100 {
            match flows.get(id) {
                Some(FlowState::Waiting) | None => std::thread::sleep(Duration::from_millis(50)),
                Some(s) => return s,
            }
        }
        panic!("flow did not finish");
    }

    #[test]
    fn full_sign_in_with_a_mock_token_server() {
        let jwt = format!("h.{}.s", URL_SAFE_NO_PAD.encode(br#"{"email":"me@gmail.com"}"#));
        let (token_url, seen) = mock_token_server(format!(r#"{{"access_token":"at","refresh_token":"rt","expires_in":3600,"id_token":"{jwt}"}}"#));
        let flows = Flows::default();
        let (id, url) = start(&flows, params(token_url), |t, email| {
            assert_eq!(t.refresh_token.as_deref(), Some("rt"));
            assert_eq!(email, "me@gmail.com");
            Ok("acc1".into())
        })
        .unwrap();
        assert!(url.contains("code_challenge_method=S256"));
        let page = browser_comes_back(&url, "code=abc123&state=STATE");
        assert!(page.contains("200") && page.contains("Signed in"));
        assert_eq!(wait(&flows, &id), FlowState::Done { email: "me@gmail.com".into(), account_id: "acc1".into() });
        let body = seen.recv().unwrap();
        assert!(body.contains("code=abc123") && body.contains("code_verifier=") && body.contains("client_secret=sec"));
    }

    #[test]
    fn pasting_the_final_address_completes_the_sign_in() {
        let jwt = format!("h.{}.s", URL_SAFE_NO_PAD.encode(br#"{"email":"me@y.com"}"#));
        let (token_url, seen) = mock_token_server(format!(r#"{{"access_token":"at","refresh_token":"rt","expires_in":3600,"id_token":"{jwt}"}}"#));
        let flows = Flows::default();
        let mut p = params(token_url);
        p.redirect = Some("https://localhost".into());
        let (id, url) = start(&flows, p, |_, _| Ok("acc1".into())).unwrap();
        let q: HashMap<_, _> = url::Url::parse(&url).unwrap().query_pairs().into_owned().collect();
        assert_eq!(q["redirect_uri"], "https://localhost");
        assert!(flows.paste(&id, "https://localhost/?nothing=here").is_err());
        flows.paste(&id, &format!("  https://localhost/?code=abc&state={}  ", q["state"])).unwrap();
        assert_eq!(wait(&flows, &id), FlowState::Done { email: "me@y.com".into(), account_id: "acc1".into() });
        // the code is redeemed with the same fixed address
        let body = seen.recv().unwrap();
        assert!(body.contains("code=abc") && body.contains("redirect_uri=https%3A%2F%2Flocalhost"));
        assert!(flows.paste(&id, "https://localhost/?code=abc&state=x").is_err(), "not waiting any more");
        // a pasted address with the wrong state is refused like a forged callback
        let (id2, _url2) = start(&flows, params("http://127.0.0.1:9/unused".into()), |_, _| Ok("x".into())).unwrap();
        flows.paste(&id2, "https://localhost/?code=abc&state=forged").unwrap();
        assert!(matches!(wait(&flows, &id2), FlowState::Failed(e) if e.contains("state")));
    }

    #[test]
    fn wrong_state_is_rejected() {
        let flows = Flows::default();
        let (id, url) = start(&flows, params("http://127.0.0.1:9/unused".into()), |_, _| Ok("x".into())).unwrap();
        let page = browser_comes_back(&url, "code=abc&state=forged");
        assert!(page.contains("400"));
        assert!(matches!(wait(&flows, &id), FlowState::Failed(e) if e.contains("state")));
    }

    #[test]
    fn provider_error_and_token_error_are_reported() {
        let flows = Flows::default();
        let (id, url) = start(&flows, params("http://127.0.0.1:9/unused".into()), |_, _| Ok("x".into())).unwrap();
        browser_comes_back(&url, "error=access_denied&state=STATE");
        assert!(matches!(wait(&flows, &id), FlowState::Failed(e) if e.contains("access_denied")));

        let (token_url, _seen) = mock_token_server(r#"{"error":"invalid_grant","error_description":"Bad code"}"#.into());
        let (id, url) = start(&flows, params(token_url), |_, _| Ok("x".into())).unwrap();
        browser_comes_back(&url, "code=zzz&state=STATE");
        assert!(matches!(wait(&flows, &id), FlowState::Failed(e) if e.contains("invalid_grant")));
    }
}
