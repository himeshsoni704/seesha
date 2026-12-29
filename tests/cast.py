"""Use two Chromium contexts and a test substitute for the Kotlin HTTP bridge."""
import csv
import http.client
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

ip = sys.argv[1]
gateway = ip == "--gateway"
# Add --no-pin after the address to test the open mode with two viewers.
open_mode = "--no-pin" in sys.argv
command = ["target/release/mira-desktop", ip] + (["--no-pin"] if open_mode else [])
process = subprocess.Popen(command, stdout=subprocess.PIPE, text=True)


def forward(route):
    request = route.request
    path = request.url.split("/bridge/")[1]
    assert path in ("offer", "answer", "mode")
    conn = http.client.HTTPConnection(ip, 8787, timeout=4)
    conn.request(request.method, "/" + path, request.post_data, {"X-Mira": "1"})
    response = conn.getresponse()
    route.fulfill(status=response.status, body=response.read())
    conn.close()


try:
    url = process.stdout.readline().split()[1]
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv("CHROME"),
                                    args=["--use-fake-ui-for-media-stream",
                                          "--use-fake-device-for-media-stream",
                                          ])
        tx, rx = browser.new_page(), browser.new_page()
        second = browser.new_page() if open_mode else None
        viewers = [rx] + ([second] if second else [])
        if not gateway:
            found = f"{ip} {'open' if open_mode else 'pin'} testhost"
            for viewer in viewers:
                viewer.add_init_script("""const call = (path, data) => {
                  const req = new XMLHttpRequest();
                  req.open(data ? 'POST' : 'GET', '/bridge/' + path, false);
                  req.send(data || null);
                  return req.status === 200 ? req.responseText : 'error:invitation';
                };
                window.Mira = {
                  discover: () => '%s',
                  mode: () => call('mode'),
                  exchange: (host, data) => call(data ? 'answer' : 'offer', data)
                };""" % found)
                viewer.route("**/bridge/*", forward)
        for page in [tx] + viewers:
            page.on("pageerror", lambda e: print("JS error", e))
            page.goto(url.replace('/send', '/watch') if gateway and page != tx else url)
        if gateway:
            tx.select_option('#profile', '1080:60')
            tx.check('#audio')
            tx.select_option('#adaptive', 'predict')
        tx.click("#start")
        try:
            if open_mode:
                tx.locator('#status').filter(has_text='Open for connections').wait_for(timeout=15000)
                assert tx.is_visible('#openwarn') and not tx.is_visible('#secret')
                rx.get_by_role('button', name='testhost').click()
            else:
                tx.wait_for_selector("#secret", timeout=15000)
                code = tx.text_content("#secret")
                if not gateway:
                    rx.fill("#host", ip)
                rx.fill("#code", "0" * 32)
                rx.click("#start")
                rx.get_by_text("Pairing failed", exact=False).wait_for()
                rx.fill("#code", code)
                rx.click("#start")
            for _ in range(100):
                if rx.evaluate("document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames > 5"):
                    break
                rx.wait_for_timeout(200)
            else:
                for page in (tx, rx):
                    print(page.evaluate("""() => current && [current.pc.iceConnectionState, current.pc.iceGatheringState]"""))
                raise AssertionError("No decoded video")
            print(rx.evaluate("""async () => {
                const stats = await current.pc.getStats();
                const report = [...stats.values()].find(r => r.type === 'inbound-rtp' && r.kind === 'video');
                return [stats.get(report.codecId).mimeType, report.framesDecoded,
                        report.frameWidth, report.frameHeight];
            }"""))
            if gateway:
                rx.locator('#sound').click()
                assert rx.evaluate("""async () => [...(await current.pc.getStats()).values()].some(
                    r => r.type === 'inbound-rtp' && r.kind === 'audio' && r.bytesReceived > 0)""")
            if second:
                second.click('#start')
                second.locator('#stats').filter(has_text='fps').wait_for(timeout=20000)
                tx.locator('#status').filter(has_text='2 devices').wait_for(timeout=10000)
            tx.locator('#status').filter(has_text='Sharing with').wait_for()
            tx.fill('#text', 'hello from the desktop')
            tx.click('#send')
            rx.locator('#received').filter(has_text='hello from the desktop').wait_for()
            rx.fill('#text', 'hello from the phone')
            rx.click('#send')
            tx.locator('#received').filter(has_text='hello from the phone').wait_for()
            tx.locator('#stats').filter(has_text='Mbps').wait_for(timeout=10000)
            print(tx.text_content('#stats'))
            if open_mode:
                # Cut one link without a goodbye. That viewer must reconnect by itself.
                tx.evaluate("[...current.peers][0].pc.close()")
                rx.locator('#status').filter(has_text='Reconnecting').wait_for(timeout=15000)
                rx.locator('#status').filter(has_text='Connected').wait_for(timeout=30000)
            with tx.expect_download() as download:
                tx.click('#report')
            with open(download.value.path()) as report:
                assert report.readline().startswith('seconds,device,') and report.readline()
            if not gateway:
                tx.wait_for_timeout(4000)
            tx.click("#stop")
            assert tx.evaluate("current === null && !document.querySelector('#secret').textContent")
            # The goodbye message ends each viewer without a reconnect loop.
            for viewer in viewers:
                viewer.locator('#status').filter(has_text='stopped sharing').wait_for(timeout=10000)
            if not gateway:
                tx.locator('#saved').filter(has_text='reports/').wait_for(timeout=10000)
                saved = tx.text_content('#saved').split()[-1]
                with open(saved) as report:
                    rows = list(csv.DictReader(report))
                assert any(row['rxWidth'] for row in rows), "receiver statistics missing"
            assert rx.evaluate("!document.querySelector('video').srcObject")
        finally:
            print("Host:", tx.text_content("#status"), "Viewer:", rx.text_content("#status"))
            browser.close()
finally:
    process.terminate()
    process.wait()
