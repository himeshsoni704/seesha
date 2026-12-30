# How to check Mira on your own devices

These steps test the `feat/roadmap-phase1` branch from a Linux desktop to an Android phone on the same Wi-Fi.

You need Rust 1.85+, Chrome or Chromium, and an Android 8+ phone. The [GitHub CLI](https://cli.github.com) and `adb` make installing the app easier.

## 1. Get the code

```sh
git clone https://github.com/himeshsoni704/seesha.git
cd seesha
git switch feat/roadmap-phase1
```

Already cloned? From inside the folder:

```sh
git fetch origin
git switch feat/roadmap-phase1
git pull
```

## 2. Install the Android app

Download the APK that CI built, then install it with USB debugging enabled on the phone.

```sh
gh auth login
gh run download "$(gh run list -R himeshsoni704/seesha -b feat/roadmap-phase1 -L1 --json databaseId -q '.[0].databaseId')" -R himeshsoni704/seesha -n mira-android-debug -D apk
adb devices
adb uninstall org.mira.cast   # only if an older build is installed
adb install apk/android-debug.apk
```

Without these tools, open the newest [run on the branch](https://github.com/himeshsoni704/seesha/actions?query=branch%3Afeat%2Froadmap-phase1), download `mira-android-debug`, unzip it and copy the APK to the phone. CI artifacts expire after a while. If this one has gone, use a newer run on the branch.

## 3. Start the desktop

```sh
cargo build --release --locked
./target/release/mira-desktop --no-pin     # testing: no pairing code
```

The program finds your Wi-Fi address itself. If it picks the wrong one (a VPN, say), add it: `./target/release/mira-desktop 192.168.1.20 --no-pin`.

**`--no-pin` lets anyone on the same network watch your screen and send you text.** Use it only on a network you trust, and leave it off otherwise.

If you use `ufw`, allow your own network (change the range to match yours). UDP 8787 is for discovery:

```sh
sudo ufw allow from 192.168.1.0/24 to any port 8787 proto tcp
sudo ufw allow from 192.168.1.0/24 to any port 8787 proto udp
```

## 4. Cast and check

1. Open the `http://127.0.0.1:…` address that the program prints, in Chrome.
2. Choose the settings, then click **Choose screen**.
3. In the Mira app, tap your desktop under **Find desktops**. With `--no-pin` it connects at once. If nothing is listed, type the address and tap **Connect**.

| Check | Expected |
| --- | --- |
| Find desktops | Your computer is listed with its address |
| Two phones or two apps | The sender shows "Sharing with 2 devices" |
| Turn the phone's Wi-Fi off for 10 seconds | The app reconnects by itself |
| Send text in each direction | It appears on the other side |
| Share a Chrome tab with audio | Sound plays after **Enable sound** |
| Stop on the desktop | Each phone says the sender stopped |
| Without `--no-pin`, wrong code | "Pairing failed" |

## 5. Record and analyse

When you press **Stop**, the desktop saves one file per device in `reports/`, named by date, profile, codec, mode and adaptation, for example `2026-12-29_16-05-09_1080p30_h264_auto_rules_device1.csv`. The phone's numbers are in the same file.

Play the same moving video for two minutes in each run. Set **Optimise for** to **Balanced** so that runs compare fairly.

1. 1080p 30 fps, H.264, adaptation Off
2. 1080p 30 fps, VP8, adaptation Off
3. 720p 30 fps, H.264 and then VP8, adaptation Off
4. 1080p 30 fps, best codec, adaptation "Rules + transformer"

```sh
python3 tools/analyze.py reports
```

Then commit the reports so they can be reviewed. They hold timing and picture statistics, with no screen content, text or addresses.

```sh
git add reports
git commit -m "Add cast reports from <phone model>, <desktop CPU>, <Wi-Fi band>"
git push
```

To teach the predictor your network, after collecting several reports:

```sh
pip install jax jaxlib numpy
python3 ml/train.py --reports reports
cargo build --release
```

Rebuild the APK too if you want the app to carry the same files.

## 6. Automated checks (optional)

Stop any running Mira server first.

```sh
cargo fmt --all --check
cargo test --workspace --locked
cargo build --release --locked
node --test tests/quality.test.js tests/features.test.js
python3 -m venv .venv
. .venv/bin/activate
pip install playwright==1.56.0
playwright install chromium
python tests/cast.py 192.168.1.20
python tests/cast.py 192.168.1.20 --no-pin
python tests/cast.py --gateway
python tests/bench.py --seconds 30 --out bench.csv
```

The relay test also needs coturn. Stop its background service so the test can use port 3478:

```sh
sudo apt-get install coturn
sudo systemctl stop coturn
tests/relay.sh 192.168.1.20
```

## 7. Merge when you are happy

```sh
gh pr create --base main --head feat/roadmap-phase1 --fill
gh pr checks --watch
gh pr merge --merge
```

## 8. Linux native sender

Install (Ubuntu or Debian names):

```sh
sudo apt install gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-nice gstreamer1.0-pipewire \
  gir1.2-gst-plugins-bad-1.0 gir1.2-gst-plugins-base-1.0 python3-gi python3-cryptography
```

On Arch the packages are `gstreamer gst-plugins-{base,good,bad,ugly} gst-plugin-pipewire libnice python-gobject python-cryptography`.

In one terminal start the desktop, in another the sender with the address the desktop printed:

```sh
./target/release/mira-desktop --no-pin
python3 apps/linux-sender/sender.py http://127.0.0.1:PORT/
```

Do not press **Choose screen** in the browser at the same time. Connect from the phone as usual.
Try `--source x11` or `--source wayland` if the guess is wrong, `--encoder x264enc` if a hardware encoder fails,
and `--height 1080 --bitrate 6000` for quality. A report is saved in `reports/` when the viewer leaves.

## 9. Share a phone's screen

Install the newest APK from CI (section 2) on the sending phone. Both devices must share one Wi-Fi network.

1. Open Mira, tap **Share this phone's screen**, then **Share screen**, and accept the dialog.
2. To watch on a second phone: open Mira, tap **Find desktops**, pick the sending phone, enter its code.
3. To watch on a laptop, use the address the sending phone shows:

```sh
./target/release/mira-desktop --view 192.168.1.30
```

Open the printed `/watch` address, enter the code and click **Connect**.

Please note: does the permission dialog appear, does the picture follow rotation, does **Stop** end the viewer,
and does it keep going after you leave the Mira app?

## 10. Automated checks for the new parts

```sh
node --test tests/quality.test.js tests/features.test.js    # includes the still-screen case
pip install playwright==1.56.0 && playwright install chromium
CHROME="$(command -v google-chrome)" python3 tests/native.py <your private IP> --source test
```

H.264 needs Google Chrome; for plain Chromium add `--codec vp8`.
The phone's signalling is checked by `tests/bridge.sh` after an Android build.
