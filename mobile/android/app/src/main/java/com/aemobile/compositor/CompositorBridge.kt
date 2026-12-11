package com.aemobile.compositor

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

class CompositorBridge(private val activity: Activity) {
    companion object {
        init {
            System.loadLibrary("aecompositor_native")
        }
    }

    private var activeExporter: NativeMp4Exporter? = null

    external fun nativeEngineInfo(): String
    external fun nativeEvalWiggle(timeSec: Double, freq: Double, amp: Double, seed: Int): Double

    @JavascriptInterface
    fun getEngineInfo(): String = nativeEngineInfo()

    @JavascriptInterface
    fun evalDeterministicWiggle(timeSec: Double, freq: Double, amp: Double, seed: Int): Double {
        return nativeEvalWiggle(timeSec, freq, amp, seed)
    }

    @JavascriptInterface
    fun hasNativeExport(): Boolean = true

    @JavascriptInterface
    fun startNativeExport(width: Int, height: Int, fps: Int, hasAudio: Boolean): String {
        return try {
            activeExporter?.abort()
            val exp = NativeMp4Exporter(activity.applicationContext, width, height, fps, hasAudio)
            activeExporter = exp
            JSONObject().apply {
                put("ok", true)
                put("width", exp.width)
                put("height", exp.height)
            }.toString()
        } catch (t: Throwable) {
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    @JavascriptInterface
    fun pushNativeVideoFrame(base64Rgba: String, frameIndex: Int): String {
        return try {
            val exp = activeExporter ?: error("No active native export session")
            val bytes = Base64.decode(base64Rgba, Base64.DEFAULT)
            exp.writeVideoFrame(bytes, frameIndex)
            JSONObject().apply { put("ok", true) }.toString()
        } catch (t: Throwable) {
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    @JavascriptInterface
    fun pushNativeAudioPcm(base64Pcm16: String): String {
        return try {
            val exp = activeExporter ?: error("No active native export session")
            val bytes = Base64.decode(base64Pcm16, Base64.DEFAULT)
            exp.writeAudioPcm16(bytes)
            JSONObject().apply { put("ok", true) }.toString()
        } catch (t: Throwable) {
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    @JavascriptInterface
    fun finishNativeExport(outputName: String): String {
        return try {
            val exp = activeExporter ?: error("No active native export session")
            val out = exp.finish(outputName)
            activeExporter = null
            JSONObject().apply {
                put("ok", true)
                put("uri", out.uriString)
                put("location", out.displayLocation)
                put("sizeBytes", out.sizeBytes)
            }.toString()
        } catch (t: Throwable) {
            activeExporter?.abort()
            activeExporter = null
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: t.javaClass.simpleName)
            }.toString()
        }
    }

    @JavascriptInterface
    fun shareExportedVideo(uriOrPath: String) {
        activity.runOnUiThread {
            runCatching {
                val shareUri = if (uriOrPath.startsWith("content://")) {
                    Uri.parse(uriOrPath)
                } else {
                    FileProvider.getUriForFile(
                        activity,
                        "${activity.packageName}.fileprovider",
                        File(uriOrPath)
                    )
                }
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "video/mp4"
                    putExtra(Intent.EXTRA_STREAM, shareUri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivity(Intent.createChooser(intent, "Share or Play Exported MP4"))
            }
        }
    }

    fun cleanup() {
        activeExporter?.abort()
        activeExporter = null
    }
}
