//! mailcore: local mail engine. Started by the browser with
//!   mailcore --port=<n> --secret=<s> --data=<folder> [--parent=<browser process id>]
//! With --parent the engine exits by itself when that process is gone.
//! (the form "--port <n>" also works). Listens on 127.0.0.1 only and answers
//! POST /rpc {"method":..,"params":..} when the X-Mail-Secret header matches.
//! Start-up problems are written to <data folder>/engine.log.
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    path::Path,
    sync::Arc,
};

use mailcore::rpc::Engine;
use serde_json::{json, Value};
use tiny_http::{Header, Method, Response, Server};

/// Finds "--name=value" or "--name value".
fn arg_from(args: &[String], name: &str) -> Option<String> {
    let eq = format!("{name}=");
    for (i, a) in args.iter().enumerate() {
        if let Some(v) = a.strip_prefix(&eq) {
            return Some(v.to_string());
        }
        if a == name {
            return args.get(i + 1).cloned();
        }
    }
    None
}

fn log(dir: &Path, msg: &str) {
    let _ = std::fs::create_dir_all(dir);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(dir.join("engine.log")) {
        let _ = writeln!(f, "{msg}");
    }
}

/// Is the process with this id still running?
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, WAIT_TIMEOUT},
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };
    unsafe {
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if h.is_null() {
            return false;
        }
        let alive = WaitForSingleObject(h, 0) == WAIT_TIMEOUT;
        CloseHandle(h);
        alive
    }
}

#[cfg(not(windows))]
fn process_alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

// Compares without bailing out at the first difference.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// Largest request the engine reads. Attachments may total 25 MB (decoded); as base64 inside the JSON that is about
/// 34 MB, so the old 1 MB limit cut every mail with a bigger attachment off in the middle ("bad json").
const MAX_BODY: u64 = 40 * 1024 * 1024;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let data = arg_from(&args, "--data");
    let log_dir = data.clone().map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let port = arg_from(&args, "--port").and_then(|p| p.parse::<u16>().ok());
    let secret = arg_from(&args, "--secret");
    let (Some(port), Some(secret), Some(data)) = (port, secret, data) else {
        // Never log the secret itself.
        let shown: Vec<String> = args.iter().map(|a| if a.starts_with("--secret") { "--secret=***".into() } else { a.clone() }).collect();
        log(&log_dir, &format!("usage: mailcore --port=<n> --secret=<s> --data=<folder>; got: {shown:?}"));
        eprintln!("usage: mailcore --port=<n> --secret=<s> --data=<folder>");
        std::process::exit(2);
    };
    if secret.len() < 16 {
        log(&log_dir, "secret too short");
        std::process::exit(2);
    }
    // Panics go to engine.log (a windowless engine has no console), and never take the whole engine down.
    {
        let dir = log_dir.clone();
        std::panic::set_hook(Box::new(move |info| log(&dir, &format!("panic: {info}"))));
    }
    let engine = Arc::new(Engine::new(data.into()));
    let server = match Server::http(("127.0.0.1", port)) {
        Ok(s) => Arc::new(s),
        Err(e) => {
            log(&log_dir, &format!("cannot listen on port {port}: {e}"));
            std::process::exit(3);
        }
    };
    log(&log_dir, &format!("engine {} listening on 127.0.0.1:{port}", env!("CARGO_PKG_VERSION")));
    engine.start_background();
    if let Some(pid) = arg_from(&args, "--parent").and_then(|p| p.parse::<u32>().ok()) {
        let dir = log_dir.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            if !process_alive(pid) {
                log(&dir, "the browser has closed; the engine exits");
                std::process::exit(0);
            }
        });
    }
    let json_header = Header::from_bytes("Content-Type", "application/json").unwrap();
    for mut req in server.incoming_requests() {
        let authorized = req.url() == "/rpc"
            && *req.method() == Method::Post
            && req.headers().iter().any(|h| h.field.equiv("X-Mail-Secret") && same(h.value.as_str(), &secret));
        if !authorized {
            let _ = req.respond(Response::empty(403));
            continue;
        }
        let jh = json_header.clone();
        let engine = engine.clone();
        let dir = log_dir.clone();
        std::thread::spawn(move || {
            let mut raw = Vec::new();
            let _ = req.as_reader().take(MAX_BODY + 1).read_to_end(&mut raw);
            let reply = if raw.len() as u64 > MAX_BODY {
                json!({ "ok": false, "error": "The request is too large." })
            } else {
                match serde_json::from_slice::<Value>(&raw) {
                    // A bug in one command answers with an error, instead of leaving the page waiting for a reply.
                    Ok(v) => {
                        let method = v["method"].as_str().unwrap_or("").to_string();
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| engine.handle(&method, &v["params"]))).unwrap_or_else(|_| {
                            log(&dir, &format!("command '{method}' failed with an internal error"));
                            json!({ "ok": false, "error": "Internal error in the mail engine." })
                        })
                    }
                    Err(_) => json!({ "ok": false, "error": "bad json" }),
                }
            };
            let _ = req.respond(Response::from_string(reply.to_string()).with_header(jh));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_request_limit_fits_the_largest_attachment_set() {
        let base64_len = 25u64 * 1024 * 1024 * 4 / 3 + 4;
        assert!(MAX_BODY > base64_len + (1 << 20), "25 MB of attachments plus the mail text must fit");
    }

    #[test]
    fn parses_both_argument_styles() {
        // Chromium's CommandLine writes --name=value.
        let a = v(&["mailcore.exe", "--port=51234", "--secret=abc", "--data=C:\\Users\\My Name\\EmailClient"]);
        assert_eq!(arg_from(&a, "--port").as_deref(), Some("51234"));
        assert_eq!(arg_from(&a, "--data").as_deref(), Some("C:\\Users\\My Name\\EmailClient"));
        // The form used by hand in a terminal.
        let b = v(&["mailcore.exe", "--port", "53211", "--secret", "xyz"]);
        assert_eq!(arg_from(&b, "--port").as_deref(), Some("53211"));
        assert_eq!(arg_from(&b, "--secret").as_deref(), Some("xyz"));
        assert_eq!(arg_from(&b, "--data"), None);
    }
}
