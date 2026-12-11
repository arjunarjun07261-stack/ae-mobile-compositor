import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { buildWebBundle } from '../scripts/build-web.ts';
import {
  buildAudioFilterComplex,
  computeAudioGainAtTime,
  computeStereoPanGains,
  generateSampleSynthWav,
  interleaveStereoToPcm16Bytes,
} from '../src/engine/audioMixer.ts';
import { evaluateComposition, transformPointMat3 } from '../src/engine/dag.ts';
import {
  connectGraphNodes,
  createDefaultEffectGraph,
  createEffectNode,
  topologicalSortGraph,
  wireLayerIntoGraph,
  wouldCreateCycle,
} from '../src/engine/effectGraph.ts';
import { evaluateExpression } from '../src/engine/expressions.ts';
import { applyEasing, evalNumberTrack, evalVec2Track } from '../src/engine/keyframes.ts';
import { createDefaultComposition, createMediaLayer } from '../src/engine/presets.ts';
import {
  addAudioTrackToExportJob,
  finishExportJob,
  startExportJob,
  writeExportFrame,
} from '../src/export/ffmpegExporter.ts';

const execFileAsync = promisify(execFile);

test('keyframe interpolation handles linear, easeInOut, spring, and hold', () => {
  assert.equal(applyEasing(0.5, 'linear'), 0.5);
  assert.equal(applyEasing(0, 'easeInOut'), 0);
  assert.equal(applyEasing(1, 'easeInOut'), 1);
  assert.equal(applyEasing(0.75, 'hold'), 0);
  assert.ok(applyEasing(0.35, 'spring') > 0);

  const track = [
    { time: 0, value: 10, easing: 'linear' as const },
    { time: 2, value: 50, easing: 'hold' as const },
    { time: 4, value: 90, easing: 'linear' as const },
  ];
  assert.equal(evalNumberTrack(track, 1), 30);
  assert.equal(evalNumberTrack(track, 3), 50);

  const vecTrack = [
    { time: 0, value: { x: 0, y: 100 }, easing: 'linear' as const },
    { time: 2, value: { x: 200, y: 300 }, easing: 'linear' as const },
  ];
  assert.deepEqual(evalVec2Track(vecTrack, 1), { x: 100, y: 200 });
});

test('expression VM wiggle() is deterministic across backward/forward scrubbing', () => {
  const cfg = { mode: 'wiggle' as const, freq: 3.5, amp: 16, seed: 7 };
  const first = evaluateExpression(cfg, 1.37);
  const moved = evaluateExpression(cfg, 4.12);
  const back = evaluateExpression(cfg, 1.37);

  assert.deepEqual(first, back);
  assert.notDeepEqual(first, moved);
});

test('DAG parent-child transform propagates world matrix to child kinetic text', () => {
  const comp = createDefaultComposition('16:9');
  const evaluated = evaluateComposition(comp, 2.5);

  const prism = evaluated.find((l) => l.layer.id === 'shape-prism')!;
  const text = evaluated.find((l) => l.layer.id === 'txt-kinetic')!;

  const prismOrigin = transformPointMat3(prism.worldMatrix, { x: 0, y: 0 });
  const textOrigin = transformPointMat3(text.worldMatrix, { x: 0, y: 0 });

  const dx = textOrigin.x - prismOrigin.x;
  const dy = textOrigin.y - prismOrigin.y;
  assert.ok(Math.hypot(dx, dy) < 80, `Expected child origin near parent, got dist=${Math.hypot(dx, dy)}`);
  assert.ok(prism.active && text.active);
});

