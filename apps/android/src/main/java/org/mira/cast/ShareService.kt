package org.mira.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.Build
import android.os.IBinder
import android.util.DisplayMetrics
import android.view.Display
import java.net.Inet4Address
import java.net.NetworkInterface
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import org.webrtc.*

private const val SECONDS_PER_SETTING = 25

// Captures the screen with MediaProjection and serves one viewer at a time over WebRTC.
// The capture and foreground-service lifecycle follows the pattern studied in
// ScreenStream (MIT); no code was copied from it.
class ShareService : Service() {
    private var worker: Thread? = null
    private var capturer: ScreenCapturerAndroid? = null
    @Volatile private var running = false
    @Volatile private var setting = Sweep.NORMAL

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        @Suppress("DEPRECATION")
        val consent = intent?.getParcelableExtra<Intent>(EXTRA_CONSENT)
        if (worker != null) return START_NOT_STICKY
        foreground()
        if (consent == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        val open = intent?.getBooleanExtra(EXTRA_OPEN, false) == true
        val plan = when (intent?.getStringExtra(EXTRA_SWEEP)) {
            "each" -> Sweep.each()
            "all" -> Sweep.all()
            else -> null
        }
        setting = Sweep.NORMAL
        worker = thread { cast(consent, open, plan) }
        return START_NOT_STICKY
    }

