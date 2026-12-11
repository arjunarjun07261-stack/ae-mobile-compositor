package com.aemobile.compositor

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer

data class ExportOutput(
    val uriString: String,
    val displayLocation: String,
    val sizeBytes: Long
)

private data class QueuedEncodedSample(
    val isVideo: Boolean,
    val data: ByteBuffer,
    val info: MediaCodec.BufferInfo
)

/**
 * Hardware-accelerated native Android MP4 exporter using MediaCodec (H.264 + AAC) and MediaMuxer.
 */
class NativeMp4Exporter(
    private val context: Context,
    rawWidth: Int,
    rawHeight: Int,
    private val fps: Int,
    private val hasAudio: Boolean
) {
    val width: Int = (rawWidth and -2).coerceAtLeast(64)
    val height: Int = (rawHeight and -2).coerceAtLeast(64)

    private val tempFile: File = File(context.cacheDir, "ae_native_${System.currentTimeMillis()}.mp4")
    private val muxer: MediaMuxer = MediaMuxer(tempFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

    private val videoEncoder: MediaCodec
    private val eglFeeder: EglSurfaceFeeder
    private var audioEncoder: MediaCodec? = null

    private var videoTrackIndex = -1
    private var audioTrackIndex = -1
    private var muxerStarted = false
    private val pendingSamples = mutableListOf<QueuedEncodedSample>()

    private var audioBytesFed = 0L

    init {
        val videoFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, (width * height * 6).coerceAtLeast(2_000_000))
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        }
        videoEncoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        videoEncoder.configure(videoFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val inputSurface = videoEncoder.createInputSurface()
        videoEncoder.start()
        eglFeeder = EglSurfaceFeeder(inputSurface, width, height)

        if (hasAudio) {
            val audioFormat = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 44100, 2).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, 192_000)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 65536)
            }
            audioEncoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
                configure(audioFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                start()
            }
        }
    }

    @Synchronized
    fun writeVideoFrame(rgbaBytes: ByteArray, frameIndex: Int) {
        val expected = width * height * 4
        require(rgbaBytes.size == expected) {
            "Expected $expected RGBA bytes for ${width}x$height, got ${rgbaBytes.size}"
        }
        val ptsNs = (frameIndex.toLong() * 1_000_000_000L) / fps.toLong()
        eglFeeder.drawRgbaFrame(rgbaBytes, ptsNs)
        drainEncoder(videoEncoder, isVideo = true, endOfStream = false)
    }

    @Synchronized
    fun writeAudioPcm16(pcmBytes: ByteArray) {
        val enc = audioEncoder ?: return
        var offset = 0
        while (offset < pcmBytes.size) {
            val inIdx = enc.dequeueInputBuffer(10_000)
            if (inIdx >= 0) {
                val buf = enc.getInputBuffer(inIdx)!!
                buf.clear()
                val chunkLen = minOf(buf.remaining(), pcmBytes.size - offset)
                buf.put(pcmBytes, offset, chunkLen)
                // 44100 Hz * 2 channels * 2 bytes/sample = 176400 bytes/sec
                val ptsUs = (audioBytesFed * 1_000_000L) / 176_400L
                enc.queueInputBuffer(inIdx, 0, chunkLen, ptsUs, 0)
                offset += chunkLen
                audioBytesFed += chunkLen
            }
            drainEncoder(enc, isVideo = false, endOfStream = false)
        }
    }

    @Synchronized
    fun finish(outputName: String): ExportOutput {
        try {
            videoEncoder.signalEndOfInputStream()
            drainEncoder(videoEncoder, isVideo = true, endOfStream = true)

            audioEncoder?.let { enc ->
                var eosQueued = false
                while (!eosQueued) {
                    val inIdx = enc.dequeueInputBuffer(10_000)
                    if (inIdx >= 0) {
                        val ptsUs = (audioBytesFed * 1_000_000L) / 176_400L
                        enc.queueInputBuffer(inIdx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        eosQueued = true
                    }
                    drainEncoder(enc, isVideo = false, endOfStream = false)
                }
                drainEncoder(enc, isVideo = false, endOfStream = true)
            }

            if (muxerStarted) {
                muxer.stop()
            }
        } finally {
            releaseResources()
        }

        val cleanName = outputName.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "ae_mobile_export" }
        val finalName = if (cleanName.endsWith(".mp4")) cleanName else "$cleanName.mp4"
        val sizeBytes = tempFile.length()
        return persistToDeviceStorage(finalName, sizeBytes)
    }

    @Synchronized
    fun abort() {
        releaseResources()
        tempFile.delete()
    }

    private fun maybeStartMuxer() {
        if (muxerStarted) return
        val readyVideo = videoTrackIndex >= 0
        val readyAudio = !hasAudio || audioTrackIndex >= 0
        if (readyVideo && readyAudio) {
            muxer.start()
            muxerStarted = true
            for (sample in pendingSamples) {
                val track = if (sample.isVideo) videoTrackIndex else audioTrackIndex
                muxer.writeSampleData(track, sample.data, sample.info)
            }
            pendingSamples.clear()
        }
    }

    private fun drainEncoder(encoder: MediaCodec, isVideo: Boolean, endOfStream: Boolean) {
        val info = MediaCodec.BufferInfo()
        var retries = 0
        while (true) {
            val outIdx = encoder.dequeueOutputBuffer(info, if (endOfStream) 10_000 else 0)
            when {
                outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream) break
                    retries += 1
                    if (retries > 500) break
                }
                outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val fmt = encoder.outputFormat
                    if (isVideo) {
                        videoTrackIndex = muxer.addTrack(fmt)
                    } else {
                        audioTrackIndex = muxer.addTrack(fmt)
                    }
                    maybeStartMuxer()
                }
                outIdx >= 0 -> {
                    val outBuf = encoder.getOutputBuffer(outIdx)
                    if (outBuf != null && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && info.size > 0) {
                        outBuf.position(info.offset)
                        outBuf.limit(info.offset + info.size)
                        if (muxerStarted) {
                            val track = if (isVideo) videoTrackIndex else audioTrackIndex
                            muxer.writeSampleData(track, outBuf, info)
                        } else {
                            val copy = ByteBuffer.allocate(info.size)
                            copy.put(outBuf)
                            copy.flip()
                            val infoCopy = MediaCodec.BufferInfo().apply {
                                set(0, info.size, info.presentationTimeUs, info.flags)
                            }
                            pendingSamples.add(QueuedEncodedSample(isVideo, copy, infoCopy))
                        }
                    }
                    encoder.releaseOutputBuffer(outIdx, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        break
                    }
                }
            }
        }
    }

    private fun persistToDeviceStorage(fileName: String, sizeBytes: Long): ExportOutput {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/AEMobileCompositor")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Failed to create MediaStore MP4 entry")

            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(tempFile).use { input ->
                    input.copyTo(out)
                }
            } ?: throw IllegalStateException("Unable to open MediaStore output stream")

            values.clear()
            values.put(MediaStore.Video.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            tempFile.delete()

            return ExportOutput(
                uriString = uri.toString(),
                displayLocation = "Movies/AEMobileCompositor/$fileName",
                sizeBytes = sizeBytes
            )
        }

        val moviesDir = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: context.filesDir
        moviesDir.mkdirs()
        val dest = File(moviesDir, fileName)
        tempFile.copyTo(dest, overwrite = true)
        tempFile.delete()

        return ExportOutput(
            uriString = dest.absolutePath,
            displayLocation = dest.absolutePath,
            sizeBytes = sizeBytes
        )
    }

    private fun releaseResources() {
        runCatching { eglFeeder.release() }
        runCatching { videoEncoder.stop() }
        runCatching { videoEncoder.release() }
        runCatching { audioEncoder?.stop() }
        runCatching { audioEncoder?.release() }
        runCatching { muxer.release() }
    }
}
