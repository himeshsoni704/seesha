# Dependencies and provenance

Mira's original code uses GPL-3.0-only. Retain the upstream notices for adapted source and bundled components. GPLv3 permits combining the MIT, BSD-3-Clause and Apache-2.0 components below under their respective terms. See the [GNU licence list](https://www.gnu.org/licenses/license-list.html). No GPLv2-only library or third-party codec binary was selected. Codec patents, store policies and operating-system SDK contracts are separate from copyright compatibility. Review them before releasing binaries.

## Shipped and required components

| Source | Evidence and use |
| --- | --- |
| [Rust](https://github.com/rust-lang/rust) | MIT or Apache-2.0. Rust 1.85 used locally. The host uses the standard library, the local workspace crate and the TURN credential crates below. See the toolchain COPYRIGHT for third-party components when shipping native binaries. |
| [Kotlin](https://github.com/JetBrains/kotlin/blob/master/license/LICENSE.txt) and [JetBrains annotations](https://github.com/JetBrains/java-annotations) | Apache-2.0. Kotlin JVM standard library 2.0.21 and annotations 13.0 enter the Android build. No third-party WebRTC AAR. |
| [WebRTC samples](https://github.com/webrtc/samples/tree/6bd116932df29815b39ebcbba3415366a6202662/src/content) | BSD-3-Clause. Pulled, inspected getusermedia/getdisplaymedia and peerconnection/change-codecs, ran npm test. Adapted the codec preference pattern to sort sender capabilities in web/cast.js. See WebRTC-Samples-LICENSE.txt. |
| [Chromium](https://github.com/chromium/chromium), [WebRTC](https://webrtc.googlesource.com/src/+/refs/heads/main/LICENSE) | BSD-style core licences with component-specific terms. Chromium and Android System WebView provide display capture on desktop, Web Crypto, RTCPeerConnection and codec implementations. System runtimes are installed separately. Inspected api/peer_connection_interface.h through the WebRTC mirror. |
| [Android SDK](https://developer.android.com/studio/terms) | Required to build. The app calls framework Activity, WebView and HttpURLConnection APIs. No SDK tools redistributed. |

The gateway generates TURN credentials with the RustCrypto [hmac](https://github.com/RustCrypto/MACs) and [sha1](https://github.com/RustCrypto/hashes) crates and [base64](https://github.com/marshallpierce/rust-base64), all MIT or Apache-2.0. Cargo.lock lists their transitive dependencies.

The Android app also includes `io.github.webrtc-sdk:android` 144.7559.09, a prebuilt Google WebRTC (BSD-3-Clause), for sharing the phone's screen.

The optional Linux sender uses the system's GStreamer (mostly LGPL; `x264enc` is GPL), PyGObject (LGPL) and `cryptography` (Apache-2.0 or BSD).

## Build and test tools

The Gradle 8.10.2 wrapper is generated from the [official distribution](https://gradle.org/release-checksums/), SHA-256 pinned. See Gradle-LICENSE.txt and Gradle-NOTICE.txt. Google's [Android Gradle Plugin](https://android.googlesource.com/platform/tools/base/+/mirror-goog-studio-main/build-system/gradle-core/) 8.7.3 and JetBrains Kotlin Gradle plugin 2.0.21 are Apache-2.0 build tools. [Playwright](https://github.com/microsoft/playwright-python) is an Apache-2.0 test dependency. GitHub Actions uses actions/checkout, setup-java and upload-artifact as CI services. Their tools and transitive development dependencies are not packaged as app libraries.

[adapter.js](https://github.com/webrtcHacks/adapter/tree/63788eba34ac88612b10d730004fd983ec8c5590) is BSD-3-Clause. Built its browser bundles with Grunt and ran the upstream Jest unit suite. Used it with the upstream display-capture example only. Mira targets current browser APIs directly.

The active upstream Rust, Kotlin, annotations, Chromium, Gradle, Playwright, samples and adapter repositories had recent pushes and were not archived at review. Upstream activity does not establish continuing support for each pinned version. Review updated pins and transitive build tooling before release.

## Alternatives inspected, not shipped

| Project or API | Licence or terms and design relevance |
| --- | --- |
| [Tailscale](https://github.com/tailscale/tailscale/tree/main/tsnet) | BSD-3-Clause core. tsnet embeds a node in Go. A future optional overlay could handle identity and reachability. |
| [wireguard-go](https://github.com/WireGuard/wireguard-go) | MIT. Userspace tunnel and TUN integration add routing and key-management responsibilities. |
| [Sunshine](https://github.com/LizardByte/Sunshine/blob/master/src/stream.cpp) | GPLv3 family. Native host with dedicated streaming and transport code. GameStream interoperability would add a second protocol. |
| [Moonlight Android](https://github.com/moonlight-stream/moonlight-android) | GPLv3 family. Game activity coordinates native GameStream client, decoder and input. No code copied. |
| [GStreamer](https://github.com/GStreamer/gstreamer/tree/main/subprojects/gst-plugins-bad/ext/webrtc) | LGPL-2.1-or-later webrtcbin source. Candidate for native WebRTC pipelines. Audit every selected plugin and codec separately. |
| [FFmpeg](https://github.com/FFmpeg/FFmpeg/blob/master/LICENSE.md) | Mostly LGPL-2.1-or-later, with GPL and nonredistributable configurations. libavcodec alone does not implement the whole session. |
| [PipeWire](https://github.com/PipeWire/pipewire/blob/master/src/pipewire/stream.h) | MIT stream API with repository exceptions. Native Linux capture would use a portal-authorized stream. |
| [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit) | Apple framework under platform terms. SCStream is a native macOS capture candidate. |
| [MediaProjection](https://developer.android.com/media/grow/media-projection) | Android framework API under platform terms. User consent and virtual display are relevant to a future Android sender. |
| [Coturn](https://github.com/coturn/coturn) | BSD-3-Clause. A separate TURN service could relay ICE traffic using short-lived credentials. |
| [Tauri](https://github.com/tauri-apps/tauri) | MIT or Apache-2.0 core. A native shell would need platform-specific capture and WebView support checks. |

These comparisons are a selection record. Recheck actual licence files, build options, maintenance and notices before adopting any alternative.

The optional gateway uses [Caddy](https://github.com/caddyserver/caddy) as an independently installed HTTPS reverse proxy (Apache-2.0 core, tested configuration with 2.10.2). No Caddy binary is distributed. Obtain current security updates from upstream. TURN and STUN operators are selected by the administrator.
