import type { ExpressionConfig, Vec2 } from './types.ts';

export interface ExpressionResult {
  positionOffset: Vec2;
  rotationOffsetDeg: number;
  scaleMultiplier: number;
}

function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function deterministicNoise1D(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1(i);
  const b = hash1(i + 1);
  return (a * (1 - u) + b * u) * 2 - 1;
}

/**
 * Deterministic Expression VM evaluator.
 * Produces identical outputs regardless of scrub direction or export thread order.
 */
export function evaluateExpression(cfg: ExpressionConfig, time: number): ExpressionResult {
  if (cfg.mode === 'off') {
    return { positionOffset: { x: 0, y: 0 }, rotationOffsetDeg: 0, scaleMultiplier: 1 };
  }

  if (cfg.mode === 'wiggle') {
    const phaseX = time * cfg.freq + cfg.seed * 13.7;
    const phaseY = time * cfg.freq + cfg.seed * 41.3 + 17.9;
    const nx = deterministicNoise1D(phaseX) * cfg.amp;
    const ny = deterministicNoise1D(phaseY) * cfg.amp;
    const rot = deterministicNoise1D(phaseX + 9.2) * (cfg.amp * 0.35);
    return {
      positionOffset: { x: nx, y: ny },
      rotationOffsetDeg: rot,
      scaleMultiplier: 1 + Math.abs(ny) * 0.003,
    };
  }

  if (cfg.mode === 'wave') {
    const dy = Math.sin(time * cfg.freq * Math.PI * 0.8) * cfg.amp;
    const dx = Math.cos(time * cfg.freq * Math.PI * 0.4) * (cfg.amp * 0.35);
    return {
      positionOffset: { x: dx, y: dy },
      rotationOffsetDeg: Math.sin(time * cfg.freq) * 4,
      scaleMultiplier: 1,
    };
  }

  // 'pulse'
  const beat = Math.pow(Math.max(0, Math.sin(time * cfg.freq * Math.PI)), 4);
  return {
    positionOffset: { x: 0, y: -beat * cfg.amp * 0.65 },
    rotationOffsetDeg: 0,
    scaleMultiplier: 1 + beat * 0.14,
  };
}
