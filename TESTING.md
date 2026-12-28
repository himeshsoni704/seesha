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
gh run download 52298336130 -R himeshsoni704/seesha -n mira-android-debug -D apk
adb devices
adb uninstall org.mira.cast   # only if an older build is installed
adb install apk/android-debug.apk
```

Without these tools, open the [CI run](https://github.com/himeshsoni704/seesha/actions/runs/52298336130), download `mira-android-debug`, unzip it and copy the APK to the phone. CI artifacts expire after a while. If this one has gone, use a newer run on the branch.

## 3. Start the desktop

```sh
cargo build --release --locked
hostname -I                      # note the Wi-Fi address, for example 192.168.1.20
./target/release/mira-desktop 192.168.1.20
```

If you use `ufw`, allow your own network (change the range to match yours):

```sh
sudo ufw allow from 192.168.1.0/24 to any port 8787 proto tcp
```

## 4. Cast and check

1. Open the `http://127.0.0.1:…` address that the program prints, in Chrome.
2. Choose a profile and codec, then click **Choose screen**.
3. In the Mira app, enter the desktop address and the code, then tap **Connect**.

| Check | Expected |
| --- | --- |
| Wrong code | "Pairing failed" |
| Wrong address | A message about reaching the desktop |
| Correct code | Video appears and both sides show live stats |
| Share a Chrome tab with audio | Sound plays after **Enable sound** |
| Stop on the desktop | The sharing indicator clears |

## 5. Compare codecs

Play the same moving video for two minutes in each run. Turn **Adapt quality** off.

1. Select **1080p · 30 fps** and **H.264**, cast, then click **Save performance report** on the desktop. Rename the file to `h264.csv`.
2. Stop. Select **VP8**, cast again with a new code, and save it as `vp8.csv`.
3. Repeat both at **720p · 30 fps**.

In the reports, compare `fps` (close to 30), `encodeMs` (under 33 ms is needed to keep up), `lossPct`, `rttMs` and `limitation`. Note your phone model, desktop CPU and Wi-Fi band with the results.

## 6. Automated checks (optional)

Stop any running Mira server first.

```sh
cargo fmt --all --check
cargo test --workspace --locked
cargo build --release --locked
node --test tests/quality.test.js
python3 -m venv .venv
. .venv/bin/activate
pip install playwright==1.56.0
playwright install chromium
python tests/cast.py 192.168.1.20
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
