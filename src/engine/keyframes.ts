import type { EasingKind, Keyframe, Vec2 } from './types.ts';

export function applyEasing(u: number, easing: EasingKind): number {
  const x = Math.max(0, Math.min(1, u));
  switch (easing) {
    case 'linear':
      return x;
    case 'easeInOut':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'spring': {
      if (x === 0 || x === 1) return x;
      const c4 = (2 * Math.PI) / 3;
      return Math.pow(2, -7 * x) * Math.sin((x * 7 - 0.75) * c4) + 1;
    }
    case 'hold':
      return 0;
  }
}

function findSegment<T>(keys: Keyframe<T>[], time: number): [Keyframe<T>, Keyframe<T>, number] {
  if (keys.length === 0) {
    throw new Error('Keyframe track cannot be empty');
  }
  const sorted = [...keys].sort((a, b) => a.time - b.time);
  if (time <= sorted[0].time || sorted.length === 1) {
    return [sorted[0], sorted[0], 0];
  }
  const last = sorted[sorted.length - 1];
  if (time >= last.time) {
    return [last, last, 0];
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (time >= a.time && time <= b.time) {
      const span = b.time - a.time;
      const rawT = span > 0 ? (time - a.time) / span : 0;
      return [a, b, applyEasing(rawT, a.easing)];
    }
  }
  return [last, last, 0];
}

export function evalNumberTrack(keys: Keyframe<number>[], time: number): number {
  const [a, b, t] = findSegment(keys, time);
  return a.value + (b.value - a.value) * t;
}

export function evalVec2Track(keys: Keyframe<Vec2>[], time: number): Vec2 {
  const [a, b, t] = findSegment(keys, time);
  return {
    x: a.value.x + (b.value.x - a.value.x) * t,
    y: a.value.y + (b.value.y - a.value.y) * t,
  };
}
