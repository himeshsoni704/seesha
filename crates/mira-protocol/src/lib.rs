//! One offer, bounded candidate answers. Only the browser can authenticate SDP.
use std::collections::VecDeque;
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

pub mod discovery;
pub mod turn;

pub fn lan(ip: Ipv4Addr) -> bool {
    ip.is_private()
}

#[derive(Default)]
pub struct Exchange {
    offer: String,
    answers: VecDeque<String>,
    expires: Option<Instant>,
}

impl Exchange {
    pub fn request(
        &mut self,
        local: bool,
        method: &str,
        path: &str,
        data: &str,
        now: Instant,
    ) -> Option<String> {
        if self.expires.is_some_and(|t| t <= now) {
            *self = Self::default();
        }
        let valid = (32..=65536).contains(&data.len())
            && data
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || b"+/=".contains(&x));
        match (local, method, path) {
            (true, "POST", "/offer") if valid => {
                self.offer = data.to_owned();
                self.answers.clear();
                self.expires = Some(now + Duration::from_secs(120));
            }
            (true, "POST", "/stop") => *self = Self::default(),
            (true, "GET", "/answer") => return Some(self.answers.pop_front().unwrap_or_default()),
            (false, "GET", "/offer") if self.expires.is_some() => return Some(self.offer.clone()),
            (false, "POST", "/answer")
                if valid && self.expires.is_some() && self.answers.len() < 8 =>
            {
                self.answers.push_back(data.to_owned())
            }
            _ => return None,
        }
        Some(String::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolate_and_expire() {
        let mut x = Exchange::default();
        let t = Instant::now();
        let data = "a".repeat(64);
        assert!(x.request(false, "POST", "/offer", &data, t).is_none());
        assert!(x.request(true, "POST", "/offer", &data, t).is_some());
        assert!(x.request(false, "POST", "/stop", "", t).is_none());
        assert!(x.request(false, "POST", "/answer", "bad", t).is_none());
        for _ in 0..8 {
            assert!(x.request(false, "POST", "/answer", &data, t).is_some());
        }
        assert!(x.request(false, "POST", "/answer", &data, t).is_none());
        assert!(x.request(false, "GET", "/answer", "", t).is_none());
        assert_eq!(x.request(true, "GET", "/answer", "", t), Some(data));
        assert!(x
            .request(false, "GET", "/offer", "", t + Duration::from_secs(120))
            .is_none());
        assert_eq!(x.request(true, "GET", "/answer", "", t).unwrap(), "");
    }
    #[test]
    fn private_only() {
        for addr in ["0.0.0.0", "127.0.0.1", "8.8.8.8", "172.32.0.1"] {
            assert!(!lan(addr.parse().unwrap()));
        }
        assert!(lan("192.168.0.2".parse().unwrap()));
    }
}
