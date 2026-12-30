package org.mira.cast

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.webkit.*
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.URL

private const val ORIGIN = "https://mira.invalid/"
private val SCRIPTS = setOf("cast.js", "quality.js", "content.js", "model.js", "predictor.js")
private const val PORT = 8787

class MainActivity : Activity() {
    private lateinit var screen: WebView

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        screen = WebView(this)
        screen.keepScreenOn = true
        setContentView(screen)
        screen.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            domStorageEnabled = true // remembers the last desktop address
        }
        screen.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse {
                val (type, file) = when (req.url.toString()) {
                    ORIGIN -> "text/html" to "index.html"
                    else -> {
                        val name = req.url.toString().removePrefix(ORIGIN)
                        if (name !in SCRIPTS) return WebResourceResponse("text/plain", "UTF-8", null)
                        "text/javascript" to name
                    }
                }
                return WebResourceResponse(type, "UTF-8", assets.open(file))
            }
        }
        screen.addJavascriptInterface(Signaling {
            runOnUiThread { startActivity(Intent(this, ShareActivity::class.java)) }
        }, "Mira")
        screen.loadUrl(ORIGIN)
    }

    override fun onStop() {
        screen.evaluateJavascript("window.endCast?.('Disconnected')", null)
        super.onStop()
    }

    override fun onDestroy() {
        screen.destroy()
        super.onDestroy()
    }
}

// WebView dispatches bridge calls on a dedicated thread. Only bundled JS has access.
class Signaling(private val share: () -> Unit = {}) {
    @JavascriptInterface
    fun shareScreen() = share()

    // Returns one "address mode name" line for each desktop that answers a broadcast.
    @JavascriptInterface
    fun discover(): String {
        val found = sortedSetOf<String>()
        try {
            DatagramSocket().use { socket ->
                socket.broadcast = true
                socket.soTimeout = 250
                val query = "MIRA?1".toByteArray()
                val targets = mutableSetOf(InetAddress.getByName("255.255.255.255"))
                for (network in NetworkInterface.getNetworkInterfaces()) {
                    for (address in network.interfaceAddresses) address.broadcast?.let(targets::add)
                }
                for (target in targets) {
                    try {
                        socket.send(DatagramPacket(query, query.size, target, PORT))
                    } catch (_: Exception) {
                        // Some interfaces refuse broadcasts.
                    }
                }
                val deadline = System.nanoTime() + 1_200_000_000L
                while (System.nanoTime() < deadline && found.size < 16) {
                    val packet = DatagramPacket(ByteArray(128), 128)
                    try {
                        socket.receive(packet)
                    } catch (_: SocketTimeoutException) {
                        continue
                    }
                    val reply = String(packet.data, 0, packet.length, Charsets.US_ASCII)
                    val match = REPLY.matchEntire(reply) ?: continue
                    val (host, mode, name) = match.destructured
                    if (isPrivate(host)) found.add("$host $mode $name")
                }
            }
        } catch (_: Exception) {
            // Discovery is a convenience. The address can still be typed.
        }
        return found.joinToString("\n")
    }

    // "open" or "pin", or an error string.
    @JavascriptInterface
    fun mode(host: String): String {
        if (!isPrivate(host)) return "error:address"
        return request(host, "mode", "")
    }

    @JavascriptInterface
    fun exchange(host: String, answer: String): String {
        if (!isPrivate(host) || answer.length > 65536) return "error:address"
        return request(host, if (answer.isEmpty()) "offer" else "answer", answer)
    }

    private fun isPrivate(host: String): Boolean {
        val parts = host.split('.').map { it.toIntOrNull() ?: return false }
        if (parts.size != 4 || parts.joinToString(".") != host || parts.any { it !in 0..255 }) return false
        val (a, b) = parts
        return a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168
    }

    private fun request(host: String, path: String, body: String): String {
        return try {
            val connection = URL("http://$host:$PORT/$path").openConnection(Proxy.NO_PROXY) as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 3000
                connection.readTimeout = 3000
                connection.useCaches = false
                connection.setRequestProperty("X-Mira", "1")
                if (body.isNotEmpty()) {
                    connection.doOutput = true
                    connection.setFixedLengthStreamingMode(body.length)
                    connection.outputStream.use { it.write(body.toByteArray()) }
                }
                if (connection.responseCode != 200) return "error:invitation"
                val size = connection.contentLength
                require(size in 0..65536)
                val payload = ByteArray(size)
                java.io.DataInputStream(connection.inputStream).use { it.readFully(payload) }
                String(payload, Charsets.US_ASCII)
            } finally {
                connection.disconnect()
            }
        } catch (_: Exception) {
            "error:unreachable"
        }
    }

    private companion object {
        val REPLY = Regex("MIRA!1 ([0-9.]{7,15}) (open|pin) ([A-Za-z0-9_-]{1,32})")
    }
}
