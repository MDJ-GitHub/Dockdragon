//! The engine must leave when the browser (its parent) is gone.
#![cfg(unix)]
use std::{
    net::TcpListener,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[test]
fn engine_exits_when_the_parent_process_exits() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let data = std::env::temp_dir().join(format!("mailcore-parent-{port}"));
    let mut parent = Command::new("sleep").arg("3").stdout(Stdio::null()).spawn().unwrap();
    let mut engine = Command::new(env!("CARGO_BIN_EXE_mailcore"))
        .arg(format!("--port={port}"))
        .arg("--secret=0123456789abcdef0123456789abcdef")
        .arg(format!("--data={}", data.display()))
        .arg(format!("--parent={}", parent.id()))
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(1200));
    assert!(engine.try_wait().unwrap().is_none(), "must keep running while the parent lives");
    parent.wait().unwrap();
    let start = Instant::now();
    loop {
        if let Some(status) = engine.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "engine did not exit after its parent");
        std::thread::sleep(Duration::from_millis(200));
    }
    let log = std::fs::read_to_string(data.join("engine.log")).unwrap_or_default();
    assert!(log.contains("browser has closed"), "{log}");
}
