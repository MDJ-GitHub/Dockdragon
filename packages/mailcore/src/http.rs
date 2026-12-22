//! Small HTTPS helpers for the OAuth token endpoints.
use crate::lockx::LockExt;
use std::{sync::Arc, time::Duration};

use serde::Deserialize;

#[derive(Debug, Clone)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
    pub id_token: Option<String>,
}

#[derive(Deserialize, Default)]
struct Raw {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    id_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

pub fn parse_token_response(body: &str) -> Result<Tokens, String> {
    let r: Raw = serde_json::from_str(body).map_err(|_| "unexpected answer from the token server".to_string())?;
    if let Some(e) = r.error {
        return Err(format!("{e}: {}", r.error_description.unwrap_or_default()));
    }
    Ok(Tokens {
        access_token: r.access_token.ok_or("the token server sent no access token")?,
        refresh_token: r.refresh_token,
        expires_in: r.expires_in.unwrap_or(3600),
        id_token: r.id_token,
    })
}

pub(crate) fn agent() -> Result<ureq::Agent, String> {
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    Ok(ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .tls_connector(Arc::new(tls))
        .build())
}

// Returns the body also for 4xx answers: providers explain errors in JSON.
fn post_form(url: &str, fields: &[(&str, &str)]) -> Result<String, String> {
    match agent()?.post(url).send_form(fields) {
        Ok(r) => r.into_string().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(_, r)) => r.into_string().map_err(|e| e.to_string()),
        Err(e) => Err(e.to_string()),
    }
}

/// Sends a token request. Yahoo apps that were registered without a client secret answer
/// INVALID_INPUT "client secret not required" when one is sent anyway, so it is sent again without it.
fn post_token<'a>(url: &str, mut f: Vec<(&'a str, &'a str)>, secret: Option<&'a str>) -> Result<Tokens, String> {
    let secret = secret.filter(|s| !s.is_empty());
    if let Some(s) = secret {
        f.push(("client_secret", s));
    }
    let r = parse_token_response(&post_form(url, &f)?);
    if let (Err(e), Some(_)) = (&r, secret) {
        if e.to_lowercase().contains("client secret not required") {
            f.pop();
            return parse_token_response(&post_form(url, &f)?);
        }
    }
    r
}

pub fn exchange_code(
    token_url: &str,
    client_id: &str,
    client_secret: Option<&str>,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<Tokens, String> {
    let f = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
    ];
    post_token(token_url, f, client_secret)
}

pub fn refresh(
    token_url: &str,
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
) -> Result<Tokens, String> {
    let f = vec![
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
    ];
    post_token(token_url, f, client_secret)
}

/// Like `refresh`, but asks for a token for specific scopes (Microsoft hands out one token per
/// service, so the calendar needs its own).
pub fn refresh_scoped(
    token_url: &str,
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
    scope: &str,
) -> Result<Tokens, String> {
    let f = vec![
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
        ("scope", scope),
    ];
    post_token(token_url, f, client_secret)
}

/// GET with a bearer token, answer parsed as JSON. On failure: (HTTP status or 0, short reason).
pub fn get_json(url: &str, bearer: &str, headers: &[(&str, &str)]) -> Result<serde_json::Value, (u16, String)> {
    let agent = agent().map_err(|e| (0, e))?;
    let mut req = agent.get(url).set("Authorization", &format!("Bearer {bearer}")).set("Accept", "application/json");
    for (k, v) in headers {
        req = req.set(k, v);
    }
    match req.call() {
        Ok(r) => r.into_string().map_err(|e| (0, e.to_string())).and_then(|t| serde_json::from_str(&t).map_err(|_| (0, "unexpected answer".to_string()))),
        Err(ureq::Error::Status(c, r)) => Err((c, r.into_string().unwrap_or_default().chars().take(400).collect())),
        Err(e) => Err((0, e.to_string().chars().take(120).collect())),
    }
}

