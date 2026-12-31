package org.mira.cast

// What the phone sends, and the settings it steps through when testing. No Android
// imports: tests/Phone.java checks it on a PC.

data class Setting(val longSide: Int, val fps: Int, val mbps: Int, val codec: String)

object Sweep {
    val NORMAL = Setting(1280, 30, 4, "H264")
    private val sides = listOf(1280, 854, 1920)
    private val rates = listOf(30, 60)
    private val bitrates = listOf(4, 2, 8)
    private val codecs = listOf("H264", "VP8")

    // One change at a time from NORMAL.
    fun each(): List<Setting> = listOf(NORMAL) +
        sides.drop(1).map { NORMAL.copy(longSide = it) } +
        rates.drop(1).map { NORMAL.copy(fps = it) } +
        bitrates.drop(1).map { NORMAL.copy(mbps = it) } +
        codecs.drop(1).map { NORMAL.copy(codec = it) }

    fun all(): List<Setting> = sides.flatMap { side ->
        rates.flatMap { fps ->
            bitrates.flatMap { mbps -> codecs.map { Setting(side, fps, mbps, it) } }
        }
    }

    // Move one codec to the front of the offer's video list, so the viewer picks it.
    fun preferCodec(sdp: String, codec: String): String {
        val lines = sdp.split("\r\n").toMutableList()
        val video = lines.indexOfFirst { it.startsWith("m=video ") }
        if (video < 0) return sdp
        val rtpmap = Regex("a=rtpmap:(\\d+) " + Regex.escape(codec) + "/.*")
        val wanted = lines.mapNotNull { rtpmap.matchEntire(it)?.groupValues?.get(1) }.toSet()
        val parts = lines[video].split(' ')
        val types = parts.drop(3)
        lines[video] = (parts.take(3) + types.filter { it in wanted } + types.filter { it !in wanted })
            .joinToString(" ")
        return lines.joinToString("\r\n")
    }
}
