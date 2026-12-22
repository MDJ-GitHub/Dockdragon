//! A small POP3 client: just what the mail engine needs (USER/PASS, UIDL, TOP, RETR, DELE, QUIT, and STLS for
//! the "STARTTLS" setting). The password is never sent unencrypted: the connection is TLS from the first byte
//! (usually port 995) or switched to TLS with STLS before the login (usually port 110).
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};

use native_tls::TlsConnector;

/// Anything a POP3 session can run over (a TLS stream, or a plain socket in tests).
pub trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}

/// A mail (and so one answer) is never bigger than this.
const MAX_ANSWER: usize = 256 * 1024 * 1024;

fn io_err(e: std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => "the mail server did not answer in time".into(),
        _ => e.to_string(),
    }
}

pub struct Pop3<T: Read + Write> {
    io: BufReader<T>,
}

impl<T: Read + Write> Pop3<T> {
    /// Wraps a connection and reads the server's greeting.
    pub fn new(io: T) -> Result<Self, String> {
        let mut p = Pop3 { io: BufReader::new(io) };
        p.status()?;
        Ok(p)
    }

    /// One line of the answer, without its line end.
    fn line(&mut self) -> Result<String, String> {
        let mut buf = Vec::new();
        let n = (&mut self.io).take(64 * 1024).read_until(b'\n', &mut buf).map_err(io_err)?;
        if n == 0 {
            return Err("the mail server closed the connection".into());
        }
        while matches!(buf.last(), Some(b'\n' | b'\r')) {
            buf.pop();
        }
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }

    /// Reads a status line: "+OK ..." gives the rest of the line, "-ERR ..." gives an error.
    fn status(&mut self) -> Result<String, String> {
        let l = self.line()?;
        if let Some(rest) = l.strip_prefix("+OK") {
            Ok(rest.trim().to_string())
        } else if let Some(rest) = l.strip_prefix("-ERR") {
            let r = rest.trim();
            Err(if r.is_empty() { "the server answered with an error".into() } else { r.to_string() })
        } else {
            Err(format!("the server sent something unexpected: {}", l.chars().take(80).collect::<String>()))
        }
    }

    fn command(&mut self, c: &str) -> Result<String, String> {
        if c.contains(['\r', '\n']) {
            return Err("a command cannot contain a line break".into());
        }
        let io = self.io.get_mut();
        io.write_all(c.as_bytes()).and_then(|_| io.write_all(b"\r\n")).and_then(|_| io.flush()).map_err(io_err)?;
        self.status()
    }

    /// The lines after a status line, up to the lone ".", with dot-stuffing removed. Bytes are kept as they are.
    fn multiline(&mut self) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut line = Vec::new();
        loop {
            line.clear();
            let room = (MAX_ANSWER + 1).saturating_sub(out.len()) as u64;
            let n = (&mut self.io).take(room).read_until(b'\n', &mut line).map_err(io_err)?;
            if n == 0 {
                return Err("the mail server closed the connection in the middle of an answer".into());
            }
            if line == b".\r\n" || line == b".\n" {
                return Ok(out);
            }
            out.extend_from_slice(if line.starts_with(b"..") { &line[1..] } else { &line[..] });
            if out.len() > MAX_ANSWER {
                return Err("the message is too big".into());
            }
        }
    }

    pub fn login(&mut self, user: &str, password: &str) -> Result<(), String> {
        self.command(&format!("USER {user}")).map_err(|e| format!("the mail server refused the user name: {e}"))?;
        self.command(&format!("PASS {password}")).map_err(|e| format!("the mail server refused the user name or password: {e}"))?;
        Ok(())
    }

    /// Every message on the server as (message number, unique id). Numbers only mean something in this session.
    pub fn uidl(&mut self) -> Result<Vec<(u32, String)>, String> {
        self.command("UIDL").map_err(|e| format!("this server cannot list its messages (UIDL): {e}"))?;
        let body = self.multiline()?;
        Ok(String::from_utf8_lossy(&body)
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                let n = it.next()?.parse::<u32>().ok()?;
                Some((n, it.next()?.to_string()))
            })
            .collect())
    }

    /// The header of a message (and `lines` lines of its body).
    pub fn top(&mut self, n: u32, lines: u32) -> Result<Vec<u8>, String> {
        self.command(&format!("TOP {n} {lines}"))?;
        self.multiline()
    }

    /// The whole message.
    pub fn retr(&mut self, n: u32) -> Result<Vec<u8>, String> {
        self.command(&format!("RETR {n}"))?;
        self.multiline()
    }

    /// Marks a message for deletion; the server removes it when the session ends with QUIT.
    pub fn dele(&mut self, n: u32) -> Result<(), String> {
        self.command(&format!("DELE {n}")).map(|_| ())
    }

    /// Ends the session (this is when deleted messages really go).
    pub fn quit(mut self) -> Result<(), String> {
        self.command("QUIT").map(|_| ())
    }
}

fn open_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    let addrs = (host, port).to_socket_addrs().map_err(|e| format!("could not find {host}: {e}"))?;
    let mut last = format!("could not find {host}");
    for a in addrs {
        match TcpStream::connect_timeout(&a, Duration::from_secs(20)) {
            Ok(s) => {
                let _ = s.set_read_timeout(Some(Duration::from_secs(45)));
                let _ = s.set_write_timeout(Some(Duration::from_secs(45)));
                return Ok(s);
            }
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("could not connect to {host}:{port}: {last}"))
}

/// Connects and signs in. `starttls`: start plain on the port (usually 110) and switch to encryption with STLS;
/// otherwise encrypted from the first byte (usually 995).
pub fn connect(host: &str, port: u16, starttls: bool, user: &str, password: &str) -> Result<Pop3<Box<dyn Stream>>, String> {
    let tls = TlsConnector::builder().build().map_err(|e| e.to_string())?;
    let tcp = open_tcp(host, port)?;
    let secure = |tcp: TcpStream| tls.connect(host, tcp).map_err(|e| format!("could not set up an encrypted connection to {host}:{port}: {e}"));
    let mut p: Pop3<Box<dyn Stream>> = if starttls {
        let mut plain = Pop3::new(tcp).map_err(|e| format!("{host}:{port}: {e}"))?;
        plain.command("STLS").map_err(|e| format!("the server does not offer STARTTLS (STLS): {e}"))?;
        if !plain.io.buffer().is_empty() {
            return Err("the server sent data before the connection was encrypted".into());
        }
        let tcp = plain.io.into_inner();
        // no greeting follows STLS
        Pop3 { io: BufReader::new(Box::new(secure(tcp)?)) }
    } else {
        let s = secure(tcp)?;
        Pop3::new(Box::new(s) as Box<dyn Stream>).map_err(|e| format!("{host}:{port}: {e}"))?
    };
    p.login(user, password)?;
    Ok(p)
}