/// Is it safe to fetch this address from here? (Not the user's own computer or network.)
pub fn is_public_url(url: &str) -> bool {
    use std::net::{IpAddr, ToSocketAddrs};
    let Ok(u) = url::Url::parse(url) else { return false };
    let Some(host) = u.host_str() else { return false };
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".local") || host.ends_with(".internal") {
        return false;
    }
    let port = u.port_or_known_default().unwrap_or(443);
    let Ok(addrs) = (host, port).to_socket_addrs() else { return false };
    let mut any = false;
    for a in addrs {
        any = true;
        let private = match a.ip() {
            IpAddr::V4(v) => v.is_loopback() || v.is_private() || v.is_link_local() || v.is_unspecified() || v.is_broadcast() || v.octets()[0] == 0 || (v.octets()[0] == 100 && (64..128).contains(&v.octets()[1])),
            IpAddr::V6(v) => v.is_loopback() || v.is_unspecified() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80,
        };
        if private {
            return false;
        }
    }
    any
}

const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const MAX_IMAGE: u64 = 25 * 1024 * 1024;

/// What kind of picture are these bytes? (Some servers send a wrong content type.)
fn sniff_image(b: &[u8]) -> Option<&'static str> {
    let head = &b[..b.len().min(2048)];
    if b.starts_with(b"\x89PNG") {
        Some("image/png")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF8") {
        Some("image/gif")
    } else if b.len() > 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else if b.len() > 12 && &b[4..12] == b"ftypavif" {
        Some("image/avif")
    } else if b.starts_with(&[0, 0, 1, 0]) {
        Some("image/x-icon")
    } else if b.starts_with(b"BM") {
        Some("image/bmp")
    } else if String::from_utf8_lossy(head).contains("<svg") {
        Some("image/svg+xml")
    } else {
        None
    }
}

/// Downloads a picture: (mime type, bytes) or the reason it failed. Looks like a browser
/// (many image servers refuse anything else), follows a few redirects but never to a
/// private address, and accepts only small real images.
pub fn fetch_image(url: &str, allow_private: bool) -> Result<(String, Vec<u8>), String> {
    fetch_image_with(url, allow_private, 20, MAX_IMAGE)
}

/// `fetch_image` with its own time limit (seconds) and size limit (bytes). Wallpapers are big, so they get more of both.
pub fn fetch_image_with(url: &str, allow_private: bool, secs: u64, max_bytes: u64) -> Result<(String, Vec<u8>), String> {
    fetch_image_core(url, &ImgOpts { allow_private, secs, max_bytes, redirects: 3, referer: false })
}

/// Biggest picture accepted in "no limits" mode (the normal limit is 25 MB).
pub const MAX_IMAGE_UNLIMITED: u64 = 100 * 1024 * 1024;

/// The "No limits (every image)" setting: also pictures on the user's own network or computer, up to 100 MB, ten
/// redirects, and a Referer of the picture's own site (many image servers refuse a request that has none).
/// Still only real pictures: an error page or a download that is not an image cannot be shown anyway.
pub fn fetch_image_unlimited(url: &str, secs: u64) -> Result<(String, Vec<u8>), String> {
    fetch_image_core(url, &ImgOpts { allow_private: true, secs, max_bytes: MAX_IMAGE_UNLIMITED, redirects: 10, referer: true })
}

/// `fetch_image_unlimited`, and one more try when the failure may be temporary.
pub fn fetch_image_unlimited_retry(url: &str, secs: u64) -> Result<(String, Vec<u8>), String> {
    match fetch_image_unlimited(url, secs) {
        Err(e) if !(e.starts_with("HTTP 4") || e.starts_with("not an image") || e.starts_with("too large")) => fetch_image_unlimited(url, secs),
        other => other,
    }
}

struct ImgOpts {
    allow_private: bool,
    secs: u64,
    max_bytes: u64,
    redirects: usize,
    referer: bool,
}

