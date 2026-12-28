# Roadmap

Status of the five-phase plan. A box is ticked only when the code exists and an automated test or CI build exercises it. Nothing here has been verified on a physical phone by CI.

## Phase 1 — Reliable LAN casting

- [x] Android APK builds and passes lint in CI
- [x] Pairing, wrong-code rejection, audio and stop covered by browser tests
- [x] Distinct error messages for address, reachability, invitation, capture and connection failures
- [x] Live diagnostics (encode and decode time, loss, jitter buffer, drops, encoder) and CSV report
- [x] Loopback benchmark (`tests/bench.py`)
- [ ] Verify Linux to a physical Android phone at stable 720p30 and 1080p30
- [ ] Verify audio on a physical phone
- [ ] Record latency, battery and thermal results for a named device pair

## Phase 2 — Native high-performance pipeline

- [ ] Linux PipeWire portal capture
- [ ] Windows Graphics Capture
- [ ] macOS ScreenCaptureKit
- [ ] Hardware encode and decode, low-copy frame handling
- [ ] Latency and resource measurements against the browser pipeline

## Phase 3 — Full cross-platform support

- [x] Desktop host builds and tests on Linux and Windows in CI (capture still uses the browser; Windows capture itself is untested). macOS is in the CI matrix
- [ ] Android sender (MediaProjection with a native WebRTC library)
- [ ] Native desktop receivers
- [ ] LAN discovery and QR pairing that keeps the secret out of URLs
- [ ] Android TV and iOS/iPadOS clients

## Phase 4 — Internet and remote interaction

- [x] ICE with STUN and TURN through the self-hosted gateway
- [x] Short-lived TURN credentials and a relay-only test against coturn
- [ ] Verify between two real networks
- [ ] Remote mouse and keyboard (needs a native host)
- [ ] Clipboard, trusted devices, per-session permissions

## Phase 5 — Advanced optimisation

- [x] Deterministic adaptive bitrate, resolution and frame rate, unit tested
- [ ] Tune the controller on real networks
- [ ] Network and thermal prediction (needs recorded reports first)
- [ ] Optional root integration, HDR, higher refresh rates, virtual display, multiple receivers
