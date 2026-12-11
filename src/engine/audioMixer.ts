import type { LayerNode } from './types.ts';

export interface AudioTrackExportSpec {
  filePath: string;
  inTime: number;
  outTime: number;
  trimStartSec: number;
  gainLinear: number;
  pan: number;
  fadeInSec: number;
  fadeOutSec: number;
}

/**
 * Evaluates linear gain + fade-in/out envelope for an audio layer at compTimeSec.
 */
export function computeAudioGainAtTime(layer: LayerNode, compTimeSec: number): number {
  const audio = layer.audio;
  if (!audio || audio.muted || !layer.visible) return 0;
  if (compTimeSec < layer.inTime || compTimeSec > layer.outTime) return 0;

  const dur = Math.max(0.01, layer.outTime - layer.inTime);
  const localT = compTimeSec - layer.inTime;
  let env = 1.0;

  if (audio.fadeInSec > 0.005 && localT < audio.fadeInSec) {
    env *= Math.max(0, Math.min(1, localT / audio.fadeInSec));
  }
  if (audio.fadeOutSec > 0.005 && localT > dur - audio.fadeOutSec) {
    env *= Math.max(0, Math.min(1, (dur - localT) / audio.fadeOutSec));
  }

  return Math.max(0, Math.min(2, audio.gainLinear)) * env;
}

/**
 * Computes left/right stereo balance multipliers for pan in [-1, 1].
 */
export function computeStereoPanGains(pan: number, gainLinear: number): { left: number; right: number } {
  const p = Math.max(-1, Math.min(1, pan));
  const g = Math.max(0, Math.min(2, gainLinear));
  return {
    left: g * (1 - Math.max(0, p)),
    right: g * (1 + Math.min(0, p)),
  };
}

/**
 * Builds an FFmpeg -filter_complex string that trims, fades, pans, delays,
 * and mixes N audio inputs (inputs 1..N; input 0 is rawvideo) into [aout].
 */
export function buildAudioFilterComplex(
  tracks: AudioTrackExportSpec[],
  compDurationSec: number
): string {
  if (tracks.length === 0) return '';

  const chains: string[] = [];
  const labels: string[] = [];
  const totalDur = Math.max(0.1, compDurationSec).toFixed(3);

  tracks.forEach((t, idx) => {
    const inputIdx = idx + 1;
    const trimStart = Math.max(0, t.trimStartSec);
    const clipDur = Math.max(0.05, t.outTime - t.inTime);
    const delayMs = Math.max(0, Math.round(t.inTime * 1000));
    const { left, right } = computeStereoPanGains(t.pan, t.gainLinear);

    const steps = [
      `atrim=start=${trimStart.toFixed(3)}:duration=${clipDur.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
      'aformat=sample_rates=48000:channel_layouts=stereo',
    ];

    if (t.fadeInSec > 0.01) {
      const d = Math.min(t.fadeInSec, clipDur).toFixed(3);
      steps.push(`afade=t=in:st=0:d=${d}`);
    }
    if (t.fadeOutSec > 0.01) {
      const d = Math.min(t.fadeOutSec, clipDur);
      const st = Math.max(0, clipDur - d).toFixed(3);
      steps.push(`afade=t=out:st=${st}:d=${d.toFixed(3)}`);
    }

    steps.push(`pan=stereo|c0=${left.toFixed(3)}*c0|c1=${right.toFixed(3)}*c1`);
    if (delayMs > 0) {
      steps.push(`adelay=${delayMs}|${delayMs}`);
    }

    const label = `[a${idx}]`;
    chains.push(`[${inputIdx}:a]${steps.join(',')}${label}`);
    labels.push(label);
  });

  if (labels.length === 1) {
    chains.push(`${labels[0]}apad=whole_dur=${totalDur}[aout]`);
  } else {
    chains.push(
      `${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0,apad=whole_dur=${totalDur}[aout]`
    );
  }

  return chains.join(';');
}

/**
 * Generates a mono 16-bit PCM WAV synth beat (120 BPM kick + arpeggio) in pure TypeScript
 * so users can test live audio playback, waveforms, and FFmpeg MP4 muxing in 1 tap.
 */
export function generateSampleSynthWav(durationSec = 5.0, sampleRate = 44100): Uint8Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const notes = [220, 261.63, 329.63, 392.0, 440.0, 392.0, 329.63, 293.66];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPhase = (t * 2) % 1; // 120 BPM
    const kickEnv = Math.exp(-beatPhase * 12);
    const kickFreq = 52 + 120 * Math.exp(-beatPhase * 24);
    const kick = Math.sin(2 * Math.PI * kickFreq * beatPhase) * kickEnv * 0.52;

    const stepIdx = Math.floor(t * 4) % notes.length;
    const stepPhase = (t * 4) % 1;
    const arpEnv = Math.exp(-stepPhase * 5.5);
    const arp = Math.sin(2 * Math.PI * notes[stepIdx] * t) * arpEnv * 0.28;

    const sample = Math.max(-0.98, Math.min(0.98, kick + arp));
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return new Uint8Array(buf);
}

/**
 * Interleaves left and right [-1, 1] float channels into little-endian 16-bit PCM bytes
 * expected by Android MediaCodec AAC encoder.
 */
export function interleaveStereoToPcm16Bytes(
  left: Float32Array,
  right: Float32Array
): Uint8Array {
  const len = Math.min(left.length, right.length);
  const buf = new ArrayBuffer(len * 4);
  const view = new DataView(buf);

  for (let i = 0; i < len; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(i * 4, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
    view.setInt16(i * 4 + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
  }

  return new Uint8Array(buf);
}
