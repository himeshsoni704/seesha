# Seesha explained: what was built, how to test it, and what to try next

## 1. The three ways to cast

```text
 A. Browser sender (existing)      B. Linux native sender (new)     C. Phone sender (new)

 Desktop Chrome                    Linux desktop                   Android screen
       |                                 |                               |
 getDisplayMedia                   PipeWire portal / X11            MediaProjection
       |                                 |                               |
 Browser encoder                   GStreamer encoder                Android WebRTC encoder
       |                                 |                               |
       +------------- WebRTC, offer and answer sealed with the pairing code -------------+
                                         |                               |
                                  Android receiver                Android receiver, or a
                                                                  laptop via --view
```

One protocol, three senders. The receivers did not need a new one.

## 2. Linux native sender

`apps/linux-sender/sender.py`

```text
 ximagesrc / pipewiresrc
          |
          v
 scale to 540p, 720p or 1080p
          |
          v
 queue that drops old frames
          |
          v
 H.264 (VA-API, NVENC or x264) or VP8
          |
          v
 webrtcbin  ---- sealed offer ---->  mira-desktop  <---- sealed answer ----  receiver
```

Checked: Chrome decodes 720p H.264 and VP8 from a test pattern, and H.264 from a virtual X11 display.
Not checked: the Wayland portal, any hardware encoder, a real phone.
Missing: audio, more than one viewer, and **congestion control**. The bitrate is fixed, so use it on a good LAN.

What to learn from it: capture, encoding and signalling can be swapped separately.

## 3. Phone sender

`ShareService.kt` (capture and WebRTC) and `PhoneHost.kt` (signalling and discovery)

```text
 Permission dialog
        |
 Foreground service
        |
 MediaProjection -> WebRTC encoder -> viewer
        |
 PhoneHost: TCP 8787 (offer and answer), UDP 8787 (discovery)
```

The phone takes the desktop host's role, so a second phone finds it under "Find desktops".
One viewer at a time, video only, 3 Mbps, at most 1280 pixels on the long side.
The build and `PhoneHost` are checked in CI. **Screen capture itself has never run on a device.**

The lifecycle follows what [ScreenStream](https://github.com/dkrivoruchko/ScreenStream) does. No code was copied.

## 4. The quiet-screen fix

```text
 still screen -> almost nothing sent -> bandwidth estimate may sink -> predictor sees trouble -> quality drops
```

With made-up inputs, the old model scored a still screen above 0.9 (it acts above 0.7).
Now, when the sender uses under half the target **and** under 70% of the estimate, the estimate is ignored.
A link that is being filled still counts, and so do delay and loss.

This is not new. WebRTC's own [application-limited detector](https://webrtc.googlesource.com/src/+/HEAD/modules/congestion_controller/goog_cc/alr_detector.h)
does the same kind of thing and probes for bandwidth, so real Chrome may hit this less often than the model test suggests.
Your reports will tell.

## 5. The two projects you pointed to

### PCHome ([colgecen/PCHome](https://github.com/colgecen/PCHome), MIT)

```text
 PipeWire / KWin / X11 -> FFmpeg H.264 -> webrtc-rs -> Android -> touch and keys back via /dev/uinput
```

What to learn from it: probing `ffmpeg -encoders` and falling back from VA-API or NVENC to software,
and remote input. Remote input needs its own permission and pairing design before Seesha adds it.

### OpenStream ([gtkacz/openstream](https://github.com/gtkacz/openstream), MIT)

```text
 capture -> FFmpeg, one encoder per preset in use -> iroh QUIC -> FFmpeg decode -> wgpu
```

What to learn from it: viewers who want the same preset share one encoder, and full queues drop old frames.
Seesha currently encodes once per viewer.

## 6. Research: what could be built or adapted

| Idea | Existing work | What Seesha could try | Effort |
| --- | --- | --- | --- |
| Share encoders between similar viewers | OpenStream presets | `tee` after each encoder in the native sender | Small |
| Sharpen a still screen | Selkies paint-over | One high-quality frame after the picture settles (native sender) | Small |
| Encode only what changed well | [Dirty rectangles from the compositor](https://fluendo.com/blog/guided-encoder-search-optimization-for-remote-desktop-streaming/) | Feed damaged regions to the encoder as hints | Large |
| Screen content coding tools | [SVT-AV1 experiment](https://fluendo.com/blog/screen-content-coding/) | Compare AV1 screen tools with H.264 on text | Medium |
| Choose resend or redundancy by deadline | [Hairpin, NSDI 2024](https://www.usenix.org/conference/nsdi24/presentation/meng) | Only after reports show loss causing freezes | Large |
| Size every frame to the network | [Salsify](https://www.usenix.org/node/211252) | Needs control of codec and transport. Read, do not build yet | Very large |

None of these is a claim of originality. This was a short search, not a literature review.

A question worth owning: **for screen text on a home Wi-Fi network, which settings keep it readable soonest after it changes?**
Measure time from a change on the sender to a sharp picture on the receiver, for each sender and codec.

## 7. What to do in order

| Priority | Task | Who |
| --- | --- | --- |
| 1 | Run TESTING.md sections 8 to 10 and push `reports/` | You |
| 2 | Add congestion control to the native sender | Next code step |
| 3 | Test the Wayland portal and a hardware encoder | You, then fix |
| 4 | Shared encoders for several viewers | Code |
| Later | iroh with native receivers; MediaMTX only for many viewers | |
