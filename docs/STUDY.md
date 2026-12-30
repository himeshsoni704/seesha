# Projects to learn from

Reviewed 29 December 2026 from shallow clones of each default branch (READMEs, licence files and the parts of the source named below). Nothing was built or benchmarked, and no code was copied. Recheck licences before adopting anything: Mira is GPL-3.0-only.

| Seesha need | Study first | Licence | What to take |
| --- | --- | --- | --- |
| Linux capture and encode | [GStreamer](https://gstreamer.freedesktop.org/) `pipewiresrc` and `webrtcbin`; [Selkies `pixelflux`](https://github.com/selkies-project/selkies/tree/main/crates/pixelflux) | LGPL; MPL-2.0 | Portal capture and hardware encoders while keeping WebRTC, so current receivers still work |
| Android sender | [ScreenStream](https://github.com/dkrivoruchko/ScreenStream) | MIT (vendored WebRTC is BSD) | MediaProjection lifecycle, foreground service, per-viewer WebRTC |
| Adaptive quality | [Selkies `steer.rs`](https://github.com/selkies-project/selkies/blob/main/crates/selkies/src/ws/steer.rs) | MPL-2.0 | React to standing queue delay; do not treat a quiet screen as congestion |
| Android codec tuning, native receiver | [Hylarana](https://github.com/mycrl/hylarana) | MIT | MediaCodec low-latency settings, zero-copy rendering, mDNS discovery |
| Internet identity and relays | [iroh](https://github.com/n0-computer/iroh) | MIT or Apache-2.0 | Dial by public key, hole punching with relay fallback |
| Many viewers | [MediaMTX](https://github.com/bluenviron/mediamtx) | MIT | One upload (WHIP), many readers (WHEP) |
| Native rendering | [wgpu](https://github.com/gfx-rs/wgpu) | MIT or Apache-2.0 | Only when a native receiver exists |

## Notes that change the plan

- **ScreenStream is a sender, not a receiver.** It shares an Android screen. Its WebRTC mode ships in the Google Play build and uses its own public signalling service, which Mira would replace.
- **Hylarana cannot capture on Linux.** `capture/src/linux/screen.rs` is a stub. It sends H.264 over SRT or UDP multicast instead of WebRTC and depends on FFmpeg 7.1, so adopting its transport would mean a second protocol.
- **Selkies 2.x no longer centres on GStreamer.** It has its own capture and encoding crates and streams over WebSockets by default, with WebRTC optional.
- **iroh in a browser is relay only** ([docs](https://docs.iroh.computer/languages/wasm-browser)). Mira's receiver is a WebView, so direct connections would need native clients.
- **MediaMTX is a media server, not a relay.** It can read the video, and every viewer gets the same encoding. TURN keeps media end-to-end encrypted and per-viewer quality stays.
- **wgpu draws frames. It does not decode them.**
- **FFmpeg** covers encoding but not a whole WebRTC session. Licence depends on the build.
- **PCHome** (`colgecen/PCHome`) and **OpenStream** (`gtkacz/openstream`) are covered in [EXPLAINED.md](EXPLAINED.md), section 5. Both are MIT.

## Suggested order

1. Collect real reports (see TESTING.md). They decide whether capture, encoding or the network is the bottleneck.
2. Quiet-screen case in the predictor: fixed. See EXPLAINED.md, section 4.
3. Linux native sender with GStreamer: prototype in `apps/linux-sender/`. It still needs congestion control.
4. Android sender: first version in `apps/android/`. It needs testing on a device.
5. iroh and native receivers later. MediaMTX only if viewer counts outgrow one connection each.
