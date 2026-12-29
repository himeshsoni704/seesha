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
