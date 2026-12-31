#!/usr/bin/env python3
"""Prototype native Linux sender: GStreamer captures and encodes, webrtcbin sends.

It takes the place of the browser tab, so Mira's receivers work unchanged.

    cargo run --release -p mira-desktop                 # prints http://127.0.0.1:PORT/
    python3 apps/linux-sender/sender.py http://127.0.0.1:PORT/ --source x11

Do not also start a cast from that page: both would publish to the same invitation.
One viewer at a time, video only, fixed bitrate (no congestion control yet).
"""
import argparse
import base64
import datetime
import itertools
import json
import os
import secrets
import sys
import time
import urllib.request

import gi

gi.require_version("Gst", "1.0")
gi.require_version("GstSdp", "1.0")
gi.require_version("GstWebRTC", "1.0")
from gi.repository import Gio, GLib, Gst, GstSdp, GstWebRTC  # noqa: E402
from cryptography.exceptions import InvalidTag  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402

OPEN_CODE = "0" * 32  # matches web/cast.js in --no-pin mode


def seal(key, kind, sdp):
    iv = os.urandom(12)
    return base64.b64encode(iv + AESGCM(key).encrypt(iv, sdp.encode(), f"mira/1/{kind}".encode())).decode()


def unseal(key, kind, data):
    packet = base64.b64decode(data)
    return AESGCM(key).decrypt(packet[:12], packet[12:], f"mira/1/{kind}".encode()).decode()


class Control:
    """The loopback API that the desktop page normally uses."""

    def __init__(self, url):
        if not url.startswith("http://127.0.0.1:"):
            sys.exit("Give the http://127.0.0.1:PORT/ address printed by mira-desktop")
        self.base = url.rstrip("/") + "/"
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def __call__(self, path, body=None):
        request = urllib.request.Request(
            self.base + path, data=None if body is None else body.encode(), headers={"X-Mira": "1"})
        with self.opener.open(request, timeout=4) as response:
            return response.read().decode()


def portal_node():
    """Ask the desktop portal (Wayland) for a screen. Returns (pipewire fd, node id)."""
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    name = bus.get_unique_name()[1:].replace(".", "_")
    portal = ("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
              "org.freedesktop.portal.ScreenCast")

    def request(method, signature, args, options):
        token = "mira" + secrets.token_hex(8)
        options["handle_token"] = GLib.Variant("s", token)
        loop, result = GLib.MainLoop(), []

        def done(*signal):
            result.extend(signal[5].unpack())
            loop.quit()

        path = f"/org/freedesktop/portal/desktop/request/{name}/{token}"
        sub = bus.signal_subscribe(portal[0], "org.freedesktop.portal.Request", "Response", path,
                                   None, Gio.DBusSignalFlags.NONE, done)
        bus.call_sync(*portal, method, GLib.Variant(signature, (*args, options)),
                      None, Gio.DBusCallFlags.NONE, -1, None)
        timeout = GLib.timeout_add_seconds(120, loop.quit)
        loop.run()
        bus.signal_unsubscribe(sub)
        if not result:
            sys.exit("The screen sharing dialog was not answered")
        GLib.source_remove(timeout)
        if result[0] != 0:
            sys.exit("Screen sharing was cancelled or blocked")
        return result[1]

    session = request("CreateSession", "(a{sv})", (),
                      {"session_handle_token": GLib.Variant("s", "mira" + secrets.token_hex(8))})["session_handle"]
    request("SelectSources", "(oa{sv})", (session,),
            {"types": GLib.Variant("u", 1 | 2), "cursor_mode": GLib.Variant("u", 2)})
    node = request("Start", "(osa{sv})", (session, ""), {})["streams"][0][0]
    reply, fds = bus.call_with_unix_fd_list_sync(
        *portal, "OpenPipeWireRemote", GLib.Variant("(oa{sv})", (session, {})),
        None, Gio.DBusCallFlags.NONE, -1, None, None)
    return fds.get(reply.unpack()[0]), node


