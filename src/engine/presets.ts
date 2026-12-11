import { createDefaultEffectGraph } from './effectGraph.ts';
import type { AspectPreset, CompositionState, LayerNode, MediaAsset } from './types.ts';

export function getAspectDimensions(preset: AspectPreset): { width: number; height: number } {
  switch (preset) {
    case '9:16':
      return { width: 540, height: 960 };
    case '1:1':
      return { width: 720, height: 720 };
    case '16:9':
    default:
      return { width: 960, height: 540 };
  }
}

export function createMediaLayer(asset: MediaAsset, comp: CompositionState): LayerNode {
  const cx = comp.settings.width * 0.5;
  const cy = comp.settings.height * 0.5;
  const id = `media-${asset.id}`;
  const isAudio = asset.kind === 'audio';
  const isVideo = asset.kind === 'video';
  const outTime = (isVideo || isAudio)
    ? Math.min(comp.settings.durationSec, Math.max(1.0, asset.durationSec))
    : comp.settings.durationSec;

  const badge = isAudio ? 'AUD' : isVideo ? 'VID' : 'IMG';
  const colorHex = isAudio ? '#a855f7' : isVideo ? '#10b981' : '#06b6d4';

  return {
    id,
    badge,
    name: asset.name.slice(0, 14),
    kind: asset.kind,
    parentId: null,
    visible: true,
    inTime: 0,
    outTime,
    blendMode: 'normal',
    colorHex,
    assetId: asset.id,
    mediaTrimStart: 0,
    mediaFit: 'contain',
    audio: isAudio
      ? {
          gainLinear: 0.9,
          pan: 0,
          fadeInSec: 0.25,
          fadeOutSec: 0.4,
          muted: false,
        }
      : undefined,
    transform: {
      position: [{ time: 0, value: { x: cx, y: cy }, easing: 'easeInOut' }],
      scale: [{ time: 0, value: { x: 76, y: 76 }, easing: 'easeInOut' }],
      rotationDeg: [{ time: 0, value: 0, easing: 'linear' }],
      opacity: [{ time: 0, value: 100, easing: 'linear' }],
      anchor: { x: 0, y: 0 },
    },
    mask: { shape: 'none', featherPx: 8, radiusNorm: 0.85, invert: false },
    expression: { mode: 'off', freq: 2.0, amp: 8, seed: 5 },
  };
}

export function createDefaultComposition(preset: AspectPreset = '16:9'): CompositionState {
  const { width, height } = getAspectDimensions(preset);
  const cx = width * 0.5;
  const cy = height * 0.5;

  return {
    settings: {
      name: 'MainComp_v2',
      width,
      height,
      fps: 30,
      durationSec: 5.0,
      proxyScale: 0.75,
    },
    assets: [],
    effects: {
      chromaticAberrationPx: 4,
      glowIntensity: 0.45,
      vignetteStrength: 0.35,
      filmGrain: 0.08,
    },
    effectGraph: createDefaultEffectGraph(),
    layers: [
      {
        id: 'bg-plasma',
        badge: 'GLSL',
        name: 'Plasma Shader',
        kind: 'plasma',
        parentId: null,
        visible: true,
        inTime: 0,
        outTime: 5.0,
        blendMode: 'normal',
        colorHex: '#6366f1',
        transform: {
          position: [{ time: 0, value: { x: cx, y: cy }, easing: 'linear' }],
          scale: [{ time: 0, value: { x: 100, y: 100 }, easing: 'linear' }],
          rotationDeg: [{ time: 0, value: 0, easing: 'linear' }],
          opacity: [{ time: 0, value: 100, easing: 'linear' }],
          anchor: { x: 0, y: 0 },
        },
        mask: { shape: 'none', featherPx: 0, radiusNorm: 0.85, invert: false },
        expression: { mode: 'off', freq: 2, amp: 10, seed: 1 },
      },
      {
        id: 'shape-prism',
        badge: 'SHP',
        name: 'Neon Prism',
        kind: 'shape',
        parentId: null,
        visible: true,
        inTime: 0,
        outTime: 5.0,
        blendMode: 'screen',
        colorHex: '#38bdf8',
        transform: {
          position: [
            { time: 0, value: { x: cx - width * 0.14, y: cy }, easing: 'easeInOut' },
            { time: 2.5, value: { x: cx + width * 0.14, y: cy - height * 0.05 }, easing: 'easeInOut' },
            { time: 5.0, value: { x: cx - width * 0.14, y: cy }, easing: 'linear' },
          ],
          scale: [
            { time: 0, value: { x: 88, y: 88 }, easing: 'spring' },
            { time: 2.5, value: { x: 118, y: 118 }, easing: 'easeInOut' },
            { time: 5.0, value: { x: 88, y: 88 }, easing: 'linear' },
          ],
          rotationDeg: [
            { time: 0, value: -18, easing: 'easeInOut' },
            { time: 2.5, value: 42, easing: 'easeInOut' },
            { time: 5.0, value: -18, easing: 'linear' },
          ],
          opacity: [{ time: 0, value: 96, easing: 'linear' }],
          anchor: { x: 0, y: 0 },
        },
        mask: { shape: 'circle', featherPx: 14, radiusNorm: 0.72, invert: false },
        expression: { mode: 'off', freq: 3.0, amp: 8, seed: 3 },
      },
      {
        id: 'txt-kinetic',
        badge: 'TXT',
        name: 'KINETIC FX',
        kind: 'text',
        parentId: 'shape-prism',
        visible: true,
        inTime: 0.25,
        outTime: 4.85,
        blendMode: 'normal',
        colorHex: '#f59e0b',
        textContent: 'KINETIC FX',
        transform: {
          position: [{ time: 0, value: { x: 0, y: 0 }, easing: 'easeInOut' }],
          scale: [{ time: 0, value: { x: 92, y: 92 }, easing: 'linear' }],
          rotationDeg: [{ time: 0, value: 0, easing: 'linear' }],
          opacity: [
            { time: 0.25, value: 0, easing: 'easeInOut' },
            { time: 0.75, value: 100, easing: 'linear' },
            { time: 4.4, value: 100, easing: 'easeInOut' },
            { time: 4.85, value: 0, easing: 'linear' },
          ],
          anchor: { x: 0, y: 0 },
        },
        mask: { shape: 'none', featherPx: 6, radiusNorm: 0.85, invert: false },
        expression: { mode: 'wiggle', freq: 3.5, amp: 14, seed: 7 },
      },
      {
        id: 'adj-postfx',
        badge: 'ADJ',
        name: 'PostFX Shader',
        kind: 'adjustment',
        parentId: null,
        visible: true,
        inTime: 0,
        outTime: 5.0,
        blendMode: 'normal',
        colorHex: '#ec4899',
        transform: {
          position: [{ time: 0, value: { x: cx, y: cy }, easing: 'linear' }],
          scale: [{ time: 0, value: { x: 100, y: 100 }, easing: 'linear' }],
          rotationDeg: [{ time: 0, value: 0, easing: 'linear' }],
          opacity: [{ time: 0, value: 100, easing: 'linear' }],
          anchor: { x: 0, y: 0 },
        },
        mask: { shape: 'none', featherPx: 0, radiusNorm: 1, invert: false },
        expression: { mode: 'off', freq: 1, amp: 0, seed: 0 },
      },
    ],
  };
}
