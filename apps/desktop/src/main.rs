use mira_protocol::{lan, turn, Exchange};
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{mpsc::sync_channel, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PAGE: &str = include_str!("../../../web/index.html");
const JS: &str = include_str!("../../../web/cast.js");
const QUALITY: &str = include_str!("../../../web/quality.js");

/// Short-lived TURN credentials when a shared secret is configured, else static JSON.
fn ice() -> String {
    let var = |name| std::env::var(name).ok().filter(|v: &String| !v.is_empty());
    if let (Some(secret), Some(urls)) = (var("MIRA_TURN_SECRET"), var("MIRA_TURN_URLS")) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let expires = now + 12 * 3600;
        return turn::ice_json(&secret, &urls, expires).unwrap_or_else(|| "[]".into());
    }
    var("MIRA_ICE").unwrap_or_else(|| "[]".into())
}

fn serve(mut socket: TcpStream, local: bool, state: &Mutex<Exchange>) -> io::Result<()> {
    let start = Instant::now();
    let timeout = Some(Duration::from_secs(3));
    socket.set_read_timeout(timeout)?;
    socket.set_write_timeout(timeout)?;
    let mut buf = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        if start.elapsed() > Duration::from_secs(4) {
            return Ok(());
        }
        let n = socket.read(&mut chunk)?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        let Some(i) = buf.windows(4).position(|b| b == b"\r\n\r\n") else {
            if buf.len() > 8192 {
                return Ok(());
            }
            continue;
        };
        if i > 8192 {
            return Ok(());
        }
        let Ok(head) = std::str::from_utf8(&buf[..i]) else {
            return Ok(());
        };
        let mut lines = head.split("\r\n");
        let fields: Vec<_> = lines.next().unwrap_or("").split_whitespace().collect();
        let [method, path, "HTTP/1.1"] = fields.as_slice() else {
            return Ok(());
        };
        let addr = socket.local_addr()?.to_string();
        let mut host = false;
        let mut api = false;
        let mut size = None;
        for line in lines {
            let Some((k, v)) = line.split_once(':') else {
                return Ok(());
            };
            let v = v.trim();
            match k.to_ascii_lowercase().as_str() {
                "host" => host = v == addr,
                "origin" if local && v != format!("http://{addr}") => return Ok(()),
                "x-mira" => api = v == "1",
                "transfer-encoding" => return Ok(()),
                "content-length" => {
                    if size.is_some() {
                        return Ok(());
                    }
                    size = Some(v.parse::<usize>().unwrap_or(usize::MAX));
                }
                _ => (),
            }
        }
        let len = size.unwrap_or(0);
        if !host || len > 65536 {
            return Ok(());
        }
        if buf.len() < i + 4 + len {
            continue;
        }
        let Ok(body) = std::str::from_utf8(&buf[i + 4..i + 4 + len]) else {
            return Ok(());
        };
        let gateway = local && std::env::args().nth(1).as_deref() == Some("--gateway");
        let (status, mime, out) = match (local, *method, *path) {
            (true, "GET", "/send" | "/watch") if gateway => {
                ("200 OK", "text/html", PAGE.to_owned())
            }
            (true, "GET", "/ice") if gateway && api => ("200 OK", "application/json", ice()),
            (true, "GET", "/") if !gateway => ("200 OK", "text/html", PAGE.to_owned()),
            (true, "GET", "/cast.js") => ("200 OK", "text/javascript", JS.to_owned()),
            (true, "GET", "/quality.js") => ("200 OK", "text/javascript", QUALITY.to_owned()),
            (true, "GET", "/health") if api => ("200 OK", "text/plain", String::new()),
            _ if api => {
                match state.lock().unwrap().request(
                    local && !(gateway && path.starts_with("/viewer/")),
                    method,
                    if gateway {
                        path.strip_prefix("/viewer").unwrap_or(path)
                    } else {
                        path
                    },
                    body,
                    Instant::now(),
                ) {
                    Some(out) => ("200 OK", "text/plain", out),
                    None => ("404 Not Found", "text/plain", String::new()),
                }
            }
            _ => ("404 Not Found", "text/plain", String::new()),
        };
        return write!(socket,"HTTP/1.1 {status}\r\nContent-Type: {mime}; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'\r\n\r\n{out}",out.len());
    }
}

fn listen(listener: TcpListener, local: bool, state: Arc<Mutex<Exchange>>) -> io::Result<()> {
    let (send, recv) = sync_channel(16);
    let recv = Arc::new(Mutex::new(recv));
    for _ in 0..4 {
        let (recv, state) = (recv.clone(), state.clone());
        thread::spawn(move || loop {
            let next = recv.lock().unwrap().recv();
            let Ok(socket) = next else { break };
            let _ = serve(socket, local, &state);
        });
    }
    for conn in listener.incoming() {
        let socket = conn?;
        if local || matches!(socket.peer_addr()?.ip(), std::net::IpAddr::V4(ip) if lan(ip)) {
            let _ = send.try_send(socket);
        }
    }
    Ok(())
}

fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--gateway") {
        let listener = TcpListener::bind(("127.0.0.1", 8788))?;
        println!("Open http://127.0.0.1:8788/send behind an authenticated HTTPS proxy");
        return listen(listener, true, Arc::new(Mutex::new(Exchange::default())));
    }
    let ip = std::env::args()
        .nth(1)
        .and_then(|v| v.parse::<Ipv4Addr>().ok())
        .filter(|ip| lan(*ip))
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "Usage: mira-desktop <private Wi-Fi IPv4 address>",
            )
        })?;
    let lan_socket = TcpListener::bind((ip, 8787))?;
    let ui = TcpListener::bind(("127.0.0.1", 0))?;
    println!(
        "Open http://{}/ in Chrome or Chromium. Android host: {ip}",
        ui.local_addr()?
    );
    let state = Arc::new(Mutex::new(Exchange::default()));
    let shared = state.clone();
    thread::spawn(move || {
        if let Err(e) = listen(ui, true, shared) {
            eprintln!("Control server stopped: {e}")
        }
    });
    listen(lan_socket, false, state)
}
