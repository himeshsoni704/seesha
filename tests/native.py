"""Linux sender -> Chromium viewer, through the real desktop host.

    python3 tests/native.py <private IP> [--source x11] [--codec vp8]

The page opens the viewer through `mira-desktop --view`, which is also the path a
laptop uses to watch a phone. CHROME may name a browser that decodes H.264.
"""
import csv
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

ip = sys.argv[1]
options = sys.argv[2:]
binary = "target/release/mira-desktop"
host = subprocess.Popen([binary, ip], stdout=subprocess.PIPE, text=True)
view = sender = None
try:
    control = host.stdout.readline().split()[1]
    view = subprocess.Popen([binary, "--view", ip], stdout=subprocess.PIPE, text=True)
    page_url = view.stdout.readline().split()[1]
    python = os.getenv("GST_PYTHON", "/usr/bin/python3")
    sender = subprocess.Popen([python, "apps/linux-sender/sender.py", control, "--once", *options],
                              stdout=subprocess.PIPE, text=True)
    code = sender.stdout.readline().split(":", 1)[1].strip()
    assert sender.stdout.readline().startswith("Waiting")
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv("CHROME"))
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(page_url)
        page.fill("#code", code)
        page.click("#start")
        page.locator("#status").filter(has_text="Connected").wait_for(timeout=30000)
        page.wait_for_timeout(8000)
        result = page.evaluate("""async () => {
            const stats = await current.pc.getStats();
            const r = [...stats.values()].find(r => r.type === 'inbound-rtp' && r.kind === 'video');
            return [stats.get(r.codecId).mimeType, r.framesDecoded, r.frameWidth, r.frameHeight];
        }""")
        print("Viewer decoded:", result)
        assert result[1] > 100 and result[3] == 720, result
        assert not errors, errors
        browser.close()  # the sender must notice that the viewer left
    out = sender.communicate(timeout=40)[0]
    print(out)
    assert sender.returncode == 0 and "Report saved to " in out, out
    saved = out.split("Report saved to ")[1].split()[0]
    with open(saved) as report:
        rows = list(csv.DictReader(report))
    assert any(r["rxWidth"] == "1280" for r in rows), "no receiver statistics"
    os.remove(saved)
finally:
    for process in (sender, view, host):
        if process and process.poll() is None:
            process.terminate()
            process.wait()