test('effect graph topological sort orders upstream nodes before compOutput and blocks cycles', () => {
  const graph = createDefaultEffectGraph();
  const ordered = topologicalSortGraph(graph);
  const ids = ordered.map((n) => n.id);

  assert.equal(ids.length, graph.nodes.length);
  assert.ok(ids.indexOf('n-prism') < ids.indexOf('n-mask'));
  assert.ok(ids.indexOf('n-mask') < ids.indexOf('n-merge-1'));
  assert.ok(ids.indexOf('n-merge-2') < ids.indexOf('n-grade'));
  assert.ok(ids.indexOf('n-post') < ids.indexOf('n-out'));

  assert.equal(wouldCreateCycle(graph, 'n-out', 'n-mask'), true);
  assert.equal(connectGraphNodes(graph, 'n-out', 'n-mask', 'inA'), false);

  const extra = createEffectNode('colorGrade', 'Extra Grade', 450, 40);
  graph.nodes.push(extra);
  assert.equal(connectGraphNodes(graph, 'n-grade', extra.id, 'inA'), true);
});

test('imported media layer integrates into composition and wires cleanly into effect graph', () => {
  const comp = createDefaultComposition('16:9');
  const asset = {
    id: 'vid-clip-1',
    name: 'promo_clip.mp4',
    kind: 'video' as const,
    width: 1280,
    height: 720,
    durationSec: 4.2,
    objectUrl: 'blob:mock',
  };

  const layer = createMediaLayer(asset, comp);
  comp.assets.push(asset);
  comp.layers.splice(1, 0, layer);
  wireLayerIntoGraph(comp.effectGraph, layer.id, layer.name);

  const ordered = topologicalSortGraph(comp.effectGraph);
  const ids = ordered.map((n) => n.id);
  const srcIdx = ids.indexOf(`n-src-${layer.id}`);
  const mergeIdx = ids.indexOf(`n-merge-${layer.id}`);
  const gradeIdx = ids.indexOf('n-grade');

  assert.ok(srcIdx >= 0 && mergeIdx > srcIdx && gradeIdx > mergeIdx);
  const evaluated = evaluateComposition(comp, 2.0);
  assert.equal(evaluated.some((l) => l.layer.id === layer.id && l.active), true);
});

test('audio mixer evaluates fades, stereo pan, synth WAV, and FFmpeg filter_complex', () => {
  const comp = createDefaultComposition('16:9');
  const wav = generateSampleSynthWav(2.0, 44100);
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.subarray(8, 12)).toString('ascii'), 'WAVE');

  const audioLayer = createMediaLayer(
    { id: 'aud1', name: 'Beat.wav', kind: 'audio', width: 0, height: 0, durationSec: 2.0, objectUrl: '' },
    comp
  );
  audioLayer.audio = { gainLinear: 1.0, pan: -0.5, fadeInSec: 0.5, fadeOutSec: 0.5, muted: false };

  assert.equal(computeAudioGainAtTime(audioLayer, 0), 0);
  assert.ok(Math.abs(computeAudioGainAtTime(audioLayer, 0.25) - 0.5) < 0.01);
  assert.ok(Math.abs(computeAudioGainAtTime(audioLayer, 1.0) - 1.0) < 0.01);

  const pan = computeStereoPanGains(-0.5, 1.0);
  assert.equal(pan.left, 1.0);
  assert.equal(pan.right, 0.5);

  const filter = buildAudioFilterComplex(
    [
      { filePath: 'a.wav', inTime: 0, outTime: 2, trimStartSec: 0, gainLinear: 0.9, pan: -0.3, fadeInSec: 0.2, fadeOutSec: 0.2 },
      { filePath: 'b.wav', inTime: 0.5, outTime: 2, trimStartSec: 0.1, gainLinear: 0.6, pan: 0.4, fadeInSec: 0, fadeOutSec: 0 },
    ],
    2.0
  );
  assert.ok(filter.includes('amix=inputs=2'));
  assert.ok(filter.includes('adelay=500|500'));

  const pcm = interleaveStereoToPcm16Bytes(
    new Float32Array([0.5, -1.0]),
    new Float32Array([-0.5, 1.0])
  );
  assert.equal(pcm.byteLength, 8);
  const dv = new DataView(pcm.buffer);
  assert.ok(dv.getInt16(0, true) > 16000);
  assert.ok(dv.getInt16(2, true) < -16000);
  assert.equal(dv.getInt16(4, true), -32768);
  assert.equal(dv.getInt16(6, true), 32767);
});

