"""Use two Chromium contexts and a test substitute for the Kotlin HTTP bridge."""
import http.client
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

ip = sys.argv[1]
gateway = ip == "--gateway"
process = subprocess.Popen(["target/release/mira-desktop", ip], stdout=subprocess.PIPE, text=True)


def forward(route):
    request = route.request
    path = request.url.split("/bridge/")[1]
    assert path in ("offer", "answer")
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
        if not gateway:
            rx.add_init_script("""window.Mira = { exchange(host, data) {
              const req = new XMLHttpRequest();
              req.open(data ? 'POST' : 'GET', '/bridge/' + (data ? 'answer' : 'offer'), false);
              req.send(data || null);
              return req.status === 200 ? req.responseText : 'error';
            }};""")
            rx.route("**/bridge/*", forward)
        for page in (tx, rx):
            page.on("pageerror", lambda e: print("JS error", e))
            page.goto(url.replace('/send', '/watch') if gateway and page == rx else url)
        if gateway:
            tx.select_option('#profile', '1080:60')
            tx.check('#audio')
        tx.click("#start")
        try:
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
            assert tx.text_content("#status") == "Sharing screen"
            tx.locator('#stats').filter(has_text='Mbps').wait_for(timeout=10000)
            print(tx.text_content('#stats'))
            with tx.expect_download() as download:
                tx.click('#report')
            with open(download.value.path()) as report:
                assert report.readline().startswith('seconds,codec,') and report.readline()
            tx.click("#stop")
            assert tx.evaluate("current === null && !document.querySelector('#secret').textContent")
            rx.click("#stop")
            assert rx.evaluate("!document.querySelector('video').srcObject")
        finally:
            print("Host:", tx.text_content("#status"), "Viewer:", rx.text_content("#status"))
            browser.close()
finally:
    process.terminate()
    process.wait()
