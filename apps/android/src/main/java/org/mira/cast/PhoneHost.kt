package org.mira.cast

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Base64
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread

// The same sealed exchange and discovery reply as the desktop host, so that existing
// viewers can connect to a phone. No Android imports: tests/Phone.java runs it on a PC.

object Pairing {
    val OPEN_CODE = "0".repeat(32)

    fun key(code: String) = ByteArray(16) { code.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    fun seal(key: ByteArray, type: String, text: String): String {
        val iv = ByteArray(12).also { java.security.SecureRandom().nextBytes(it) }
        val sealed = cipher(Cipher.ENCRYPT_MODE, key, iv, type).doFinal(text.toByteArray())
        return Base64.getEncoder().encodeToString(iv + sealed)
    }

    // Throws when the code is wrong or the message was changed.
    fun unseal(key: ByteArray, type: String, data: String): String {
        val packet = Base64.getDecoder().decode(data)
        val cipher = cipher(Cipher.DECRYPT_MODE, key, packet.copyOfRange(0, 12), type)
        return String(cipher.doFinal(packet, 12, packet.size - 12))
    }

    private fun cipher(mode: Int, key: ByteArray, iv: ByteArray, type: String) =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            updateAAD("mira/1/$type".toByteArray())
        }
}

class PhoneHost(private val address: String, private val open: Boolean, name: String) : AutoCloseable {
    private val label = name.filter { it.isLetterOrDigit() && it.code < 128 || it in "_-" }
        .take(32).ifEmpty { "phone" }
    private val server = ServerSocket()
    private var discovery: DatagramSocket? = null
    private val workers = Executors.newFixedThreadPool(4)
    private var offer = ""
    private var expires = 0L
    private val answers = ArrayDeque<String>()

    fun start() {
        server.reuseAddress = true
        server.bind(InetSocketAddress(InetAddress.getByName(address), PORT))
        thread(isDaemon = true) {
            while (!server.isClosed) {
                try {
                    val socket = server.accept()
                    workers.execute { serve(socket) }
                } catch (_: Exception) {
                    // Closed, or one bad connection.
                }
            }
        }
        try {
            // Broadcasts arrive only on a wildcard socket.
            discovery = DatagramSocket(PORT).also { socket -> thread(isDaemon = true) { announce(socket) } }
        } catch (_: Exception) {
            // Discovery is a convenience. The address can still be typed.
        }
    }

    @Synchronized fun publish(sealed: String) {
        offer = sealed
        answers.clear()
        expires = System.nanoTime() + 120_000_000_000L
    }

    @Synchronized fun takeAnswer(): String? = answers.removeFirstOrNull()

    @Synchronized fun withdraw() {
        offer = ""
        answers.clear()
    }

    @Synchronized private fun handle(method: String, path: String, body: String): String? {
        if (offer.isNotEmpty() && System.nanoTime() > expires) withdraw()
        return when {
            method == "GET" && path == "/mode" -> if (open) "open" else "pin"
            method == "GET" && path == "/offer" -> offer.ifEmpty { null }
            method == "POST" && path == "/answer" && offer.isNotEmpty() && answers.size < 8 &&
                SEALED.matches(body) -> {
                answers.add(body)
                ""
            }
            else -> null
        }
    }

    private fun serve(socket: Socket) {
        try {
            socket.use {
                if (!local(it.inetAddress)) return
                it.soTimeout = 3000
                val deadline = System.nanoTime() + 4_000_000_000L
                val input = it.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) {
                    val byte = input.read()
                    if (byte < 0 || head.length > 8192 || System.nanoTime() > deadline) return
                    head.append(byte.toChar())
                }
                val lines = head.toString().split("\r\n")
                val first = lines[0].split(' ')
                if (first.size != 3) return
                val headers = lines.drop(1).filter { line -> ':' in line }.associate { line ->
                    line.substringBefore(':').lowercase() to line.substringAfter(':').trim()
                }
                // A custom header stops ordinary web pages from reaching these calls.
                if (headers["x-mira"] != "1") return
                val length = headers["content-length"]?.toIntOrNull() ?: 0
                if (length !in 0..65536) return
                val body = ByteArray(length)
                var have = 0
                while (have < length) {
                    val n = input.read(body, have, length - have)
                    if (n < 0 || System.nanoTime() > deadline) return
                    have += n
                }
                val out = handle(first[0], first[1], String(body, Charsets.US_ASCII))
                val status = if (out == null) "404 Not Found" else "200 OK"
                val payload = (out ?: "").toByteArray()
                it.getOutputStream().apply {
                    write(("HTTP/1.1 $status\r\nContent-Type: text/plain\r\nContent-Length: ${payload.size}" +
                        "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").toByteArray())
                    write(payload)
                    flush()
                }
            }
        } catch (_: Exception) {
            // A broken request only affects itself.
        }
    }

    private fun announce(socket: DatagramSocket) {
        while (!socket.isClosed) {
            try {
                val packet = DatagramPacket(ByteArray(64), 64)
                socket.receive(packet)
                if (String(packet.data, 0, packet.length) != "MIRA?1" || !local(packet.address)) continue
                val reply = "MIRA!1 $address ${if (open) "open" else "pin"} $label".toByteArray()
                socket.send(DatagramPacket(reply, reply.size, packet.socketAddress))
            } catch (_: Exception) {
                // Closed, or one bad packet.
            }
        }
    }

    // Private addresses only. The phone's own address counts, for tests.
    private fun local(peer: InetAddress) = peer.isSiteLocalAddress

    override fun close() {
        server.close()
        discovery?.close()
        workers.shutdownNow()
    }

    private companion object {
        const val PORT = 8787
        val SEALED = Regex("[A-Za-z0-9+/=]{32,65536}")
    }
}