test('all TypeScript browser modules strip cleanly with Node stripTypeScriptTypes', async () => {
  const files = [
    'src/engine/types.ts',
    'src/engine/keyframes.ts',
    'src/engine/expressions.ts',
    'src/engine/dag.ts',
    'src/engine/effectGraph.ts',
    'src/engine/audioMixer.ts',
    'src/engine/presets.ts',
    'src/shaders/compositorShaders.ts',
    'src/renderer/webglCompositor.ts',
    'src/ui/mediaManager.ts',
    'src/ui/audioEngine.ts',
    'src/ui/nodeGraphView.ts',
    'src/ui/studioApp.ts',
  ];
  for (const rel of files) {
    const src = await readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
    const js = stripTypeScriptTypes(src, { mode: 'strip' });
    assert.ok(js.length > 0, `Stripped output empty for ${rel}`);
  }
});

test('streaming FFmpeg exporter muxes multi-track audio and video into H.264 + AAC MP4', async () => {
  const width = 128;
  const height = 72;
  const fps = 15;
  const durationSec = 0.6;
  const job = await startExportJob(width, height, fps, durationSec);

  const wav1 = Buffer.from(generateSampleSynthWav(1.0, 22050));
  const wav2 = Buffer.from(generateSampleSynthWav(1.0, 22050));

  await addAudioTrackToExportJob(job.id, wav1, 'wav', {
    inTime: 0,
    outTime: 0.6,
    trimStartSec: 0,
    gainLinear: 0.85,
    pan: -0.35,
    fadeInSec: 0.1,
    fadeOutSec: 0.1,
  });
  await addAudioTrackToExportJob(job.id, wav2, 'wav', {
    inTime: 0.1,
    outTime: 0.6,
    trimStartSec: 0.2,
    gainLinear: 0.55,
    pan: 0.35,
    fadeInSec: 0.05,
    fadeOutSec: 0.05,
  });

  const frame = Buffer.alloc(width * height * 4);
  for (let f = 0; f < 9; f++) {
    for (let i = 0; i < frame.length; i += 4) {
      frame[i] = (f * 28) % 255;
      frame[i + 1] = 140;
      frame[i + 2] = 230;
      frame[i + 3] = 255;
    }
    await writeExportFrame(job.id, frame);
  }

  const mp4 = await finishExportJob(job.id);
  assert.ok(mp4.byteLength > 1000, `Expected non-empty MP4, got ${mp4.byteLength} bytes`);
  assert.equal(mp4.subarray(4, 8).toString('ascii'), 'ftyp', 'Expected MP4 header');

  const tmp = await mkdtemp(join(tmpdir(), 'ae-probe-'));
  try {
    const mp4Path = join(tmp, 'out.mp4');
    await writeFile(mp4Path, mp4);
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name',
      '-of', 'json',
      mp4Path,
    ]);
    const parsed = JSON.parse(stdout) as { streams: Array<{ codec_type: string; codec_name: string }> };
    const types = parsed.streams.map((s) => `${s.codec_type}:${s.codec_name}`);
    assert.ok(types.includes('video:h264'), `Missing h264 video stream in ${types.join(',')}`);
    assert.ok(types.includes('audio:aac'), `Missing aac audio stream in ${types.join(',')}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('web bundler builds dist/ and syncs static bundle into Android assets/public', async () => {
  const res = await buildWebBundle();
  assert.ok(res.filesWritten >= 12);
  await access(new URL('../dist/index.html', import.meta.url));
  await access(new URL('../dist/src/ui/studioApp.js', import.meta.url));
  await access(new URL('../mobile/android/app/src/main/assets/public/index.html', import.meta.url));
  await access(new URL('../mobile/android/app/src/main/assets/public/src/ui/audioEngine.js', import.meta.url));
});

test('Android C++20 native engine passes strict clang++ syntax & type checking', async () => {
  const cppUrl = new URL('../mobile/android/app/src/main/cpp/compositor_engine.cpp', import.meta.url);
  await execFileAsync('clang++', [
    '-std=c++20',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-fsyntax-only',
    cppUrl.pathname,
  ]);
});
