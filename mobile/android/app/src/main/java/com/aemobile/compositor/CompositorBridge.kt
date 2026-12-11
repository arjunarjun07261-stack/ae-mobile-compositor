package com.aemobile.compositor

import android.webkit.JavascriptInterface

class CompositorBridge {
    companion object {
        init {
            System.loadLibrary("aecompositor_native")
        }
    }

    external fun nativeEngineInfo(): String
    external fun nativeEvalWiggle(timeSec: Double, freq: Double, amp: Double, seed: Int): Double

    @JavascriptInterface
    fun getEngineInfo(): String = nativeEngineInfo()

    @JavascriptInterface
    fun evalDeterministicWiggle(timeSec: Double, freq: Double, amp: Double, seed: Int): Double {
        return nativeEvalWiggle(timeSec, freq, amp, seed)
    }
}
