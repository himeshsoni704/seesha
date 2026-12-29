# Mira v0.1 architecture

One desktop shares a video track and optional audio with one foreground receiver. No accounts, external servers, cameras, microphones or Android root permissions are involved.

1. The Rust binary binds two IPv4 listeners. A random loopback port serves the embedded controls and a user-selected private interface on TCP 8787 serves encrypted SDP. The latter accepts only private peers. A bounded queue and four workers per listener limit resource use. Only loopback can publish offers, consume answers and clear state.
2. The desktop page asks Chromium for display capture under a user gesture. The browser selects the OS capture path and supplies a video track. The sender requests up to 30 fps with an ideal 1280 × 720 size by default, with selectable profiles up to 1080p60. H.264 is preferred via codec negotiation, with other browser codecs retained. No encoder, hardware acceleration or bitrate is guaranteed.
3. Android loads the same assets through a WebViewClient at a synthetic secure origin. No remote HTML or scripts are loaded. The native Kotlin bridge makes fixed-path HTTP requests to a literal private IPv4 address. The configurable host never becomes a WebView URL.
4. Both clients use the same WebRTC and Web Crypto code in web/cast.js. The Rust crate owns only the lifetime and direction of signalling. Media travels directly via ICE, DTLS and SRTP. No media enters the Rust process. LAN mode uses no STUN or TURN servers. See deploy/README.md for the separate authenticated gateway mode.

## Signalling version 1

All requests use HTTP/1.1 with a matching numeric Host header, X-Mira: 1 and a fixed Content-Length for bodies. Only one request per socket. Successful requests return 200. Missing invitations, invalid paths and full queues return 404. Malformed HTTP can be disconnected. The narrow parser has no TLS, chunking, pipelining or proxy support.

| Origin | Method and path | Purpose |
| --- | --- | --- |
| Local | POST /offer | Replace invitation and clear queued answers |
| LAN | GET /offer | Fetch an unexpired encrypted offer |
| LAN | POST /answer | Queue an encrypted answer, at most eight pending |
| Local | GET /health | Verify that the local service is running |
| Local | GET /answer | Pop oldest answer, empty if none |
| Local | POST /stop | Clear the exchange |
| Local and LAN | GET /mode | `open` or `pin` |
| Local | POST /report/NAME.csv | Save a performance report (LAN mode only) |

## Discovery, several viewers and the data channel

A receiver broadcasts `MIRA?1` on UDP 8787 and each desktop replies `MIRA!1 <ip> <open|pin> <name>`. In `--no-pin` mode both ends use a key of 32 zeros.

The sender keeps one peer connection per viewer, each with its own track copy and encoder settings. To accept another viewer or a reconnect it publishes a fresh offer after each answer. A data channel named `mira` carries JSON messages: `stats` and `want` from the viewer, `text` both ways and `bye` from the sender.

`web/content.js` labels the picture as static, text, motion or mixed. `web/predictor.js` runs the transformer from `ml/train.py`. Neither encodes screen regions separately.

Wait for ICE gathering to finish before publishing SDP. For every capture, generate a random 16-byte AES key and display its hexadecimal form in groups of four. Transfer it independently of HTTP. For each message, choose a fresh random 12-byte IV and encrypt UTF-8 SDP with AES-128-GCM, a 128-bit tag and UTF-8 additional data `mira/1/offer` or `mira/1/answer`. Send standard base64 of IV, ciphertext and tag concatenated, at most 65,536 encoded bytes. Authenticate before installing any remote description. The fresh key binds the SDP certificate fingerprints to this invitation. The host ignores unauthenticated answers and clears the exchange after accepting one. Expired state is inaccessible after 120 seconds and discarded on the next request.

## Extension points

A native host can implement this exchange and use a WebRTC library with a native video source. A second receiver can implement the same two LAN calls without Rust or WebView. Persistent identities, relays and unattended sessions need a separate threat model. They are outside this version.