def source(kind):
    if kind == "test":
        return "videotestsrc is-live=true pattern=ball"
    if kind == "x11":
        return "ximagesrc use-damage=false show-pointer=true"
    fd, node = portal_node()
    return f"pipewiresrc fd={fd} path={node} do-timestamp=true keepalive-time=100"


def encoder(codec, choice, kbps, fps):
    """Return (element description, payloader and RTP caps)."""
    if codec == "vp8":
        return (f"vp8enc deadline=1 cpu-used=8 end-usage=cbr target-bitrate={kbps * 1000} "
                f"keyframe-max-dist={fps * 2} error-resilient=default",
                "rtpvp8pay pt=96 ! application/x-rtp,media=video,encoding-name=VP8,payload=96")
    if choice == "auto":
        # Hardware first. These are untested; --encoder x264enc forces software.
        choice = next((e for e in ("vah264enc", "nvh264enc", "vaapih264enc")
                       if Gst.ElementFactory.find(e)), "x264enc")
    options = {
        "x264enc": f"tune=zerolatency speed-preset=veryfast bitrate={kbps} key-int-max={fps * 2} bframes=0",
        "vah264enc": f"bitrate={kbps} key-int-max={fps * 2} b-frames=0",
        "nvh264enc": f"bitrate={kbps} gop-size={fps * 2} zerolatency=true",
        "vaapih264enc": f"bitrate={kbps} keyframe-period={fps * 2} max-bframes=0",
    }[choice]
    return (f"{choice} {options} ! video/x-h264,profile=constrained-baseline",
            "rtph264pay pt=96 config-interval=-1 aggregate-mode=zero-latency ! "
            "application/x-rtp,media=video,encoding-name=H264,payload=96")


def sweep(kind):
    """Settings to test: one change at a time from a baseline, or every combination."""
    choices = {"height": [720, 540, 1080], "fps": [30, 60], "bitrate": [3000, 1500, 6000],
               "codec": ["h264", "vp8"]}
    if kind == "all":
        return [dict(zip(choices, values)) for values in itertools.product(*choices.values())]
    base = {key: values[0] for key, values in choices.items()}
    return [base] + [{**base, key: value} for key, values in choices.items() for value in values[1:]]


