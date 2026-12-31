"""Run both "test all settings" modes with a viewer that joins through --view.

    python3 tests/sweep.py <private IP>

CHROME may name the browser. GST_PYTHON names the Python that has GStreamer; the
native part is skipped without it.
"""
import csv
import glob
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

ip = sys.argv[1]
binary = "target/release/mira-desktop"
python = os.getenv("GST_PYTHON", "/usr/bin/python3")
native = subprocess.run([python, "-c", "import gi; gi.require_version('GstWebRTC', '1.0')"],
                        capture_output=True).returncode == 0
before = set(glob.glob("reports/*.csv"))


def new_reports():
    return sorted(set(glob.glob("reports/*.csv")) - before)


def start(*arguments):
    process = subprocess.Popen([binary, *arguments], stdout=subprocess.PIPE, text=True)
    return process, next(w for w in process.stdout.readline().split() if w.startswith("http"))


def clean():
    for path in new_reports():
        os.remove(path)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME"), args=[
        "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    for sender_kind in ["browser"] + (["native"] if native else []):
        host, control = start(ip, "--no-pin")
        view, watch = start("--view", ip)
        sender = None
        try:
            tx, rx = browser.new_page(), browser.new_page()
            errors = []
            for page in (tx, rx):
                page.on("pageerror", lambda e: errors.append(str(e)))
            if sender_kind == "browser":
                tx.goto(control)
                tx.locator("#openwarn").wait_for()
                tx.select_option("#sweep", "each")
                tx.fill("#seconds", "5")
                tx.click("#start")
                tx.locator("#status").filter(has_text="Test 1 of").wait_for(timeout=20000)
            else:
                sender = subprocess.Popen(
                    [python, "apps/linux-sender/sender.py", control, "--source", "test",
                     "--encoder", "x264enc", "--sweep", "each", "--seconds", "6"],
                    stdout=subprocess.DEVNULL)
            rx.wait_for_timeout(2000)
            rx.goto(watch)
            rx.click("#start")
            rx.locator("#status").filter(has_text="The sender stopped").wait_for(timeout=240000)
            rx.wait_for_timeout(1500)
            assert not errors, errors
            if sender_kind == "browser":
                status = tx.text_content("#status")
                total = int(status.split()[1])
                reports = new_reports()
                print(status, "->", len(reports), "reports")
                assert total >= 12 and len(reports) == total, (total, reports)
                codecs = set()
                for path in reports:
                    with open(path) as f:
                        rows = list(csv.DictReader(f))
                    assert any(r["rxWidth"] for r in rows), path
                    codecs.add(rows[-1]["codec"])
                assert {"H264", "VP8"} <= codecs or "VP8" in codecs, codecs
            else:
                assert sender.wait(timeout=30) == 0
                viewer = [r for r in new_reports() if "_viewer_" in r]
                own = [r for r in new_reports() if "_gstreamer_" in r]
                print("Native sweep ->", len(own), "sender and", len(viewer), "viewer reports")
                assert len(own) == 7 and len(viewer) == 7, new_reports()
            tx.close()
            rx.close()
        finally:
            clean()
            for process in (sender, view, host):
                if process and process.poll() is None:
                    process.terminate()
                    process.wait()
    browser.close()
if not native:
    print("Native sender sweep skipped: no GStreamer")
