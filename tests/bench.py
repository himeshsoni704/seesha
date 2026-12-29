"""Loopback benchmark of the browser pipeline with a moving synthetic picture.

Sender and receiver share one machine, so results compare codecs and profiles on that
CPU. They are not phone, Wi-Fi or glass-to-glass latency measurements.

    cargo build --release --locked
    python tests/bench.py --seconds 30 --out bench.csv
"""
import argparse
import csv
import os
import statistics
import subprocess

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
parser.add_argument("--seconds", type=int, default=30)
parser.add_argument("--profiles", default="720:30,1080:30,720:60")
parser.add_argument("--codecs", default="H264,VP8")
parser.add_argument("--out", default="bench.csv")
parser.add_argument("--relay", action="store_true", help="force TURN (set MIRA_TURN_* first)")
args = parser.parse_args()

SOURCE = """navigator.mediaDevices.getDisplayMedia = async ({video}) => {
  const c = document.createElement('canvas');
  c.width = video.width.ideal; c.height = video.height.ideal;
  const g = c.getContext('2d'); let n = 0;
  setInterval(() => {
    g.fillStyle = '#123'; g.fillRect(0, 0, c.width, c.height);
    g.font = '20px monospace'; g.fillStyle = '#dfe';
    for (let y = 30; y < c.height; y += 28)
      g.fillText(('line ' + y + ' frame ' + n + ' ').repeat(8), (n * 3) % 200 - 200, y);
    g.fillStyle = '#7ec'; g.fillRect((n * 11) % c.width, c.height / 3, 160, 160); n++;
  }, 1000 / video.frameRate.ideal);
  return c.captureStream(video.frameRate.ideal);
};"""

FIELDS = ["fps", "mbps", "width", "height", "encodeMs", "decodeMs", "bufferMs"]


def median(samples, key):
    values = [s[key] for s in samples if s.get(key) is not None]
    return round(statistics.median(values), 2) if values else ""


def run(browser, url, profile, codec):
    tx, rx = browser.new_page(), browser.new_page()
    try:
        tx.add_init_script(SOURCE)
        suffix = "#relay" if args.relay else ""
        tx.goto(url + suffix)
        rx.goto(url.replace("/send", "/watch") + suffix)
        tx.select_option("#profile", profile)
        tx.select_option("#codec", codec)
        tx.select_option("#optimise", "balanced")
        tx.select_option("#adaptive", "off")
        tx.click("#start")
        try:
            tx.wait_for_selector("#secret", timeout=15000)
        except Exception:
            raise SystemExit("Sender: " + tx.text_content("#status"))
        rx.fill("#code", tx.text_content("#secret"))
        rx.click("#start")
        rx.locator("#stats").filter(has_text="fps").wait_for(timeout=20000)
        rx.wait_for_timeout(args.seconds * 1000)
        sent = tx.evaluate("window.miraSamples")
        got = rx.evaluate("window.miraSamples")
        # Skip the first third while bandwidth estimation ramps up.
        width = int(profile.split(":")[0]) * 16 // 9
        full = next((i + 1 for i, s in enumerate(got) if (s.get("width") or 0) >= width), "")
        sent, got = sent[len(sent) // 3:], got[len(got) // 3:]
        row = {"profile": profile, "requested": codec, "codec": got[-1]["codec"],
               "encoder": sent[-1]["implementation"], "relay": got[-1]["relay"],
               "dropped": got[-1]["dropped"], "secondsToFull": full}
        for key in FIELDS:
            row[key] = median(sent if key == "encodeMs" else got, key)
        return row
    finally:
        tx.close()
        rx.close()


host = subprocess.Popen(["target/release/mira-desktop", "--gateway"],
                        stdout=subprocess.PIPE, text=True)
try:
    url = host.stdout.readline().split()[1]
    with sync_playwright() as p:
        # The fake-media flags expose host candidates, which loopback ICE needs here.
        browser = p.chromium.launch(executable_path=os.getenv("CHROME"),
                                    args=["--use-fake-ui-for-media-stream",
                                          "--use-fake-device-for-media-stream"])
        rows = []
        for profile in args.profiles.split(","):
            for codec in args.codecs.split(","):
                rows.append(run(browser, url, profile, codec))
                print(rows[-1], flush=True)
        browser.close()
    with open(args.out, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
finally:
    host.terminate()
    host.wait()
