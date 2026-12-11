import {
  computeAudioGainAtTime,
  generateSampleSynthWav,
  interleaveStereoToPcm16Bytes,
} from '../engine/audioMixer.ts';
import type { CompositionState, LayerNode, MediaAsset } from '../engine/types.ts';

interface LoadedAudioEntry {
  asset: MediaAsset;
  buffer: AudioBuffer;
  rawBytes: Uint8Array;
  ext: string;
}

interface PlayingVoice {
  layerId: string;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  pannerNode: StereoPannerNode;
  startedCompTime: number;
}

function extractWaveformPeaks(buffer: AudioBuffer, bucketCount = 48): number[] {
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / bucketCount));
  const peaks: number[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const start = i * step;
    const end = Math.min(ch.length, start + step);
    let maxAbs = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(ch[j]);
      if (v > maxAbs) maxAbs = v;
    }
    peaks.push(Math.min(1, maxAbs));
  }
  return peaks;
}

export class WebAudioMixerEngine {
  private ctx: AudioContext | null = null;
  private entries = new Map<string, LoadedAudioEntry>();
  private voices = new Map<string, PlayingVoice>();
  private lastCompTime = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public async importAudioFile(file: File): Promise<MediaAsset> {
    const ctx = this.ensureContext();
    const arrayBuf = await file.arrayBuffer();
    const rawBytes = new Uint8Array(arrayBuf.slice(0));
    const audioBuf = await ctx.decodeAudioData(arrayBuf);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? 'wav';
    const id = `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const asset: MediaAsset = {
      id,
      name: file.name,
      kind: 'audio',
      width: 0,
      height: 0,
      durationSec: audioBuf.duration,
      objectUrl: '',
      waveformPeaks: extractWaveformPeaks(audioBuf),
    };
    this.entries.set(id, { asset, buffer: audioBuf, rawBytes, ext });
    return asset;
  }

  public async createSampleSynthAsset(durationSec = 5.0): Promise<MediaAsset> {
    const ctx = this.ensureContext();
    const wavBytes = generateSampleSynthWav(durationSec, 44100);
    const decoded = await ctx.decodeAudioData(wavBytes.buffer.slice(0));
    const id = `synth-${Date.now().toString(36).slice(-4)}`;
    const asset: MediaAsset = {
      id,
      name: 'SynthBeat_120BPM.wav',
      kind: 'audio',
      width: 0,
      height: 0,
      durationSec: decoded.duration,
      objectUrl: '',
      waveformPeaks: extractWaveformPeaks(decoded),
    };
    this.entries.set(id, { asset, buffer: decoded, rawBytes: wavBytes, ext: 'wav' });
    return asset;
  }

  public stopAll(): void {
    for (const voice of this.voices.values()) {
      try {
        voice.source.stop();
        voice.source.disconnect();
        voice.gainNode.disconnect();
        voice.pannerNode.disconnect();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.voices.clear();
  }

  public syncPlayback(comp: CompositionState, compTimeSec: number, isPlaying: boolean): void {
    if (!isPlaying) {
      if (this.voices.size > 0) this.stopAll();
      this.lastCompTime = compTimeSec;
      return;
    }

    const jumpedOrLooped = compTimeSec + 0.05 < this.lastCompTime || Math.abs(compTimeSec - this.lastCompTime) > 0.25;
    if (jumpedOrLooped) {
      this.stopAll();
    }
    this.lastCompTime = compTimeSec;

    const ctx = this.ensureContext();

    for (const layer of comp.layers) {
      if (layer.kind !== 'audio' || !layer.assetId) continue;
      const entry = this.entries.get(layer.assetId);
      if (!entry) continue;

      const gainVal = computeAudioGainAtTime(layer, compTimeSec);
      const inRange = layer.visible && !(layer.audio?.muted ?? false) && compTimeSec >= layer.inTime && compTimeSec <= layer.outTime;

      const existing = this.voices.get(layer.id);
      if (!inRange) {
        if (existing) {
          try { existing.source.stop(); } catch {}
          this.voices.delete(layer.id);
        }
        continue;
      }

      if (existing) {
        existing.gainNode.gain.setValueAtTime(gainVal, ctx.currentTime);
        existing.pannerNode.pan.setValueAtTime(layer.audio?.pan ?? 0, ctx.currentTime);
        continue;
      }

      const source = ctx.createBufferSource();
      source.buffer = entry.buffer;
      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(gainVal, ctx.currentTime);
      const pannerNode = ctx.createStereoPanner();
      pannerNode.pan.setValueAtTime(layer.audio?.pan ?? 0, ctx.currentTime);

      source.connect(gainNode);
      gainNode.connect(pannerNode);
      pannerNode.connect(ctx.destination);

      const offsetSec = Math.max(0, (compTimeSec - layer.inTime) + (layer.mediaTrimStart ?? 0));
      const remainingSec = Math.max(0.02, layer.outTime - compTimeSec);
      if (offsetSec < entry.buffer.duration) {
        source.start(0, offsetSec, Math.min(remainingSec, entry.buffer.duration - offsetSec));
        this.voices.set(layer.id, {
          layerId: layer.id,
          source,
          gainNode,
          pannerNode,
          startedCompTime: compTimeSec,
        });
      }
    }
  }

  public getExportAudioPayloads(comp: CompositionState): Array<{
    bytes: Uint8Array;
    ext: string;
    layer: LayerNode;
  }> {
    const out: Array<{ bytes: Uint8Array; ext: string; layer: LayerNode }> = [];
    for (const layer of comp.layers) {
      if (layer.kind !== 'audio' || !layer.assetId || !layer.visible || layer.audio?.muted) continue;
      const entry = this.entries.get(layer.assetId);
      if (!entry) continue;
      out.push({
        bytes: entry.rawBytes,
        ext: entry.ext,
        layer,
      });
    }
    return out;
  }

  /**
   * Mixes all active unmuted audio tracks offline into interleaved 44.1kHz stereo PCM16
   * for Android native MediaCodec AAC encoding.
   */
  public async renderMixedPcm16(comp: CompositionState): Promise<Uint8Array | null> {
    const activeLayers = this.getExportAudioPayloads(comp);
    if (activeLayers.length === 0) return null;

    const sampleRate = 44100;
    const totalSamples = Math.max(1, Math.ceil(comp.settings.durationSec * sampleRate));
    const offline = new OfflineAudioContext(2, totalSamples, sampleRate);

    for (const { layer } of activeLayers) {
      const entry = this.entries.get(layer.assetId!);
      if (!entry || !layer.audio) continue;

      const src = offline.createBufferSource();
      src.buffer = entry.buffer;

      const gainNode = offline.createGain();
      const baseGain = Math.max(0, Math.min(2, layer.audio.gainLinear));
      const inT = Math.max(0, layer.inTime);
      const outT = Math.max(inT + 0.05, Math.min(comp.settings.durationSec, layer.outTime));
      const dur = outT - inT;
      const fadeIn = Math.min(dur * 0.5, Math.max(0, layer.audio.fadeInSec));
      const fadeOut = Math.min(dur * 0.5, Math.max(0, layer.audio.fadeOutSec));

      if (fadeIn > 0.005) {
        gainNode.gain.setValueAtTime(0, inT);
        gainNode.gain.linearRampToValueAtTime(baseGain, inT + fadeIn);
      } else {
        gainNode.gain.setValueAtTime(baseGain, inT);
      }

      if (fadeOut > 0.005) {
        gainNode.gain.setValueAtTime(baseGain, outT - fadeOut);
        gainNode.gain.linearRampToValueAtTime(0, outT);
      }

      const panner = offline.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, layer.audio.pan)), inT);

      src.connect(gainNode);
      gainNode.connect(panner);
      panner.connect(offline.destination);

      const trimStart = Math.max(0, layer.mediaTrimStart ?? 0);
      if (trimStart < entry.buffer.duration) {
        src.start(inT, trimStart, Math.min(dur, entry.buffer.duration - trimStart));
      }
    }

    const rendered = await offline.startRendering();
    const left = rendered.getChannelData(0);
    const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
    return interleaveStereoToPcm16Bytes(left, right);
  }

  public disposeAll(): void {
    this.stopAll();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.entries.clear();
  }
}
