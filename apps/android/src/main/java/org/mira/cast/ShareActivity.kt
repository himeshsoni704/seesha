package org.mira.cast

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView

// Controls for sharing this phone's screen. The work happens in ShareService.
class ShareActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var noCode: CheckBox

    private val refresh = object : Runnable {
        override fun run() {
            status.text = ShareService.status
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        status = TextView(this).apply { textSize = 20f }
        noCode = CheckBox(this).apply {
            text = "No pairing code (testing only: anyone on this Wi-Fi can watch)"
        }
        val start = Button(this).apply {
            text = "Share screen"
            setOnClickListener {
                val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                startActivityForResult(manager.createScreenCaptureIntent(), 1)
            }
        }
        val stop = Button(this).apply {
            text = "Stop"
            setOnClickListener { stopService(Intent(this@ShareActivity, ShareService::class.java)) }
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 96, 48, 48)
            addView(status)
            addView(noCode)
            addView(start)
            addView(stop)
        })
    }

    @Deprecated("The platform callback is enough here")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (request != 1 || result != RESULT_OK || data == null) return
        startForegroundService(Intent(this, ShareService::class.java)
            .putExtra(ShareService.EXTRA_CONSENT, data)
            .putExtra(ShareService.EXTRA_OPEN, noCode.isChecked))
    }

    override fun onStart() {
        super.onStart()
        handler.post(refresh)
    }

    override fun onStop() {
        handler.removeCallbacks(refresh)
        super.onStop()
    }
}
