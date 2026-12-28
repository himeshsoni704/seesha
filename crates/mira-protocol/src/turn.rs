//! Ephemeral TURN credentials for coturn's `use-auth-secret` scheme.
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use sha1::Sha1;

pub fn credential(secret: &str, username: &str) -> String {
    let mut mac =
        Hmac::<Sha1>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(username.as_bytes());
    STANDARD.encode(mac.finalize().into_bytes())
}

/// ICE server JSON for comma-separated STUN and TURN URLs. Returns `None` for any
/// URL that is not a plain `stun:`, `turn:` or `turns:` address.
pub fn ice_json(secret: &str, urls: &str, expires: u64) -> Option<String> {
    let mut quoted = Vec::new();
    for url in urls.split(',').map(str::trim) {
        let scheme = ["stun:", "turn:", "turns:"]
            .iter()
            .any(|s| url.starts_with(s));
        let plain = url
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":.-?=[]".contains(&b));
        if !scheme || !plain {
            return None;
        }
        quoted.push(format!("\"{url}\""));
    }
    let username = expires.to_string();
    Some(format!(
        "[{{\"urls\":[{}],\"username\":\"{username}\",\"credential\":\"{}\"}}]",
        quoted.join(","),
        credential(secret, &username)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_rfc_2202_hmac_sha1() {
        assert_eq!(
            credential("Jefe", "what do ya want for nothing?"),
            "7/zfauXrL6LSdBbV8YTfnCWafHk="
        );
    }

    #[test]
    fn builds_json_and_rejects_injection() {
        let json = ice_json(
            "s",
            "stun:a.example:3478, turn:a.example:3478?transport=udp",
            9,
        )
        .expect("valid URLs");
        assert!(json.starts_with("[{\"urls\":[\"stun:a.example:3478\",\"turn:"));
        assert!(json.contains("\"username\":\"9\""));
        assert!(ice_json("s", "turn:a\",\"x\":\"", 9).is_none());
        assert!(ice_json("s", "https://a.example", 9).is_none());
    }
}
