//! LAN discovery: a phone broadcasts `MIRA?1` and each desktop answers with its address.
use std::net::Ipv4Addr;

pub const QUERY: &[u8] = b"MIRA?1";

/// A name safe to show on another device.
pub fn clean_name(raw: &str) -> String {
    let name: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if name.is_empty() {
        "desktop".into()
    } else {
        name
    }
}

/// The reply for a datagram, or `None` for anything but a query from a private peer.
pub fn reply(
    data: &[u8],
    peer: Ipv4Addr,
    host: Ipv4Addr,
    open: bool,
    name: &str,
) -> Option<String> {
    if data != QUERY || !crate::lan(peer) {
        return None;
    }
    let mode = if open { "open" } else { "pin" };
    Some(format!("MIRA!1 {host} {mode} {}", clean_name(name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_only_private_queries() {
        let host = Ipv4Addr::new(192, 168, 1, 2);
        let phone = Ipv4Addr::new(192, 168, 1, 9);
        assert_eq!(
            reply(QUERY, phone, host, false, "my laptop!").as_deref(),
            Some("MIRA!1 192.168.1.2 pin mylaptop")
        );
        assert!(reply(QUERY, Ipv4Addr::new(8, 8, 8, 8), host, false, "x").is_none());
        assert!(reply(b"hello", phone, host, true, "x").is_none());
        assert_eq!(clean_name("\n"), "desktop");
    }
}
