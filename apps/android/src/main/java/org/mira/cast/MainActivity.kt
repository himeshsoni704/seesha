package org.mira.cast

import android.app.Activity
import android.os.Bundle
import android.webkit.*
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL

private const val ORIGIN = "https://mira.invalid/"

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
        }
        screen.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse {
                val (type, file) = when (req.url.toString()) {
                    ORIGIN -> "text/html" to "index.html"
                    ORIGIN + "cast.js" -> "text/javascript" to "cast.js"
                    ORIGIN + "quality.js" -> "text/javascript" to "quality.js"
                    else -> return WebResourceResponse("text/plain", "UTF-8", null)
                }
                return WebResourceResponse(type, "UTF-8", assets.open(file))
            }
        }
        screen.addJavascriptInterface(Signaling(), "Mira")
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
class Signaling {
    @JavascriptInterface
    fun exchange(host: String, answer: String): String {
        try {
            val parts = host.split('.').map { it.toInt() }
            require(parts.size == 4 && parts.joinToString(".") == host && parts.all { it in 0..255 })
            val (a, b) = parts
            require(a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168)
            require(answer.length <= 65536)
        } catch (_: Exception) {
            return "error:address"
        }
        return try {
            val path = if (answer.isEmpty()) "offer" else "answer"
            val connection = URL("http://$host:8787/$path").openConnection(Proxy.NO_PROXY) as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 3000
                connection.readTimeout = 3000
                connection.useCaches = false
                connection.setRequestProperty("X-Mira", "1")
                if (answer.isNotEmpty()) {
                    connection.doOutput = true
                    connection.setFixedLengthStreamingMode(answer.length)
                    connection.outputStream.use { it.write(answer.toByteArray()) }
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
}