    private fun foreground() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(
            NotificationChannel("share", "Screen sharing", NotificationManager.IMPORTANCE_LOW))
        val notification = Notification.Builder(this, "share")
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setContentTitle("Mira is sharing this screen")
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(1, notification)
        }
    }

    // Scaled to the setting's long side, with even dimensions.
    private fun size(): Pair<Int, Int> {
        val metrics = DisplayMetrics()
        val displays = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        @Suppress("DEPRECATION")
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        val scale = minOf(1.0, setting.longSide.toDouble() / maxOf(metrics.widthPixels, metrics.heightPixels))
        return (metrics.widthPixels * scale).toInt() / 2 * 2 to (metrics.heightPixels * scale).toInt() / 2 * 2
    }

    override fun onConfigurationChanged(config: Configuration) {
        super.onConfigurationChanged(config)
        val (width, height) = size()
        capturer?.changeCaptureFormat(width, height, setting.fps)
    }

    private fun wifiAddress(): String? = NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback }
        .sortedBy { if (it.name.startsWith("wlan") || it.name.startsWith("ap")) 0 else 1 }
        .flatMap { it.inetAddresses.toList() }
        .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }
        ?.hostAddress

    private fun cast(consent: Intent, open: Boolean, plan: List<Setting>?) {
        var host: PhoneHost? = null
        var egl: EglBase? = null
        var helper: SurfaceTextureHelper? = null
        var factory: PeerConnectionFactory? = null
        var source: VideoSource? = null
        var track: VideoTrack? = null
        var ending = "Stopped"
        try {
            val address = wifiAddress() ?: error("Join a Wi-Fi network first.")
            val code = if (open) Pairing.OPEN_CODE else ByteArray(16)
                .also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            val key = Pairing.key(code)
            host = PhoneHost(address, open, Build.MODEL).also { it.start() }

            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(applicationContext)
                    .createInitializationOptions())
            egl = EglBase.create()
            factory = PeerConnectionFactory.builder()
                .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
                .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
                .createPeerConnectionFactory()
            val screen = ScreenCapturerAndroid(consent, object : MediaProjection.Callback() {
                override fun onStop() {
                    stopSelf()
                }
            })
            capturer = screen
            helper = SurfaceTextureHelper.create("capture", egl.eglBaseContext)
            source = factory.createVideoSource(true)
            screen.initialize(helper, applicationContext, source.capturerObserver)
            val (width, height) = size()
            screen.startCapture(width, height, setting.fps)
            track = factory.createVideoTrack("screen", source)

            val where = "Address: $address" +
                if (open) "\nNo pairing code (testing)" else "\nCode: " + code.chunked(4).joinToString(" ")
            var step = 0
            while (running && (plan == null || step < plan.size)) {
                var label = where
                if (plan != null) {
                    setting = plan[step]
                    val (w, h) = size()
                    screen.changeCaptureFormat(w, h, setting.fps)
                    label += "\nTest ${step + 1} of ${plan.size}: ${setting.longSide} px, ${setting.fps} fps, " +
                        "${setting.mbps} Mbps, ${setting.codec}"
                }
                status = "$label\nWaiting for a viewer…"
                val last = plan != null && step == plan.size - 1
                if (session(factory, track, host, key, label, plan != null, last)) step++
            }
            if (plan != null && step == plan.size) ending = "All ${plan.size} settings tested"

        } catch (_: InterruptedException) {
            // Stop was pressed.
        } catch (e: Exception) {
            ending = "Could not share: ${e.message}"
        } finally {
            host?.close()
            try {
                capturer?.stopCapture()
            } catch (_: InterruptedException) {
            }
            capturer?.dispose()
            capturer = null
            track?.dispose()
            source?.dispose()
            helper?.dispose()
            factory?.dispose()
            egl?.release()
            status = ending
            stopSelf()
        }
    }

    // One invitation and, if someone answers it, one viewer until they leave.
    private fun session(
        factory: PeerConnectionFactory, track: VideoTrack, host: PhoneHost, key: ByteArray, where: String,
        testing: Boolean, last: Boolean
    ): Boolean {
        val gathered = CountDownLatch(1)
        val state = AtomicReference(PeerConnection.PeerConnectionState.NEW)
        val observer = object : PeerConnection.Observer {
            override fun onIceGatheringChange(new: PeerConnection.IceGatheringState) {
                if (new == PeerConnection.IceGatheringState.COMPLETE) gathered.countDown()
            }
            override fun onConnectionChange(new: PeerConnection.PeerConnectionState) {
                state.set(new)
            }
            override fun onSignalingChange(new: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(new: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceCandidate(candidate: IceCandidate) {}
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
            override fun onAddStream(stream: MediaStream) {}
            override fun onRemoveStream(stream: MediaStream) {}
            override fun onDataChannel(channel: DataChannel) {}
            override fun onRenegotiationNeeded() {}
        }
        // The local network only: no STUN or TURN.
        val pc = factory.createPeerConnection(PeerConnection.RTCConfiguration(emptyList()), observer)
            ?: error("WebRTC is unavailable")
        var channel: DataChannel? = null
        var finished = false
        try {
            val sender = pc.addTrack(track, listOf("mira"))
            val data = pc.createDataChannel("mira", DataChannel.Init()).also { channel = it }
            val heard = AtomicLong(0)
            data.registerObserver(object : DataChannel.Observer {
                override fun onBufferedAmountChange(previous: Long) {}
                override fun onStateChange() {}
                override fun onMessage(buffer: DataChannel.Buffer) {
                    // Viewers send statistics every second. Only their arrival matters here.
                    heard.set(System.nanoTime())
                }
            })
            val offer = Result()
            pc.createOffer(offer, MediaConstraints())
            val created = offer.await() ?: error("No offer")
            val description = SessionDescription(created.type, Sweep.preferCodec(created.description, setting.codec))
            val set = Result()
            pc.setLocalDescription(set, description)
            set.await()
            if (!gathered.await(10, TimeUnit.SECONDS)) error("No network route. Check Wi-Fi.")
            host.publish(Pairing.seal(key, "offer", pc.localDescription.description))

            var answer: String? = null
            val deadline = System.nanoTime() + 110_000_000_000L
            while (running && answer == null && System.nanoTime() < deadline) {
                Thread.sleep(300)
                val sealed = host.takeAnswer() ?: continue
                answer = try {
                    Pairing.unseal(key, "answer", sealed)
                } catch (_: Exception) {
                    null // Wrong code.
                }
            }
            host.withdraw()
            val sdp = answer ?: return false
            val applied = Result()
            pc.setRemoteDescription(applied, SessionDescription(SessionDescription.Type.ANSWER, sdp))
            applied.await()
            val parameters = sender.parameters
            parameters.encodings.firstOrNull()?.maxBitrateBps = setting.mbps * 1_000_000
            parameters.encodings.firstOrNull()?.maxFramerate = setting.fps
            parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            sender.setParameters(parameters)

            val started = System.nanoTime()
            var connectedAt = 0L
            var told = false
            while (running) {
                Thread.sleep(500)
                val now = System.nanoTime()
                val current = state.get()
                val last = heard.get()
                val connected = current == PeerConnection.PeerConnectionState.CONNECTED
                if (connected) {
                    status = "$where\nSharing with 1 device"
                    if (connectedAt == 0L) connectedAt = now
                }
                if (testing && !told && data.state() == DataChannel.State.OPEN) {
                    val (w, h) = size()
                    send(data, "{\"t\":\"setting\",\"label\":\"${setting.longSide}-${setting.fps}-" +
                        "${setting.mbps}-${setting.codec}\",\"height\":$h,\"width\":$w,\"fps\":${setting.fps}," +
                        "\"mbps\":${setting.mbps},\"codec\":\"${setting.codec}\"}")
                    told = true
                }
                if (testing && connectedAt != 0L && now - connectedAt > SECONDS_PER_SETTING * 1_000_000_000L) {
                    finished = true
                    break
                }
                if (current == PeerConnection.PeerConnectionState.FAILED ||
                    current == PeerConnection.PeerConnectionState.CLOSED) break
                if (last == 0L && now - started > 30_000_000_000L) break
                if (last != 0L && now - last > 8_000_000_000L) break
            }
        } finally {
            channel?.let {
                // Between test settings stay quiet, so that the viewer reconnects.
                if ((!running || last && finished) && it.state() == DataChannel.State.OPEN) {
                    send(it, "{\"t\":\"bye\"}")
                    try {
                        Thread.sleep(200)
                    } catch (_: InterruptedException) {
                    }
                }
                it.unregisterObserver()
                it.dispose()
            }
            pc.dispose()
        }
        return finished
    }

    private fun send(channel: DataChannel, text: String) {
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray()), false))
    }

    // Waits for one WebRTC description callback.
    private class Result : SdpObserver {
        private val done = CountDownLatch(1)
        @Volatile private var value: SessionDescription? = null
        @Volatile private var failure: String? = null

        fun await(): SessionDescription? {
            check(done.await(10, TimeUnit.SECONDS)) { "WebRTC did not respond" }
            failure?.let { error(it) }
            return value
        }

        override fun onCreateSuccess(description: SessionDescription) {
            value = description
            done.countDown()
        }
        override fun onSetSuccess() = done.countDown()
        override fun onCreateFailure(reason: String) {
            failure = reason
            done.countDown()
        }
        override fun onSetFailure(reason: String) {
            failure = reason
            done.countDown()
        }
    }

    override fun onDestroy() {
        running = false
        worker?.let {
            it.interrupt()
            it.join(3000)
        }
        worker = null
        super.onDestroy()
    }

    companion object {
        const val EXTRA_CONSENT = "consent"
        const val EXTRA_OPEN = "open"
        const val EXTRA_SWEEP = "sweep"
        @Volatile var status = "Not sharing"
    }
}
