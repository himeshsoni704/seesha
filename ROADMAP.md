# Roadmap

## 0.1 development snapshot

- [x] Rust control service with private IPv4 signalling and two-minute invitations
- [x] Browser display picker, video-only WebRTC, H.264 preference and codec fallback
- [x] Kotlin Android APK with foreground receiver, manual pairing, status and stop
- [x] Automated authenticated exchange and synthetic video decoding in Chromium
- [ ] Verify real Linux and macOS desktop capture to physical Android hardware
- [ ] Measure sustained performance, power, connection reliability and latency

## Experimental follow-up

- User reported working Ubuntu-to-Android LAN video with lag and low resolution. Performance measurements pending.
- Added quality profiles, live stats, optional audio and a self-hosted browser gateway. Verify mobile data and forced relay paths on separate networks.

## Next milestone — verified LAN beta

First reproduce the [device checklist](README.md#device-acceptance-checklist). Target a stable 720p30 session on a documented device pair. Record actual frame drops and latency before changing defaults. Investigate private address resolution on routers with multicast filtering, improve failure diagnostics and add QR pairing that keeps secrets out of URLs. Review the HTTP boundary, Android bridge and invitation lifecycle before promoting a release.

## Later work

1. Add native PipeWire portal and ScreenCaptureKit backends behind the same signalling contract. Evaluate GStreamer and hardware codecs against browser measurements. Add audio where platform capture permissions allow it.
2. Add discovery, persistent device identity, reconnect, adaptive controls and an Android MediaProjection sender.
3. Design self-hosted coordination, authenticated STUN/TURN configuration and relay cost controls. Test direct and relayed networks separately.
4. Extend clients to Windows, TV and standalone web receivers. Require explicit per-session permissions for remote input and clipboard sharing. Any ADB or root integration remains optional.