fn fetch_image_core(url: &str, o: &ImgOpts) -> Result<(String, Vec<u8>), String> {
    use std::io::Read;
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    let agent = ureq::AgentBuilder::new()
        .user_agent(BROWSER_UA)
        .redirects(0)
        .timeout(Duration::from_secs(o.secs))
        .tls_connector(Arc::new(tls))
        .build();
    let mut current = url.to_string();
    for _ in 0..=o.redirects {
        if !o.allow_private && !is_public_url(&current) {
            return Err("address not allowed".into());
        }
        let mut req = agent.get(&current).set("Accept", "image/avif,image/webp,image/png,image/*,*/*;q=0.8");
        if o.referer {
            if let Some(origin) = url::Url::parse(&current).ok().and_then(|u| {
                let host = u.host_str()?;
                Some(match u.port() {
                    Some(p) => format!("{}://{host}:{p}/", u.scheme()),
                    None => format!("{}://{host}/", u.scheme()),
                })
            }) {
                req = req.set("Referer", &origin);
            }
        }
        let resp = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(c, _)) => return Err(format!("HTTP {c}")),
            Err(e) => return Err(e.to_string().chars().take(80).collect()),
        };
        if (300..400).contains(&resp.status()) {
            let loc = resp.header("Location").ok_or("redirect without a target")?.to_string();
            current = url::Url::parse(&current).and_then(|b| b.join(&loc)).map_err(|e| e.to_string())?.to_string();
            continue;
        }
        let ct = resp.content_type().to_ascii_lowercase();
        let mut buf = vec![];
        resp.into_reader().take(o.max_bytes + 1).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        if buf.len() as u64 > o.max_bytes {
            return Err("too large".into());
        }
        let mime = match sniff_image(&buf) {
            Some(m) if !ct.starts_with("image/") => m.to_string(),
            _ if ct.starts_with("image/") => ct,
            _ => return Err(format!("not an image ({ct})")),
        };
        return Ok((mime, buf));
    }
    Err("too many redirects".into())
}

/// `fetch_image`, and one more try when the failure may be temporary (a timeout, a dropped
/// connection, a 5xx). Private addresses, 4xx answers, non-pictures and too large ones are final.
pub fn fetch_image_retry(url: &str) -> Result<(String, Vec<u8>), String> {
    match fetch_image(url, false) {
        Err(e) if !(e.starts_with("HTTP 4") || e.starts_with("address") || e.starts_with("not an image") || e.starts_with("too large")) => fetch_image(url, false),
        other => other,
    }
}

/// Reads Bing's "picture of the day" list into (full address, title) pairs. Only pictures on
/// www.bing.com are accepted.
pub fn parse_wallpaper_list(body: &str) -> Result<Vec<(String, String)>, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let list = v.get("images").and_then(|i| i.as_array()).ok_or("no pictures listed")?;
    let base = url::Url::parse("https://www.bing.com/").map_err(|e| e.to_string())?;
    let out: Vec<(String, String)> = list
        .iter()
        .filter_map(|p| {
            let u = base.join(p.get("url")?.as_str()?).ok()?;
            if u.scheme() != "https" || u.host_str() != Some("www.bing.com") {
                return None;
            }
            let title = p.get("title").and_then(|t| t.as_str()).unwrap_or("").to_string();
            Some((u.to_string(), title))
        })
        .collect();
    if out.is_empty() {
        return Err("no pictures listed".into());
    }
    Ok(out)
}

/// Bing publishes a different "picture of the day" in each market, and each archive page lists 8 pictures
/// (about 15 days over two pages), so mixing markets and pages gives well over a hundred pictures.
const WALLPAPER_MARKETS: [&str; 12] = ["en-US", "en-GB", "de-DE", "fr-FR", "ja-JP", "en-IN", "pt-BR", "it-IT", "es-ES", "en-AU", "en-CA", "zh-CN"];
/// The pictures handed out lately, so "new wallpaper" does not repeat one.
static RECENT_WALLPAPERS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
const RECENT_KEEP: usize = 40;

/// The picture's name, the same in every size and market: "RedSquirrel" for ".../th?id=OHR.RedSquirrel_EN-US123_UHD.jpg&...".
fn wallpaper_key(url: &str) -> String {
    let id = url::Url::parse(url).ok().and_then(|u| u.query_pairs().find(|(k, _)| &**k == "id").map(|(_, v)| v.to_string()));
    match id {
        Some(id) => id.trim_start_matches("OHR.").split('_').next().unwrap_or("").to_string(),
        None => url.to_string(),
    }
}

/// The 1920x1080 version of a 4K (UHD) address, used when the 4K one cannot be downloaded.
fn wallpaper_hd(url: &str) -> String {
    url.replace("_UHD", "_1920x1080").replace("&w=3840&h=2160&rs=1&c=4", "")
}

fn wallpaper_page(agent: &ureq::Agent, mkt: &str, idx: u32) -> Result<Vec<(String, String)>, String> {
    let body = agent
        .get(&format!("https://www.bing.com/HPImageArchive.aspx?format=js&idx={idx}&n=8&mkt={mkt}&uhd=1&uhdwidth=3840&uhdheight=2160"))
        .call()
        .map_err(|e| e.to_string().chars().take(80).collect::<String>())?
        .into_string()
        .map_err(|e| e.to_string())?;
    parse_wallpaper_list(&body)
}

