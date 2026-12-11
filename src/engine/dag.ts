import { evaluateExpression } from './expressions.ts';
import { evalNumberTrack, evalVec2Track } from './keyframes.ts';
import type { CompositionState, EvaluatedLayer, LayerNode, Vec2 } from './types.ts';

/**
 * Column-major 3x3 affine transform matrix utilities (compatible with WebGL mat3).
 */
export function identityMat3(): Float32Array {
  return new Float32Array([
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ]);
}

export function multiplyMat3(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(9);
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      out[col * 3 + row] =
        a[0 * 3 + row] * b[col * 3 + 0] +
        a[1 * 3 + row] * b[col * 3 + 1] +
        a[2 * 3 + row] * b[col * 3 + 2];
    }
  }
  return out;
}

export function buildLocalMatrix(
  pos: Vec2,
  scale: Vec2,
  rotDeg: number,
  anchor: Vec2
): Float32Array {
  const rad = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);

  const sx = scale.x / 100;
  const sy = scale.y / 100;

  // T(pos) * R(rot) * S(scale) * T(-anchor)
  const r00 = c * sx;
  const r01 = -s * sy;
  const r10 = s * sx;
  const r11 = c * sy;

  const tx = pos.x - (r00 * anchor.x + r01 * anchor.y);
  const ty = pos.y - (r10 * anchor.x + r11 * anchor.y);

  return new Float32Array([
    r00, r10, 0,
    r01, r11, 0,
    tx, ty, 1,
  ]);
}

export function transformPointMat3(m: Float32Array, p: Vec2): Vec2 {
  return {
    x: m[0] * p.x + m[3] * p.y + m[6],
    y: m[1] * p.x + m[4] * p.y + m[7],
  };
}

/**
 * Evaluates all composition layers in bottom-to-top render order,
 * resolving parent-child DAG inheritance, keyframe curves, and expressions.
 */
export function evaluateComposition(state: CompositionState, time: number): EvaluatedLayer[] {
  const byId = new Map<string, LayerNode>();
  for (const l of state.layers) {
    byId.set(l.id, l);
  }

  const localCache = new Map<string, {
    mat: Float32Array;
    pos: Vec2;
    scale: Vec2;
    rot: number;
    opacity: number;
    exprOffset: Vec2;
    exprRot: number;
  }>();

  for (const layer of state.layers) {
    const basePos = evalVec2Track(layer.transform.position, time);
    const baseScale = evalVec2Track(layer.transform.scale, time);
    const baseRot = evalNumberTrack(layer.transform.rotationDeg, time);
    const opacity = evalNumberTrack(layer.transform.opacity, time);
    const expr = evaluateExpression(layer.expression, time);

    const pos = {
      x: basePos.x + expr.positionOffset.x,
      y: basePos.y + expr.positionOffset.y,
    };
    const scale = {
      x: baseScale.x * expr.scaleMultiplier,
      y: baseScale.y * expr.scaleMultiplier,
    };
    const rot = baseRot + expr.rotationOffsetDeg;

    localCache.set(layer.id, {
      mat: buildLocalMatrix(pos, scale, rot, layer.transform.anchor),
      pos,
      scale,
      rot,
      opacity,
      exprOffset: expr.positionOffset,
      exprRot: expr.rotationOffsetDeg,
    });
  }

  const worldCache = new Map<string, Float32Array>();
  const resolveWorld = (id: string, visiting = new Set<string>()): Float32Array => {
    const existing = worldCache.get(id);
    if (existing) return existing;

    const layer = byId.get(id);
    const local = localCache.get(id);
    if (!layer || !local) return identityMat3();

    if (!layer.parentId || visiting.has(id) || !byId.has(layer.parentId)) {
      worldCache.set(id, local.mat);
      return local.mat;
    }

    visiting.add(id);
    const parentWorld = resolveWorld(layer.parentId, visiting);
    const combined = multiplyMat3(parentWorld, local.mat);
    worldCache.set(id, combined);
    return combined;
  };

  return state.layers.map((layer) => {
    const local = localCache.get(layer.id)!;
    const active = layer.visible && time >= layer.inTime && time <= layer.outTime;
    return {
      layer,
      active,
      worldMatrix: resolveWorld(layer.id),
      localPosition: local.pos,
      localScale: local.scale,
      localRotationDeg: local.rot,
      opacity: Math.max(0, Math.min(1, local.opacity / 100)),
      exprOffset: local.exprOffset,
      exprRotationDeg: local.exprRot,
    };
  });
}
