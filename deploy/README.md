# Cast across networks with a personal HTTPS gateway

Use a trusted, single-user Linux server with a public address and a DNS name, for example cast.example.org. Both devices connect outbound. Your home router needs no forwarding. This mode uses Chrome on Android instead of the LAN APK. One trusted pair shares a gateway, a password and one invitation slot. Both participants have sender privileges. Do not offer this as a multi-user service.

## 1. Prepare the server

Point a DNS A record at your server. Publish AAAA only if IPv6 works there. Permit inbound TCP 80 and 443 for Caddy certificate provisioning and HTTPS. Keep 8787 and 8788 closed. Install Rust 1.85+ with Cargo and a current [Caddy 2](https://caddyserver.com/docs/install) (2.10+). Run the gateway as a regular user.

```sh
git clone https://github.com/himeshsoni704/seesha.git
cd seesha
cargo build --release --locked
```

## 2. Configure ICE on the server

Use STUN and TURN from a provider you trust or a separately administered [Coturn](https://github.com/coturn/coturn) instance. STUN helps find public mappings. TURN relays encrypted media if direct connections fail. A gateway alone cannot guarantee mobile connectivity. Use a short-lived TURN username and credential from your provider. Never enter a TURN shared signing secret. Every signed-in browser can read this configuration.

For an initial direct-only trial you may opt into Google's public STUN service. It sees your network address.

```sh
export MIRA_ICE='[{"urls":"stun:stun.l.google.com:19302"}]'
./target/release/mira-desktop --gateway
```

For relay fallback replace MIRA_ICE before starting the process. In Bash, read the JSON privately to avoid storing credentials in shell history.

```sh
read -rs -p 'Paste ICE JSON: ' MIRA_ICE
export MIRA_ICE
./target/release/mira-desktop --gateway
```

Example structure using placeholder values (replace these with your provider's actual endpoints and credentials).

```json
[
  {"urls":"stun:turn.example.org:3478"},
  {"urls":["turn:turn.example.org:3478?transport=udp","turns:turn.example.org:5349?transport=tcp"],"username":"temporary-user","credential":"temporary-password"}
]
```

### Your own TURN server with short-lived credentials

Install coturn, edit [turnserver.conf](turnserver.conf), and open UDP and TCP 3478 plus UDP 49160–49200. Then give the gateway the same secret. It issues credentials valid for 12 hours, so the secret never reaches a browser and `MIRA_ICE` is ignored.

```sh
read -rs -p 'TURN secret: ' MIRA_TURN_SECRET
export MIRA_TURN_SECRET
export MIRA_TURN_URLS='stun:cast.example.org:3478,turn:cast.example.org:3478?transport=udp,turn:cast.example.org:3478?transport=tcp'
./target/release/mira-desktop --gateway
```

To test the relay alone, open both pages with `#relay` at the end of the address. The stats line should show TURN.

Keep the process running. Restart with renewed credentials and reload both pages when credentials expire. The gateway binds 127.0.0.1:8788. Local processes are trusted.

## 3. Protect the gateway

On a **dedicated** VPS with the packaged Caddy systemd service, open a second terminal in the repository. Choose a strong random password in a password manager. Run the hash command interactively. These commands install a new config for a fresh server. If Caddy already hosts sites, merge the site block using your existing deployment process.

```sh
export MIRA_DOMAIN=cast.example.org
export MIRA_HASH="$(caddy hash-password)"
test -n "$MIRA_HASH" && caddy validate --config deploy/Caddyfile
```

After validation succeeds, create a new site file with the placeholders expanded. This example assumes a fresh Caddy installation and saves the existing default config first.

```sh
sudo cp -n /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-mira
python3 - <<'PY' | sudo tee /etc/caddy/Caddyfile >/dev/null
import os, pathlib
config = pathlib.Path("deploy/Caddyfile").read_text()
for key in ("MIRA_DOMAIN", "MIRA_HASH"):
    config = config.replace("{$"+key+"}", os.environ[key])
print(config)
PY
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
curl -I "https://$MIRA_DOMAIN/send"
```

Expect HTTP 401 without credentials. Wait for certificate issuance. Stop if the check fails. Never disable TLS or expose the Rust port directly.

## 4. Pair and verify

1. Open https://cast.example.org/send in desktop Chrome and sign in as **mira** with the chosen password.
2. On Android, disable Wi-Fi, open https://cast.example.org/watch in Chrome and sign in. Use the same trusted domain and check the certificate.
3. On desktop select a profile, optionally enable audio, choose a surface and send the fresh code over a private channel. Enter it on the phone within two minutes. For tab audio also check the browser's share-audio box. Tap Enable sound on the viewer.
4. Inspect the live stats. TURN indicates an observed relayed candidate. RTT is network round-trip time, not full display delay. Check chrome://webrtc-internals for details. If negotiation stalls on mobile data, check TURN credentials, UDP reachability and the provider's TLS fallback.
5. Stop from the desktop. Close the browser session to clear cached HTTP credentials. Turn off the site when finished.

## Trust and limits

Caddy authenticates the site, limits request bodies, rejects foreign browser origins and proxies to loopback. The app encrypts SDP with the one-time code. The server supplies the JavaScript, so a compromised operator can read secrets or change the app. Use a trusted server and secure it. No account isolation, automatic TURN renewal, unattended access or reconnect is provided. TURN traffic may incur bandwidth charges.