/// A random Bing wallpaper in 4K that was not handed out lately: (mime type, bytes, title). The page may
/// not load remote images itself, so the engine downloads it and hands it over as a data URL.
pub fn bing_wallpaper() -> Result<(String, Vec<u8>, String), String> {
    use rand::Rng;
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    let agent = ureq::AgentBuilder::new()
        .user_agent(BROWSER_UA)
        .timeout(Duration::from_secs(12))
        .tls_connector(Arc::new(tls))
        .build();
    let mut rng = rand::thread_rng();
    let recent: Vec<String> = RECENT_WALLPAPERS.relock().clone();
    let mut pool: Vec<(String, String)> = vec![];
    let mut last_err = String::from("no pictures listed");
    // a random market and page; ask again (up to 3 times) while everything listed has been shown lately
    for _ in 0..3 {
        let mkt = WALLPAPER_MARKETS[rng.gen_range(0..WALLPAPER_MARKETS.len())];
        let idx = if rng.gen_bool(0.5) { 0 } else { 7 };
        match wallpaper_page(&agent, mkt, idx) {
            Ok(l) => pool.extend(l),
            Err(e) => last_err = e,
        }
        if pool.iter().any(|(u, _)| !recent.contains(&wallpaper_key(u))) {
            break;
        }
    }
    if pool.is_empty() {
        return Err(last_err);
    }
    let mut fresh: Vec<&(String, String)> = pool.iter().filter(|(u, _)| !recent.contains(&wallpaper_key(u))).collect();
    if fresh.is_empty() {
        RECENT_WALLPAPERS.relock().clear();
        fresh = pool.iter().collect();
    }
    let (url, title) = fresh[rng.gen_range(0..fresh.len())].clone();
    {
        let mut r = RECENT_WALLPAPERS.relock();
        r.push(wallpaper_key(&url));
        let n = r.len();
        if n > RECENT_KEEP {
            r.drain(0..n - RECENT_KEEP);
        }
    }
    let (mime, bytes) = fetch_image(&url, false).or_else(|_| fetch_image(&wallpaper_hd(&url), false))?;
    Ok((mime, bytes, title))
}

/// The wallpaper topics: (id, search words (one is picked at random), anime picture category?).
/// The ids are the ones the page's Settings menu sends. Pictures come from wallhaven.cc (safe-for-work only).
pub const WALLPAPER_TOPICS: &[(&str, &[&str], bool)] = &[
    ("nature", &["nature landscape", "forest", "mountains", "waterfall", "lake"], false),
    ("games", &["video game", "gaming", "game"], false),
    ("science", &["science", "laboratory", "microscope", "technology"], false),
    ("astronomy", &["galaxy", "nebula", "milky way", "planet", "astronomy"], false),
    ("vehicles", &["car", "motorcycle", "aircraft", "train", "ship"], false),
    ("anime", &["anime", "anime landscape", "anime city"], true),
    ("ruins", &["ruins", "ancient ruins", "abandoned", "temple ruins"], false),
    ("monuments", &["monument", "landmark", "castle", "cathedral", "pyramid"], false),
    ("animals", &["animal", "wildlife", "bird"], false),
    ("city", &["city night", "skyline", "cityscape"], false),
    ("abstract", &["abstract", "geometry", "digital art"], false),
];

/// Sizes asked for, best first: 4K, then 1440p, then 1080p when nothing bigger fits.
const WALLPAPER_TIERS: [&str; 3] = ["3840x2160", "2560x1440", "1920x1080"];
/// The picture is sent to the page as a data URL inside a 16 MB answer (base64 is a third bigger), so keep files under this.
const WALLPAPER_MAX_BYTES: u64 = 9 * 1024 * 1024;
static RECENT_TOPIC_WALLPAPERS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
const RECENT_TOPIC_KEEP: usize = 60;