class Sender:
    def __init__(self, args, control):
        self.args, self.control = args, control
        self.rows, self.failed = [], False
        self.plan, self.step = sweep(args.sweep) if args.sweep else None, 0
        self.open = control("mode") == "open"
        code = OPEN_CODE if self.open else secrets.token_hex(16)
        self.key = bytes.fromhex(code)
        if self.open:
            print("Test mode: no pairing code", flush=True)
        else:
            print("Pairing code:", " ".join(code[i:i + 4] for i in range(0, 32, 4)), flush=True)

    def pipeline(self):
        a = self.args
        width = a.height * 16 // 9
        encode, pay = encoder(a.codec, a.encoder, a.bitrate, a.fps)
        self.encoder_name = encode.split()[0]
        text = (f"{self.input} ! videoconvert ! videorate ! videoscale add-borders=true ! "
                f"video/x-raw,format=I420,width={width},height={a.height},framerate={a.fps}/1,"
                "pixel-aspect-ratio=1/1 ! queue max-size-buffers=1 leaky=downstream ! "
                f"{encode} ! {pay} ! webrtcbin name=webrtc bundle-policy=max-bundle")
        return Gst.parse_launch(text)

    def wait(self, ready, seconds, what):
        """Run the GLib loop until ready() is truthy."""
        end = time.monotonic() + seconds
        context = GLib.MainContext.default()
        while time.monotonic() < end:
            while context.iteration(False):
                pass
            value = ready()
            if value:
                return value
            time.sleep(0.02)
        raise TimeoutError(what)

    def session(self):
        """Publish one invitation and stream until that viewer leaves."""
        pipe = self.pipeline()
        webrtc = pipe.get_by_name("webrtc")
        transceiver = webrtc.emit("get-transceiver", 0)
        transceiver.set_property("direction", GstWebRTC.WebRTCRTPTransceiverDirection.SENDONLY)
        transceiver.set_property("do-nack", True)
        pipe.set_state(Gst.State.PLAYING)
        try:
            channel = webrtc.emit("create-data-channel", "mira", None)
            channel.connect("on-message-string", self.message)
            promise = Gst.Promise.new()
            webrtc.emit("create-offer", None, promise)
            promise.wait()
            created = promise.get_reply()  # keep this alive: the offer belongs to it
            offer = created.get_value("offer")
            promise = Gst.Promise.new()
            webrtc.emit("set-local-description", offer, promise)
            promise.wait()
            # The receiver does not take trickled candidates, so wait for all of them.
            self.wait(lambda: webrtc.get_property("ice-gathering-state")
                      == GstWebRTC.WebRTCICEGatheringState.COMPLETE, 10, "no network route")
            sdp = webrtc.get_property("local-description").sdp.as_text()
            self.control("offer", seal(self.key, "offer", sdp))
            print("Waiting for a viewer", flush=True)
            last = [0.0]

            def answer():
                if time.monotonic() - last[0] < 0.35:
                    return None
                last[0] = time.monotonic()
                data = self.control("answer")
                try:
                    return data and unseal(self.key, "answer", data)
                except (InvalidTag, ValueError):
                    return None  # wrong code

            text = self.wait(answer, 110, "invitation expired")
            self.control("stop", "")
            _, message = GstSdp.SDPMessage.new_from_text(text)
            reply = GstWebRTC.WebRTCSessionDescription.new(GstWebRTC.WebRTCSDPType.ANSWER, message)
            promise = Gst.Promise.new()
            webrtc.emit("set-remote-description", reply, promise)
            promise.wait()
            state = lambda: webrtc.get_property("connection-state")
            states = GstWebRTC.WebRTCPeerConnectionState
            self.wait(lambda: state() == states.CONNECTED, 30, "could not connect")
            print("Connected", flush=True)
            # webrtcbin can be slow to notice a vanished browser, but the viewer sends
            # statistics every second, so silence also means it has gone.
            self.heard = started = time.monotonic()
            over = lambda: self.plan and time.monotonic() - started > self.args.seconds
            if self.plan:
                a = self.args
                label = f"{a.height}p{a.fps}-{a.codec}-{a.bitrate}kbps"
                told = []

                def tell():
                    if not told and channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN:
                        channel.emit("send-string", json.dumps({
                            "t": "setting", "label": label, "height": a.height, "fps": a.fps,
                            "mbps": a.bitrate / 1000, "codec": a.codec.upper()}))
                        told.append(True)
            else:
                tell = lambda: None
            self.wait(lambda: tell() or over() or state() in (states.FAILED, states.CLOSED, states.DISCONNECTED)
                      or channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.CLOSED
                      or time.monotonic() - self.heard > 8
                      or self.pipeline_error(pipe), float("inf"), "")
            if self.plan and self.step + 1 == len(self.plan):
                self.goodbye(channel)
            return True
        except KeyboardInterrupt:
            if "channel" in locals():
                self.goodbye(channel)
            raise
        finally:
            pipe.set_state(Gst.State.NULL)
            self.save()

    def goodbye(self, channel):
        if channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN:
            channel.emit("send-string", json.dumps({"t": "bye"}))
            end = time.monotonic() + 0.4
            while time.monotonic() < end:
                GLib.MainContext.default().iteration(False)
                time.sleep(0.02)

    def pipeline_error(self, pipe):
        message = pipe.get_bus().pop_filtered(Gst.MessageType.ERROR)
        if message:
            print("Pipeline error:", message.parse_error()[0].message, file=sys.stderr, flush=True)
            self.failed = True
        return self.failed

    def message(self, _channel, text):
        """Viewer messages are untrusted. Keep only numeric statistics."""
        if len(text) > 20000:
            return
        self.heard = time.monotonic()
        try:
            data = json.loads(text)
            values = data.get("v") if data.get("t") == "stats" else None
        except (ValueError, AttributeError):
            return
        if not isinstance(values, dict) or len(self.rows) >= 3600:
            return
        names = {"width": "rxWidth", "height": "rxHeight", "fps": "rxFps", "mbps": "mbps",
                 "rttMs": "rttMs", "lossPct": "lossPct", "decodeMs": "decodeMs", "bufferMs": "bufferMs",
                 "jitterMs": "jitterMs", "frameJitterMs": "frameJitterMs", "dropped": "dropped",
                 "freezes": "freezes"}
        row = {column: values[name] for name, column in names.items()
               if type(values.get(name)) in (int, float)}
        self.rows.append(row)
        if len(self.rows) % 5 == 1:
            print("Viewer:", row.get("rxWidth"), "x", row.get("rxHeight"), row.get("rxFps"), "fps", flush=True)

    def save(self):
        """Write a report that tools/analyze.py can read."""
        rows, self.rows = self.rows, []
        if len(rows) < 3:
            return
        a = self.args
        fixed = {"device": 1, "profile": f"{a.height}:{a.fps}", "codecRequested": a.codec, "codec": a.codec.upper(),
                 "adaptive": "off", "optimise": "gstreamer", "level": 0, "targetFps": a.fps,
                 "targetHeight": a.height, "targetMbps": a.bitrate / 1000, "implementation": self.encoder_name}
        columns = ["seconds", *fixed, "mbps", "rttMs", "lossPct", "rxWidth", "rxHeight", "rxFps",
                   "decodeMs", "bufferMs", "jitterMs", "frameJitterMs", "dropped", "freezes"]
        lines = [",".join(columns)]
        for second, row in enumerate(rows, 1):
            full = {"seconds": second, **fixed, **row}
            lines.append(",".join(str(full.get(c, "")) for c in columns))
        stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        name = f"{stamp}_{a.height}p{a.fps}_{a.codec}_gstreamer_{a.bitrate}kbps_device1.csv"
        try:
            print("Report saved to", self.control("report/" + name, "\n".join(lines) + "\n"), flush=True)
        except OSError:
            print("Could not save the report", file=sys.stderr)

    def run(self):
        self.input = source(self.args.source)
        while not self.failed:
            if self.plan:
                if self.step >= len(self.plan):
                    print("All", len(self.plan), "settings tested", flush=True)
                    break
                vars(self.args).update(self.plan[self.step])
                print(f"Test {self.step + 1} of {len(self.plan)}: {self.plan[self.step]}", flush=True)
            try:
                if self.session():
                    self.step += 1
                print("Viewer left" if not self.plan else "Setting finished", flush=True)
            except TimeoutError as error:
                print(error, flush=True)
            if self.args.once:
                break
        return 1 if self.failed else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("url", help="http://127.0.0.1:PORT/ printed by mira-desktop")
    parser.add_argument("--source", choices=["wayland", "x11", "test"],
                        default="wayland" if os.getenv("XDG_SESSION_TYPE") == "wayland" else "x11")
    parser.add_argument("--codec", choices=["h264", "vp8"], default="h264")
    parser.add_argument("--encoder", default="auto",
                        choices=["auto", "x264enc", "vah264enc", "nvh264enc", "vaapih264enc"])
    parser.add_argument("--height", type=int, choices=[540, 720, 1080], default=720)
    parser.add_argument("--fps", type=int, choices=[30, 60], default=30)
    parser.add_argument("--bitrate", type=int, default=3000, help="kbps")
    parser.add_argument("--sweep", choices=["each", "all"], help="test settings one after another")
    parser.add_argument("--seconds", type=int, default=25, help="time per setting with --sweep")
    parser.add_argument("--once", action="store_true", help="exit after one viewer")
    args = parser.parse_args()
    Gst.init(None)
    try:
        sys.exit(Sender(args, Control(args.url)).run())
    except KeyboardInterrupt:
        print("Stopped")


if __name__ == "__main__":
    main()
