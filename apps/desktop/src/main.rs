use mira_protocol::{discovery, lan, turn, Exchange};
use std::{
    io::{self, Read, Write},
    net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket},
    sync::{mpsc::sync_channel, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PAGE: &str = include_str!("../../../web/index.html");
const SCRIPTS: [(&str, &str); 5] = [
    ("/cast.js", include_str!("../../../web/cast.js")),
    ("/quality.js", include_str!("../../../web/quality.js")),
    ("/content.js", include_str!("../../../web/content.js")),
    ("/model.js", include_str!("../../../web/model.js")),
    ("/predictor.js", include_str!("../../../web/predictor.js")),
];
const USAGE: &str =
    "Usage: mira-desktop [private Wi-Fi IPv4 address] [--no-pin]\n       mira-desktop --gateway\n       mira-desktop --view <phone's private Wi-Fi IPv4 address>";

#[derive(Clone, Copy)]
struct Options {
    gateway: bool,
    /// Test mode: viewers need no pairing code.
    open: bool,
    /// Watch a sender on this private address, such as a phone, instead of sharing.
    view: Option<Ipv4Addr>,
}

/// Save a performance report under `reports/`. Only plain CSV file names are accepted.
fn save_report(name: &str, body: &str) -> Option<String> {
    let plain = name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    if !plain || name.starts_with('.') || name.len() > 120 || !name.ends_with(".csv") {
        return None;
    }
    std::fs::create_dir_all("reports").ok()?;
    let path = format!("reports/{name}");
    std::fs::write(&path, body).ok()?;
    Some(path)
}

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

/// Forward a viewer request to the chosen sender, which serves the same two calls as
/// this host's LAN port. The target comes from the command line, never from the page.
fn forward(host: Ipv4Addr, method: &str, path: &str, body: &str) -> Option<String> {
    let timeout = Duration::from_secs(3);
    let mut socket = TcpStream::connect_timeout(&(host, 8787).into(), timeout).ok()?;
    socket.set_read_timeout(Some(timeout)).ok()?;
    socket.set_write_timeout(Some(timeout)).ok()?;
    write!(
        socket,
        "{method} {path} HTTP/1.1\r\nHost: {host}:8787\r\nX-Mira: 1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .ok()?;
    let mut reply = String::new();
    socket.take(128 * 1024).read_to_string(&mut reply).ok()?;
    let (head, out) = reply.split_once("\r\n\r\n")?;
    head.starts_with("HTTP/1.1 200").then(|| out.to_owned())
}

fn serve(
    mut socket: TcpStream,
    local: bool,
    options: Options,
    state: &Mutex<Exchange>,
) -> io::Result<()> {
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
        let report = local && !options.gateway && path.starts_with("/report/");
        if !host || len > if report { 2 * 1024 * 1024 } else { 65536 } {
            return Ok(());
        }
        if buf.len() < i + 4 + len {
            continue;
        }
        let Ok(body) = std::str::from_utf8(&buf[i + 4..i + 4 + len]) else {
            return Ok(());
        };
        let gateway = local && options.gateway;
        let viewing = local.then_some(options.view).flatten();
        let (status, mime, out) = match (local, *method, *path) {
            (true, "GET", "/watch") if viewing.is_some() => {
                ("200 OK", "text/html", PAGE.to_owned())
            }
            (true, "GET", "/ice") if viewing.is_some() && api => {
                ("200 OK", "application/json", "[]".to_owned())
            }
            (true, "GET", "/mode" | "/viewer/offer") | (true, "POST", "/viewer/answer")
                if viewing.is_some() && api =>
            {
                let path = path.strip_prefix("/viewer").unwrap_or(path);
                match viewing.and_then(|host| forward(host, method, path, body)) {
                    Some(out) => ("200 OK", "text/plain", out),
                    None => ("404 Not Found", "text/plain", String::new()),
                }
            }
            (true, "POST", file) if viewing.is_some() && api && report => {
                match save_report(file.trim_start_matches("/report/"), body) {
                    Some(saved) => ("200 OK", "text/plain", saved),
                    None => ("404 Not Found", "text/plain", String::new()),
                }
            }
            _ if viewing.is_some()
                && !(*method == "GET" && SCRIPTS.iter().any(|(n, _)| n == path)) =>
            {
                ("404 Not Found", "text/plain", String::new())
            }
            (true, "GET", "/send" | "/watch") if gateway => {
                ("200 OK", "text/html", PAGE.to_owned())
            }
            (true, "GET", "/ice") if gateway && api => ("200 OK", "application/json", ice()),
            (true, "GET", "/") if !gateway => ("200 OK", "text/html", PAGE.to_owned()),
            (true, "GET", script) if SCRIPTS.iter().any(|(name, _)| *name == script) => {
                let body = SCRIPTS.iter().find(|(name, _)| *name == script);
                (
                    "200 OK",
                    "text/javascript",
                    body.map_or_else(String::new, |(_, text)| (*text).to_owned()),
                )
            }
            (_, "GET", "/mode") if api => (
                "200 OK",
                "text/plain",
                if options.open { "open" } else { "pin" }.to_owned(),
            ),
            (true, "POST", file) if api && report => {
                match save_report(file.trim_start_matches("/report/"), body) {
                    Some(saved) => ("200 OK", "text/plain", saved),
                    None => ("404 Not Found", "text/plain", String::new()),
                }
            }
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

fn listen(
    listener: TcpListener,
    local: bool,
    options: Options,
    state: Arc<Mutex<Exchange>>,
) -> io::Result<()> {
    let (send, recv) = sync_channel(16);
    let recv = Arc::new(Mutex::new(recv));
    for _ in 0..4 {
        let (recv, state) = (recv.clone(), state.clone());
        thread::spawn(move || loop {
            let next = recv.lock().unwrap().recv();
            let Ok(socket) = next else { break };
            let _ = serve(socket, local, options, &state);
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

/// The address this machine would use to reach a private network. Sends no packets.
fn local_ip() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if lan(ip) => Some(ip),
        _ => None,
    }
}

fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .unwrap_or_default()
}

/// Answer discovery broadcasts. Broadcasts arrive only on a wildcard socket.
fn announce(socket: UdpSocket, host: Ipv4Addr, open: bool) {
    let name = hostname();
    let mut buf = [0; 64];
    loop {
        let Ok((n, from)) = socket.recv_from(&mut buf) else {
            thread::sleep(Duration::from_secs(1));
            continue;
        };
        let IpAddr::V4(peer) = from.ip() else {
            continue;
        };
        if let Some(reply) = discovery::reply(&buf[..n], peer, host, open, &name) {
            let _ = socket.send_to(reply.as_bytes(), from);
        }
    }
}

fn main() -> io::Result<()> {
    let usage = || io::Error::new(io::ErrorKind::InvalidInput, USAGE);
    let mut options = Options {
        gateway: false,
        open: false,
        view: None,
    };
    let mut address = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--view" => {
                let host = args.next().and_then(|a| a.parse::<Ipv4Addr>().ok());
                options.view = Some(host.filter(|ip| lan(*ip)).ok_or_else(usage)?);
            }
            "--gateway" => options.gateway = true,
            "--no-pin" => options.open = true,
            _ => address = Some(arg.parse::<Ipv4Addr>().map_err(|_| usage())?),
        }
    }
    let state = Arc::new(Mutex::new(Exchange::default()));
    if let Some(host) = options.view {
        if options.gateway || options.open || address.is_some() {
            return Err(usage());
        }
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        println!(
            "Open http://{}/watch in Chrome or Chromium to view {host}",
            listener.local_addr()?
        );
        return listen(listener, true, options, state);
    }
    if options.gateway {
        if options.open || address.is_some() {
            return Err(usage());
        }
        let listener = TcpListener::bind(("127.0.0.1", 8788))?;
        println!("Open http://127.0.0.1:8788/send behind an authenticated HTTPS proxy");
        return listen(listener, true, options, state);
    }
    let ip = address
        .or_else(local_ip)
        .filter(|ip| lan(*ip))
        .ok_or_else(usage)?;
    let lan_socket = TcpListener::bind((ip, 8787))?;
    let ui = TcpListener::bind(("127.0.0.1", 0))?;
    println!(
        "Open http://{}/ in Chrome or Chromium. Android host: {ip}",
        ui.local_addr()?
    );
    if options.open {
        println!("WARNING: --no-pin test mode. Anyone on this network can view what you share.");
    }
    match UdpSocket::bind(("0.0.0.0", 8787)) {
        Ok(socket) => {
            thread::spawn(move || announce(socket, ip, options.open));
        }
        Err(e) => eprintln!("Discovery is off: {e}"),
    }
    let shared = state.clone();
    thread::spawn(move || {
        if let Err(e) = listen(ui, true, options, shared) {
            eprintln!("Control server stopped: {e}")
        }
    });
    listen(lan_socket, false, options, state)
}
