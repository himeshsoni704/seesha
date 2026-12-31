# How to test Mira

Tests the `feat/roadmap-phase1` branch. Part A runs by itself on your computer. Part B needs your phone.

## 0. Get the code and tools

```sh
git clone https://github.com/himeshsoni704/seesha.git   # skip if already cloned
cd seesha
git fetch origin
git switch feat/roadmap-phase1
git pull
```

Install the tools for your Linux.

**Arch**

```sh
sudo pacman -S --needed rust nodejs python chromium github-cli android-tools coturn xorg-server-xvfb \
  gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-plugin-pipewire \
  libnice python-gobject python-cryptography
```

**Ubuntu or Debian** (needs Rust 1.85 or newer from [rustup.rs](https://rustup.rs))

```sh
sudo apt install nodejs python3-venv gh adb coturn xvfb gstreamer1.0-tools gstreamer1.0-plugins-base \
  gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-nice \
  gstreamer1.0-pipewire gir1.2-gst-plugins-bad-1.0 gir1.2-gst-plugins-base-1.0 python3-gi python3-cryptography
```

**Fedora** (`x264enc` needs RPM Fusion)

```sh
sudo dnf install rust cargo nodejs gh android-tools coturn xorg-x11-server-Xvfb gstreamer1 \
  gstreamer1-plugins-base gstreamer1-plugins-good gstreamer1-plugins-bad-free gstreamer1-plugins-ugly \
  libnice-gstreamer1 pipewire-gstreamer python3-gobject python3-cryptography
```

The coturn package may start a service that holds port 3478. Stop it before testing: `sudo systemctl stop coturn`

---

# Part A: automated tests

## A1. Everything at once

```sh
tests/all.sh
```

If it picks the wrong address (a VPN, say): `tests/all.sh 192.168.1.20`.

It uses your installed Chrome or Chromium, or downloads a test browser if there is none. Each line ends in `PASS`, `FAIL` or `SKIP`, and a failure names its log file.
Android steps are skipped unless you have the Android SDK; GitHub runs them for you (A3).

## A2. One at a time

```sh
export IP=192.168.1.20        # your own private address: ip -4 addr

cargo fmt --all --check
cargo test --workspace --locked
cargo build --release --locked
node --test tests/quality.test.js tests/features.test.js

python3 -m venv .venv
. .venv/bin/activate
pip install playwright==1.56.0
playwright install chromium

python tests/cast.py $IP                 # pairing code
python tests/cast.py $IP --no-pin        # open mode, two viewers
python tests/cast.py --gateway           # internet gateway
tests/relay.sh $IP                       # video through TURN only

python tests/native.py $IP --source test --codec vp8
CHROME="$(command -v chromium || command -v google-chrome)" python tests/native.py $IP --source test --encoder x264enc
```

The H.264 line needs a browser with H.264: Arch's Chromium or Google Chrome.

With the Android SDK:

```sh
./gradlew :apps:android:assembleDebug :apps:android:lintDebug
tests/bridge.sh $IP
```

Speed benchmark (measures, does not pass or fail):

```sh
python tests/bench.py --seconds 30 --out bench.csv
```

## A3. GitHub's checks

```sh
gh auth login
gh run list -b feat/roadmap-phase1 -L3
gh run watch        # pick a running one
gh run view --log-failed "$(gh run list -b feat/roadmap-phase1 -L1 --json databaseId -q '.[0].databaseId')"
```

---

# Part B: tests on your devices

Keep the computer and phones on the same Wi-Fi.

## B1. Install the app

Enable USB debugging on the phone, then:

```sh
gh run download "$(gh run list -b feat/roadmap-phase1 -L1 --json databaseId -q '.[0].databaseId')" -n mira-android-debug -D apk
adb devices
adb uninstall org.mira.cast      # if an older build is installed
adb install apk/android-debug.apk
```

If the download says the file is missing or already exists, remove the `apk` folder, or pick a newer run on the
[Actions page](https://github.com/himeshsoni704/seesha/actions?query=branch%3Afeat%2Froadmap-phase1).

If you use `ufw` (change the range to match your network):

```sh
sudo ufw allow from 192.168.1.0/24 to any port 8787 proto tcp
sudo ufw allow from 192.168.1.0/24 to any port 8787 proto udp
```

## B1b. Test all settings automatically

Install the app first (B1). Keep the viewer's **Optimise for** and **Largest picture** at their defaults, and keep something moving on the sending screen.

### Linux to Android

```sh
cargo build --release --locked
./target/release/mira-desktop --no-pin
```

On the desktop page set **Test all settings** to **Each setting once**, leave **25** seconds, click **Choose screen** and pick your whole screen.
Then connect from the phone. It reconnects by itself for each setting. 14 settings take about 7 minutes (fewer if your browser lacks a codec).

**Every combination** is 300 runs with all four codecs, about 2.5 hours.

The native sender can do the same (7 settings, or 36 with `all`):

```sh
python3 apps/linux-sender/sender.py http://127.0.0.1:PORT/ --sweep each --seconds 25
```

### Android to Linux

On the phone: **Share this phone's screen**, tick **No pairing code**, choose **Test each setting once**, then **Share screen**.
On the laptop, with the address the phone shows:

```sh
./target/release/mira-desktop --view 192.168.1.30
```

Open the `/watch` address and click **Connect**. 7 settings take about 4 minutes, all 36 about 18.
The laptop saves the reports. A second phone as viewer also works, but saves none.

### Compare

```sh
python3 tools/analyze.py reports      # details, then one table line per setting
```

25 seconds is enough to find settings that fail or struggle. For a fair comparison of the best few, run them again for 2 minutes (B3).

## B2. Cast from the desktop browser

```sh
cargo build --release --locked
./target/release/mira-desktop --no-pin
```

Open the printed `http://127.0.0.1:…` address, click **Choose screen**, and in the app tap **Find desktops**.

**`--no-pin` lets anyone on the network watch your screen.** Use it only on a network you trust.

| Do this | Expected | Result |
| --- | --- | --- |
| Tap **Find desktops** | Your computer is listed | |
| Connect two phones | "Sharing with 2 devices" | |
| Phone Wi-Fi off for 10 seconds | Reconnects by itself | |
| Send text each way | Arrives on the other side | |
| Share a tab with audio | Sound after **Enable sound** | |
| Press **Stop** | Phone says the sender stopped | |
| Restart without `--no-pin`, type a wrong code | "Pairing failed" | |
| Show small text, leave it still for 2 minutes, then scroll | Stays sharp, no drop in quality | |

For the last row use adaptation "Rules + transformer". It checks the quiet-screen fix.

## B3. Record performance reports

Each **Stop** saves a CSV per viewer in `reports/`. Play the same moving video for 2 minutes per run,
with **Optimise for** set to **Balanced**:

1. 1080p 30 fps, H.264, adaptation Off
2. 1080p 30 fps, VP8, adaptation Off
3. 720p 30 fps, H.264, adaptation Off
4. 720p 30 fps, VP8, adaptation Off
5. 1080p 30 fps, best codec, "Rules + transformer"

```sh
python3 tools/analyze.py reports
git add reports
git commit -m "Add cast reports: <phone>, <CPU>, <Wi-Fi band>"
git push
```

## B4. Linux native sender

Terminal 1:

```sh
./target/release/mira-desktop --no-pin
```

Terminal 2, with the address terminal 1 printed:

```sh
python3 apps/linux-sender/sender.py http://127.0.0.1:PORT/
```

Do not press **Choose screen** in the browser. Connect from the phone as usual.

| Do this | Add to the command | Expected | Result |
| --- | --- | --- | --- |
| Default | | Screen dialog (Wayland), then video on the phone | |
| X11 session | `--source x11` | Video on the phone | |
| Software encoder | `--encoder x264enc` | Video on the phone | |
| VA-API (Intel, AMD) | `--encoder vah264enc` | Video, lower CPU use | |
| NVIDIA | `--encoder nvh264enc` | Video, lower CPU use | |
| 1080p | `--height 1080 --bitrate 6000` | Sharper text | |
| Close the app on the phone | | "Viewer left", report saved | |

## B5. Share a phone's screen

Install the app on the sending phone (B1). Start the log first, so a crash is recorded:

```sh
adb logcat -c
adb logcat | grep -iE "AndroidRuntime|org\.mira|webrtc" | tee phone.log
```

On the phone: **Share this phone's screen**, then **Share screen**, and accept the dialog.

Watch on a laptop, using the address the phone shows:

```sh
./target/release/mira-desktop --view 192.168.1.30
```

Open the printed `/watch` address, enter the phone's code, click **Connect**.
Or watch on a second phone: **Find desktops**, pick the sending phone.

| Do this | Expected | Result |
| --- | --- | --- |
| Accept the dialog | Address and code appear | |
| Connect from the laptop | Phone's screen appears | |
| Connect from a second phone | Phone's screen appears | |
| Rotate the sending phone | Picture follows | |
| Leave the Mira app, use other apps | Sharing continues | |
| Press **Stop** | Viewer says the sender stopped | |

---

# Part C: merge when you are happy

```sh
gh pr create --base main --head feat/roadmap-phase1 --fill
gh pr checks --watch
gh pr merge --merge
```
