export const FULLSCREEN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const LAYER_QUAD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
uniform mat3 uWorldMatrix;
uniform vec2 uLayerSize;
uniform vec2 uCompSize;
out vec2 vLocalUv;
out vec2 vCompUv;

void main() {
  vLocalUv = aPos * 0.5 + 0.5;
  vec2 localPx = aPos * (uLayerSize * 0.5);
  vec3 worldPx = uWorldMatrix * vec3(localPx, 1.0);
  vec2 clip = vec2(
    (worldPx.x / uCompSize.x) * 2.0 - 1.0,
    1.0 - (worldPx.y / uCompSize.y) * 2.0
  );
  vCompUv = clip * 0.5 + 0.5;
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

export const PLASMA_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform float uTime;
uniform vec2 uResolution;
out vec4 fragColor;

void main() {
  vec2 uv = vUv;
  vec2 p = (uv - 0.5) * vec2(uResolution.x / max(1.0, uResolution.y), 1.0);

  float wave1 = sin(p.x * 3.4 + uTime * 1.1) * cos(p.y * 2.9 - uTime * 0.8);
  float wave2 = sin(length(p * 3.2) - uTime * 1.5);
  float blend = 0.5 + 0.5 * (wave1 * 0.55 + wave2 * 0.45);

  vec3 deep = vec3(0.05, 0.07, 0.14);
  vec3 indigo = vec3(0.26, 0.28, 0.78);
  vec3 magenta = vec3(0.76, 0.22, 0.56);
  vec3 col = mix(deep, mix(indigo, magenta, blend), 0.72 * (1.0 - smoothstep(0.15, 0.95, length(p))));

  vec2 grid = abs(fract(uv * vec2(12.0, 7.0) - vec2(uTime * 0.08, 0.0)) - 0.5) / fwidth(uv * vec2(12.0, 7.0));
  float line = 1.0 - min(min(grid.x, grid.y), 1.0);
  col += vec3(0.16, 0.24, 0.36) * line * 0.22;

  fragColor = vec4(col, 1.0);
}
`;

const SDF_HELPERS = `
float sdCircle(vec2 p, float r) {
  return length(p) - r;
}

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdDiamond(vec2 p, float r) {
  vec2 q = abs(p);
  return (q.x + q.y - r) * 0.70710678;
}

float sdStar5(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

float evalMaskSdf(vec2 compUv, vec2 compSize, int shape, float radiusNorm, float featherPx, int invertMask) {
  if (shape == 0) return 1.0;
  float aspect = compSize.x / max(1.0, compSize.y);
  vec2 p = (compUv - 0.5) * vec2(aspect, 1.0);
  float r = radiusNorm * 0.48;
  float d = -1.0;
  if (shape == 1) d = sdCircle(p, r);
  else if (shape == 2) d = sdRoundedBox(p, vec2(r * 1.15, r * 0.88), r * 0.22);
  else if (shape == 3) d = sdDiamond(p, r * 1.15);
  else d = sdStar5(vec2(p.x, -p.y), r * 1.1, 0.45);

  float feather = max(0.002, featherPx / max(1.0, min(compSize.x, compSize.y)));
  float m = 1.0 - smoothstep(-feather, feather, d);
  return invertMask == 1 ? (1.0 - m) : m;
}
`;

export const LAYER_MASK_FS = `#version 300 es
precision highp float;
in vec2 vLocalUv;
in vec2 vCompUv;

uniform sampler2D uLayerTex;
uniform float uOpacity;
uniform int uMaskShape;
uniform float uMaskRadius;
uniform float uMaskFeather;
uniform int uMaskInvert;
uniform vec2 uCompSize;

out vec4 fragColor;
${SDF_HELPERS}

void main() {
  vec4 tex = texture(uLayerTex, vLocalUv);
  float maskAlpha = evalMaskSdf(vCompUv, uCompSize, uMaskShape, uMaskRadius, uMaskFeather, uMaskInvert);
  float finalAlpha = tex.a * uOpacity * maskAlpha;
  fragColor = vec4(tex.rgb * finalAlpha, finalAlpha);
}
`;

export const SDF_MASK_PASS_FS = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uInputTex;
uniform int uMaskShape;
uniform float uMaskRadius;
uniform float uMaskFeather;
uniform int uMaskInvert;
uniform vec2 uCompSize;

out vec4 fragColor;
${SDF_HELPERS}

void main() {
  vec4 tex = texture(uInputTex, vUv);
  float m = evalMaskSdf(vUv, uCompSize, uMaskShape, uMaskRadius, uMaskFeather, uMaskInvert);
  fragColor = tex * m;
}
`;

export const COLOR_GRADE_FS = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uInputTex;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;

out vec4 fragColor;

void main() {
  vec4 src = texture(uInputTex, vUv);
  float a = src.a;
  vec3 col = a > 0.0001 ? src.rgb / a : vec3(0.0);

  col += uBrightness;
  col = (col - 0.5) * uContrast + 0.5;

  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);

  col.r += uTemperature * 0.16;
  col.b -= uTemperature * 0.16;

  col = clamp(col, 0.0, 1.0);
  fragColor = vec4(col * a, a);
}
`;

export const BLEND_FS = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uBaseTex;
uniform sampler2D uLayerTex;
uniform int uBlendMode;

out vec4 fragColor;

vec3 blendRgb(vec3 b, vec3 s, int mode) {
  if (mode == 1) return 1.0 - (1.0 - b) * (1.0 - s);
  if (mode == 2) return min(vec3(1.0), b + s);
  if (mode == 3) return b * s;
  if (mode == 4) {
    return mix(
      2.0 * b * s,
      1.0 - 2.0 * (1.0 - b) * (1.0 - s),
      step(0.5, b)
    );
  }
  if (mode == 5) return abs(b - s);
  return s;
}

void main() {
  vec4 base = texture(uBaseTex, vUv);
  vec4 top = texture(uLayerTex, vUv);

  float sa = top.a;
  vec3 topUnpremul = sa > 0.0001 ? top.rgb / sa : vec3(0.0);
  float ba = base.a;
  vec3 baseUnpremul = ba > 0.0001 ? base.rgb / ba : vec3(0.0);

  if (uBlendMode == 2) {
    vec3 outRgb = min(vec3(1.0), base.rgb + top.rgb);
    float outA = max(ba, sa);
    fragColor = vec4(outRgb, outA);
    return;
  }

  vec3 blended = blendRgb(baseUnpremul, topUnpremul, uBlendMode);
  vec3 outRgb = mix(baseUnpremul, blended, sa);
  float outA = sa + ba * (1.0 - sa);
  fragColor = vec4(outRgb * outA, outA);
}
`;

export const POST_FX_FS = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uSceneTex;
uniform vec2 uCompSize;
uniform float uTime;
uniform float uChromaPx;
uniform float uGlow;
uniform float uVignette;
uniform float uGrain;

out vec4 fragColor;

float rand2(vec2 co) {
  return fract(sin(dot(co, vec2(12.9898, 78.233)) + uTime * 17.3) * 43758.5453);
}

void main() {
  vec2 offset = vec2(uChromaPx / max(1.0, uCompSize.x), 0.0);
  float r = texture(uSceneTex, vUv - offset).r;
  float g = texture(uSceneTex, vUv).g;
  float b = texture(uSceneTex, vUv + offset).b;
  float a = texture(uSceneTex, vUv).a;
  vec3 col = vec3(r, g, b);

  if (uGlow > 0.001) {
    vec2 px = (3.5 / max(vec2(1.0), uCompSize));
    vec3 blur = (
      texture(uSceneTex, vUv + vec2(px.x, px.y)).rgb +
      texture(uSceneTex, vUv + vec2(-px.x, px.y)).rgb +
      texture(uSceneTex, vUv + vec2(px.x, -px.y)).rgb +
      texture(uSceneTex, vUv + vec2(-px.x, -px.y)).rgb
    ) * 0.25;
    vec3 highlights = max(vec3(0.0), blur - vec3(0.32));
    col += highlights * uGlow * 1.15;
  }

  if (uVignette > 0.001) {
    float dist = distance(vUv, vec2(0.5));
    float vig = smoothstep(0.32, 0.85, dist) * uVignette * 0.78;
    col *= (1.0 - vig);
  }

  if (uGrain > 0.001) {
    float n = (rand2(vUv * uCompSize) - 0.5) * uGrain;
    col += n;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), a);
}
`;

export const BLIT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 fragColor;
void main() {
  fragColor = texture(uTex, vUv);
}
`;
