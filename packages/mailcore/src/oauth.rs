use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{distributions::Alphanumeric, Rng};
use sha2::{Digest, Sha256};
use url::Url;

use crate::provider::ProviderConfig;

/// SASL XOAUTH2 initial response (before base64): used by Gmail, Outlook, Yahoo IMAP/SMTP.
pub fn xoauth2_string(user: &str, access_token: &str) -> String {
    format!("user={user}\x01auth=Bearer {access_token}\x01\x01")
}

pub fn random_string(len: usize) -> String {
    rand::thread_rng().sample_iter(&Alphanumeric).take(len).map(char::from).collect()
}

/// PKCE S256 challenge for a verifier (RFC 7636).
pub fn challenge_from_verifier(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Returns (verifier, challenge).
pub fn pkce_pair() -> (String, String) {
    let v = random_string(64);
    let c = challenge_from_verifier(&v);
    (v, c)
}

/// Build the provider sign-in URL to open in a browser tab.
pub fn auth_url(
    cfg: &ProviderConfig,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    login_hint: Option<&str>,
) -> String {
    auth_url_raw(cfg.auth_url, &cfg.scopes.join(" "), client_id, redirect_uri, challenge, state, login_hint)
}

pub fn auth_url_raw(
    auth: &str,
    scopes: &str,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    login_hint: Option<&str>,
) -> String {
    let mut u = Url::parse(auth).expect("valid auth url");
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", scopes)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", state);
        if auth.contains("google") {
            // Needed to receive a refresh token from Google.
            q.append_pair("access_type", "offline").append_pair("prompt", "consent");
        }
        if auth.contains("microsoftonline") {
            // Without this Microsoft silently reuses the account the browser is already signed in to and goes
            // straight to "Signed in", so another account can never be chosen. This shows the account picker
            // (with "Use another account"), also when signing in again.
            q.append_pair("prompt", "select_account");
        }
        if let Some(h) = login_hint {
            q.append_pair("login_hint", h);
        }
    }
    u.into()
}

/// Reads the email address out of an OpenID id_token. The token comes straight
/// from the provider's token endpoint over TLS, so the signature is not checked.
pub fn email_from_id_token(jwt: &str) -> Option<String> {
    let payload = jwt.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    ["email", "preferred_username"]
        .iter()
        .find_map(|k| v.get(*k).and_then(|x| x.as_str()))
        .filter(|e| e.contains('@'))
        .map(str::to_string)
}

/// Parse the request target of the loopback redirect, e.g. "/?code=abc&state=xyz".
/// Verifies `state` and returns the authorization code.
pub fn parse_callback(target: &str, expected_state: &str) -> Result<String, String> {
    let u = Url::parse(&format!("http://127.0.0.1{target}")).map_err(|e| e.to_string())?;
    let get = |k: &str| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    if let Some(err) = get("error") {
        return Err(format!("provider returned error: {err}"));
    }
    if get("state").as_deref() != Some(expected_state) {
        return Err("state mismatch".into());
    }
    get("code").ok_or_else(|| "missing code".into())
}

fn form(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish()
}

/// Form body for exchanging the authorization code at the token endpoint.
pub fn token_request_body(client_id: &str, code: &str, verifier: &str, redirect_uri: &str) -> String {
    form(&[
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
    ])
}

/// Form body for refreshing an access token.
pub fn refresh_request_body(client_id: &str, refresh_token: &str) -> String {
    form(&[
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::Provider;

    #[test]
    fn pkce_matches_rfc7636_vector() {
        assert_eq!(
            challenge_from_verifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn pkce_pair_is_consistent() {
        let (v, c) = pkce_pair();
        assert_eq!(v.len(), 64);
        assert_eq!(challenge_from_verifier(&v), c);
    }

    #[test]
    fn xoauth2_format() {
        assert_eq!(xoauth2_string("a@b.c", "tok"), "user=a@b.c\u{1}auth=Bearer tok\u{1}\u{1}");
    }

    #[test]
    fn auth_url_contains_required_params() {
        let cfg = Provider::Gmail.config().unwrap();
        let u = auth_url(&cfg, "cid", "http://127.0.0.1:8123/", "chal", "st", Some("me@gmail.com"));
        let url = Url::parse(&u).unwrap();
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["client_id"], "cid");
        assert_eq!(q["access_type"], "offline");
        assert!(q["scope"].contains("https://mail.google.com/") && q["scope"].contains("openid"));
        assert_eq!(q["login_hint"], "me@gmail.com");
    }

    #[test]
    fn outlook_url_has_offline_access_scope_and_no_google_params() {
        let cfg = Provider::Outlook.config().unwrap();
        let u = auth_url(&cfg, "cid", "http://127.0.0.1:8123/", "chal", "st", None);
        assert!(u.contains("offline_access"));
        assert!(!u.contains("access_type"));
        assert!(u.contains("prompt=select_account"));
    }

    #[test]
    fn email_from_token() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"sub":"1","email":"me@gmail.com"}"#);
        assert_eq!(email_from_id_token(&format!("h.{payload}.s")).as_deref(), Some("me@gmail.com"));
        let ms = URL_SAFE_NO_PAD.encode(br#"{"preferred_username":"a@outlook.com"}"#);
        assert_eq!(email_from_id_token(&format!("h.{ms}.s")).as_deref(), Some("a@outlook.com"));
        assert_eq!(email_from_id_token("garbage"), None);
    }

    #[test]
    fn callback_parsing() {
        assert_eq!(parse_callback("/?code=abc%2F1&state=s1", "s1").unwrap(), "abc/1");
        assert!(parse_callback("/?code=abc&state=bad", "s1").is_err());
        assert!(parse_callback("/?error=access_denied&state=s1", "s1").is_err());
        assert!(parse_callback("/?state=s1", "s1").is_err());
    }

    #[test]
    fn token_bodies() {
        let b = token_request_body("cid", "co de", "ver", "http://127.0.0.1:1/");
        assert!(b.contains("grant_type=authorization_code"));
        assert!(b.contains("code=co+de"));
        assert!(refresh_request_body("cid", "rt").contains("grant_type=refresh_token"));
    }
}