/// Wallhaven's search answer -> (full-size address, "id (resolution)") pairs. Only https://w.wallhaven.cc pictures
/// that are small enough are kept.
pub fn parse_wallhaven_list(body: &str, max_bytes: u64) -> Result<Vec<(String, String)>, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let list = v.get("data").and_then(|d| d.as_array()).ok_or("no pictures listed")?;
    let out: Vec<(String, String)> = list
        .iter()
        .filter_map(|p| {
            let path = p.get("path")?.as_str()?;
            let u = url::Url::parse(path).ok()?;
            if u.scheme() != "https" || u.host_str() != Some("w.wallhaven.cc") {
                return None;
            }
            // a missing size is accepted here; the download itself is limited as well
            if p.get("file_size").and_then(|s| s.as_u64()).unwrap_or(0) > max_bytes {
                return None;
            }
            let id = p.get("id").and_then(|i| i.as_str()).unwrap_or("");
            let res = p.get("resolution").and_then(|r| r.as_str()).unwrap_or("");
            Some((u.to_string(), format!("{id} ({res})")))
        })
        .collect();
    if out.is_empty() {
        return Err("no pictures listed".into());
    }
    Ok(out)
}

/// A random wallpaper of one topic, in the highest quality available (4K when there is one), that was not handed
/// out lately: (mime type, bytes, title). Falls back to 1440p and 1080p only when no 4K picture is found.
pub fn topic_wallpaper(topic: &str) -> Result<(String, Vec<u8>, String), String> {
    use rand::distributions::Alphanumeric;
    use rand::seq::SliceRandom;
    use rand::Rng;
    let &(_, words, anime) = WALLPAPER_TOPICS.iter().find(|(id, _, _)| *id == topic).ok_or("unknown wallpaper type")?;
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    let agent = ureq::AgentBuilder::new()
        .user_agent(BROWSER_UA)
        .timeout(Duration::from_secs(12))
        .tls_connector(Arc::new(tls))
        .build();
    let mut rng = rand::thread_rng();
    let recent: Vec<String> = RECENT_TOPIC_WALLPAPERS.relock().clone();
    let mut order: Vec<&str> = words.to_vec();
    order.shuffle(&mut rng);
    let mut last_err = String::from("no pictures listed");
    let mut pool: Vec<(String, String)> = vec![];
    // best size first; at most two different search words per size so a miss stays quick
    'tiers: for tier in WALLPAPER_TIERS {
        for word in order.iter().take(2) {
            let seed: String = (&mut rng).sample_iter(&Alphanumeric).take(6).map(char::from).collect();
            let api = url::Url::parse_with_params(
                "https://wallhaven.cc/api/v1/search",
                &[
                    ("q", *word),
                    ("categories", if anime { "010" } else { "100" }),
                    ("purity", "100"),
                    ("sorting", "random"),
                    ("seed", seed.as_str()),
                    ("atleast", tier),
                    ("ratios", "16x9,16x10"),
                ],
            )
            .map_err(|e| e.to_string())?;
            let body = match agent.get(api.as_str()).call() {
                Ok(r) => r.into_string().map_err(|e| e.to_string()),
                Err(ureq::Error::Status(c, _)) => Err(format!("HTTP {c}")),
                Err(e) => Err(e.to_string().chars().take(80).collect::<String>()),
            };
            match body.and_then(|b| parse_wallhaven_list(&b, WALLPAPER_MAX_BYTES)) {
                Ok(l) => {
                    let fresh: Vec<(String, String)> = l.into_iter().filter(|(u, _)| !recent.contains(u)).collect();
                    if !fresh.is_empty() {
                        pool = fresh;
                        break 'tiers;
                    }
                }
                Err(e) => last_err = e,
            }
        }
    }
    if pool.is_empty() {
        return Err(last_err);
    }
    pool.shuffle(&mut rng);
    // a download can fail (a picture that was removed, a slow moment): try up to three of them
    for (url, title) in pool.into_iter().take(3) {
        match fetch_image_with(&url, false, 45, WALLPAPER_MAX_BYTES) {
            Ok((mime, bytes)) => {
                let mut r = RECENT_TOPIC_WALLPAPERS.relock();
                r.push(url);
                let n = r.len();
                if n > RECENT_TOPIC_KEEP {
                    r.drain(0..n - RECENT_TOPIC_KEEP);
                }
                return Ok((mime, bytes, title));
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub fn to_data_url(mime: &str, bytes: &[u8]) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

/// A JSON request (POST, PATCH, DELETE ...) with a bearer token. The answer is parsed as JSON
/// (`null` for an empty answer, e.g. after a delete). On failure: (HTTP status or 0, short reason).
pub fn send_json(method: &str, url: &str, bearer: &str, headers: &[(&str, &str)], body: Option<&serde_json::Value>) -> Result<serde_json::Value, (u16, String)> {
    let agent = agent().map_err(|e| (0, e))?;
    let mut req = agent.request(method, url).set("Authorization", &format!("Bearer {bearer}")).set("Accept", "application/json");
    for (k, v) in headers {
        req = req.set(k, v);
    }
    let sent = match body {
        Some(b) => req.set("Content-Type", "application/json").send_string(&b.to_string()),
        None => req.call(),
    };
    match sent {
        Ok(r) => {
            let text = r.into_string().map_err(|e| (0, e.to_string()))?;
            if text.trim().is_empty() {
                return Ok(serde_json::Value::Null);
            }
            serde_json::from_str(&text).map_err(|_| (0, "unexpected answer".to_string()))
        }
        Err(ureq::Error::Status(c, r)) => Err((c, r.into_string().unwrap_or_default().chars().take(400).collect())),
        Err(e) => Err((0, e.to_string().chars().take(120).collect())),
    }
}

/// POST JSON with a bearer token, answer parsed as JSON.
pub fn post_json(url: &str, bearer: &str, headers: &[(&str, &str)], body: &serde_json::Value) -> Result<serde_json::Value, (u16, String)> {
    send_json("POST", url, bearer, headers, Some(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_list_keeps_only_bing_pictures() {
        let body = r#"{"images":[{"url":"/th?id=OHR.A_1920x1080.jpg&rf=x","title":"A"},{"url":"https://evil.example/x.jpg","title":"B"},{"title":"no url"}]}"#;
        let l = parse_wallpaper_list(body).unwrap();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].0, "https://www.bing.com/th?id=OHR.A_1920x1080.jpg&rf=x");
        assert_eq!(l[0].1, "A");
        assert!(parse_wallpaper_list(r#"{"images":[]}"#).is_err());
        assert!(parse_wallpaper_list("not json").is_err());
    }

    #[test]
    fn wallhaven_list_keeps_small_wallhaven_pictures() {
        let body = r#"{"data":[
            {"id":"a1","path":"https://w.wallhaven.cc/full/a1/wallhaven-a1.jpg","resolution":"3840x2160","file_size":3000000},
            {"id":"b2","path":"https://w.wallhaven.cc/full/b2/wallhaven-b2.png","resolution":"3840x2160","file_size":30000000},
            {"id":"c3","path":"https://evil.example/c3.jpg","resolution":"3840x2160","file_size":1},
            {"id":"d4","path":"http://w.wallhaven.cc/full/d4/wallhaven-d4.jpg","resolution":"3840x2160","file_size":1},
            {"id":"e5","title":"no path"}]}"#;
        let l = parse_wallhaven_list(body, 9 * 1024 * 1024).unwrap();
        assert_eq!(l, vec![("https://w.wallhaven.cc/full/a1/wallhaven-a1.jpg".to_string(), "a1 (3840x2160)".to_string())]);
        assert!(parse_wallhaven_list(r#"{"data":[]}"#, 1).is_err());
        assert!(parse_wallhaven_list("not json", 1).is_err());
        assert!(WALLPAPER_TOPICS.iter().all(|(_, w, _)| !w.is_empty()));
    }

    #[test]
    fn wallpaper_names_and_fallback() {
        let u = "https://www.bing.com/th?id=OHR.RedSquirrel_EN-US123_UHD.jpg&rf=LaDigue_UHD.jpg&pid=hp&w=3840&h=2160&rs=1&c=4";
        assert_eq!(wallpaper_key(u), "RedSquirrel");
        assert_eq!(wallpaper_key("https://www.bing.com/th?id=OHR.RedSquirrel_ROW9_1920x1080.jpg"), "RedSquirrel");
        assert_eq!(wallpaper_hd(u), "https://www.bing.com/th?id=OHR.RedSquirrel_EN-US123_1920x1080.jpg&rf=LaDigue_1920x1080.jpg&pid=hp");
    }

    #[test]
    fn parses_success_and_errors() {
        let t = parse_token_response(r#"{"access_token":"a","refresh_token":"r","expires_in":10,"id_token":"i"}"#).unwrap();
        assert_eq!((t.access_token.as_str(), t.refresh_token.as_deref(), t.expires_in), ("a", Some("r"), 10));
        let e = parse_token_response(r#"{"error":"invalid_grant","error_description":"Bad code"}"#).unwrap_err();
        assert!(e.contains("invalid_grant"));
        assert!(parse_token_response("<html>").is_err());
        assert!(parse_token_response("{}").is_err());
    }

    #[test]
    fn private_addresses_are_refused() {
        for u in ["http://127.0.0.1/x.png", "http://localhost/x", "http://192.168.1.5/a", "http://10.0.0.1/", "http://169.254.169.254/latest", "http://[::1]/", "ftp://x", "not a url"] {
            assert!(!is_public_url(u), "{u}");
        }
        assert_eq!(fetch_image("http://127.0.0.1:9/x.png", false).unwrap_err(), "address not allowed");
    }

    #[test]
    fn fetches_images_like_a_browser_and_explains_failures() {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            // request 1: a normal PNG; 2: a PNG sent with a wrong type; 3: a web page; 4: forbidden; 5: redirect to a PNG
            for i in 0..6 {
                let (mut s, _) = l.accept().unwrap();
                let mut b = [0u8; 4096];
                let n = s.read(&mut b).unwrap_or(0);
                let req = String::from_utf8_lossy(&b[..n]).to_string();
                if i == 0 {
                    tx.send(req.clone()).unwrap();
                }
                let png: &[u8] = b"\x89PNG-bytes";
                let (status, ctype, body, extra): (&str, &str, &[u8], String) = match i {
                    0 => ("200 OK", "image/png", png, String::new()),
                    1 => ("200 OK", "application/octet-stream", png, String::new()),
                    2 => ("200 OK", "text/html", b"<html>hi</html>", String::new()),
                    3 => ("403 Forbidden", "text/plain", b"no", String::new()),
                    4 => ("302 Found", "text/plain", b"", format!("Location: http://127.0.0.1:{port}/real.png\r\n")),
                    _ => ("200 OK", "image/png", png, String::new()),
                };
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(body);
            }
        });
        let u = |p: &str| format!("http://127.0.0.1:{port}/{p}");
        let (m, b) = fetch_image(&u("a.png"), true).unwrap();
        assert_eq!((m.as_str(), b.as_slice()), ("image/png", b"\x89PNG-bytes".as_slice()));
        let req = rx.recv().unwrap().to_ascii_lowercase();
        assert!(req.contains("user-agent: mozilla/5.0") && req.contains("accept: image/"), "{req}");
        assert_eq!(fetch_image(&u("b"), true).unwrap().0, "image/png", "type taken from the bytes");
        assert!(fetch_image(&u("c"), true).unwrap_err().starts_with("not an image"));
        assert_eq!(fetch_image(&u("d"), true).unwrap_err(), "HTTP 403");
        assert_eq!(fetch_image(&u("e"), true).unwrap().0, "image/png", "redirect followed");
        assert!(to_data_url("image/png", b"abc").starts_with("data:image/png;base64,YWJj"));
    }

    /// A tiny local web server that answers every request with a PNG and remembers the Referer it saw.
    fn png_server() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let r = req.headers().iter().find(|h| h.field.equiv("Referer")).map(|h| h.value.to_string()).unwrap_or_default();
                seen2.relock().push(r);
                let png: Vec<u8> = vec![0x89, b'P', b'N', b'G', 1, 2, 3, 4];
                let _ = req.respond(tiny_http::Response::from_data(png).with_header(tiny_http::Header::from_bytes("Content-Type", "image/png").unwrap()));
            }
        });
        (port, seen)
    }

    #[test]
    fn normal_mode_refuses_the_local_network_but_no_limits_mode_loads_it() {
        let (port, seen) = png_server();
        let url = format!("http://127.0.0.1:{port}/a.png");
        assert_eq!(fetch_image(&url, false).unwrap_err(), "address not allowed");
        assert!(seen.relock().is_empty(), "nothing may be requested in normal mode");
        let (mime, bytes) = fetch_image_unlimited(&url, 10).unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(bytes.len(), 8);
        assert_eq!(seen.relock().as_slice(), [format!("http://127.0.0.1:{port}/")], "the picture's own site is sent as Referer");
    }

    #[test]
    fn no_limits_mode_still_rejects_things_that_are_not_pictures() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let _ = req.respond(tiny_http::Response::from_string("<html>not found</html>").with_header(tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap()));
            }
        });
        let e = fetch_image_unlimited(&format!("http://127.0.0.1:{port}/x"), 10).unwrap_err();
        assert!(e.starts_with("not an image"), "{e}");
    }
}
