# Mira

**Cast a Linux or macOS screen to Android over trusted Wi-Fi.** This v0.1 development snapshot pairs one sender with one receiver. Optional audio where the browser supports it. No account, cloud service or root required.

The Rust desktop program serves a local capture page. Chrome or Chromium captures and encodes the selected screen, window or tab. The Kotlin APK runs the receiver in Android System WebView. WebRTC negotiates video with H.264 preferred and fallback codecs enabled. Manual IP entry replaces discovery in this version.

**Validation status** — The Linux release build, signed debug APK, Rust tests and a JVM round trip through the compiled Kotlin bridge have passed. [Linux CI](https://github.com/himeshsoni704/seesha/actions/runs/50107846085/job/154496571848) decoded synthetic 1280 × 720 VP8 video between two Chromium contexts and exercised wrong-code rejection and stop. That test substitutes an HTTP bridge for Android. Physical Android playback, macOS capture, hardware acceleration and Wi-Fi latency remain unverified. See [Actions](https://github.com/himeshsoni704/seesha/actions/workflows/check.yml) for current build results and debug APK artifacts.

## Internet casting and quality

For mobile data or different networks use the [self-hosted HTTPS setup](deploy/README.md). It uses desktop Chrome at /send and Android Chrome at /watch. The APK and the default Rust invocation remain LAN-only. Never forward 8787. No server is provisioned for you.

For clearer desktop text choose **1080p at 30 fps**. For motion try **720p at 60 fps**. Start with 540p at 30 fps on a constrained network. These are requests. Check actual encoded resolution, frame rate, Mbps, RTT and the browser's quality limitation reason during motion. A static screen naturally produces fewer frames. If CPU limited, lower the frame rate. If bandwidth limited, lower the resolution. The receiver requests a 30 ms jitter buffer where supported. This can trade smoothness for delay on unstable networks.

For sound use an updated receiver, enable audio before capture and share a Chrome tab with tab audio checked. Tap Enable sound on the receiver. Some platforms omit system audio. No microphone permission is used.

## Diagnostics and benchmarking

The status line under the video shows codec, resolution, frame rate, bitrate, RTT, loss, encode or decode time, jitter buffer delay, drops and the encoder where the browser reports it. On the sender, or a browser receiver, **Save performance report** downloads one row per second as CSV.

**Adapt quality** lowers bitrate, then resolution, then frame rate after three bad seconds (loss above 5%, a large RTT rise, or an overloaded encoder) and steps back up after a calm period. Turn it off when comparing codecs.

If video lags, compare **H.264** and **VP8**. Chrome often encodes H.264 in software on Linux. To compare them on your desktop's CPU:

```sh
cargo build --release --locked
python tests/bench.py --seconds 30 --out bench.csv
```

This runs both ends on one machine. It does not measure your phone, Wi-Fi or end-to-end latency.

## Build and install

Use Rust 1.85 or newer with Cargo, Chrome or Chromium, JDK 17 or 21, Android SDK command-line tools, and Android 8+ with current System WebView. Set ANDROID_HOME to the SDK location. Make sure sdkmanager and adb are on PATH. The Gradle wrapper downloads Gradle 8.10.2.

```sh
git clone https://github.com/himeshsoni704/seesha.git
cd seesha
sdkmanager "platforms;android-35" "build-tools;34.0.0" "platform-tools"
cargo build --release --locked
./gradlew :apps:android:assembleDebug
adb devices
adb install -r apps/android/build/outputs/apk/debug/android-debug.apk
```

ADB installation requires a connected phone with USB debugging authorized. Alternatively, transfer the APK to your phone and install it locally. Debug signing keys differ between machines and CI runs. Use a consistent local build for in-place updates.

## Start a cast

Use the desktop's private Wi-Fi IPv4, for example 192.168.1.20. On Linux check `ip -4 addr`. On macOS try `ipconfig getifaddr en0` or check Wi-Fi settings.

```sh
./target/release/mira-desktop 192.168.1.20
```

1. Open the exact loopback URL printed by the program in Chrome or Chromium on the desktop. Keep the terminal running.
2. Click **Choose screen** and select the surface to share. Grant browser and OS screen recording permission. On Wayland a working desktop portal and PipeWire are normally required.
3. On Android open **Mira**, enter the desktop Wi-Fi address without a port and the 32 hexadecimal digits shown in the desktop page. Spaces are optional. Tap **Connect** within two minutes.
4. Use **Stop** or the browser sharing indicator to end capture. Use Ctrl+C to shut down the Rust server. Start again with a fresh code for another viewer.

Keep the code private. Test with non-sensitive content. Allow TCP 8787 from your trusted LAN and local WebRTC UDP traffic. Do not port-forward. Guest isolation, restricted browser policies, multicast filtering, VPNs and firewalls can prevent connections. Check both devices are on the same reachable subnet. Turn off screen sharing before troubleshooting. See [security guidance](SECURITY.md).

## Other senders

- Linux without a browser: `apps/linux-sender/sender.py` (prototype)
- An Android phone's screen: **Share this phone's screen** in the app; watch from a laptop with `mira-desktop --view <phone address>`

See [docs/EXPLAINED.md](docs/EXPLAINED.md) and [TESTING.md](TESTING.md).

## Automated checks

Run after building both apps. Replace the example address with your private interface address. Stop any running Mira server first.

```sh
cargo fmt --all --check
cargo test --workspace --locked
./gradlew :apps:android:lintDebug
tests/bridge.sh 192.168.1.20
node --test tests/quality.test.js
python3 -m venv .venv
. .venv/bin/activate
pip install playwright==1.56.0
playwright install chromium
python tests/cast.py 192.168.1.20
```

The browser test uses a synthetic display and needs a host with UDP-enabled WebRTC. Set CHROME to a local Chrome executable to test another browser build. The Java harness exercises the compiled Kotlin class on the JVM. Neither test boots Android.

## Device acceptance checklist

For step-by-step commands, including discovery, the `--no-pin` test mode and report analysis, see [TESTING.md](TESTING.md). The checklist below assumes pairing is on.

- Test Linux Wayland and X11, then macOS, against a real phone. Record OS, browser, phone and WebView versions, network and selected surface.
- Reject an incorrect code, expire an invitation, then connect with a fresh code. Confirm only one viewer is accepted.
- Play moving video for ten minutes. Inspect chrome://webrtc-internals for codec, frames encoded, resolution, frame rate, packet loss and round-trip time. Keep reports private. Film a millisecond clock on both displays together to estimate end-to-end latency.
- Rotate the phone, background the app, disconnect Wi-Fi, stop from both ends and restart. Confirm the desktop sharing indicator clears and an old invitation cannot resume capture.

## Project map

- [Desktop](apps/desktop) and [protocol](crates/mira-protocol) implement signalling and invitation state.
- [Android](apps/android) hosts the bundled [client](web) and restricts native networking.
- [Architecture](ARCHITECTURE.md), [dependencies and credits](docs/DEPENDENCIES.md), [roadmap](ROADMAP.md) and [contributing](CONTRIBUTING.md) describe scope and next steps.

Mira's original code is licensed under [GPL-3.0-only](LICENSE). Native capture backends, remote input, clipboard, automatic reconnection and hosted infrastructure are future work.
