export type LayerKind =
  | 'plasma'
  | 'shape'
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'adjustment';

export type EasingKind = 'linear' | 'easeInOut' | 'spring' | 'hold';

export type BlendMode =
  | 'normal'
  | 'screen'
  | 'add'
  | 'multiply'
  | 'overlay'
  | 'difference';

export type MaskShape = 'none' | 'circle' | 'roundedRect' | 'diamond' | 'star';

export type ExpressionMode = 'off' | 'wiggle' | 'wave' | 'pulse';

export type AspectPreset = '16:9' | '9:16' | '1:1';

export type MediaFitMode = 'contain' | 'cover' | 'stretch';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Keyframe<T> {
  time: number;
  value: T;
  easing: EasingKind;
}

export interface TransformProps {
  position: Keyframe<Vec2>[];
  scale: Keyframe<Vec2>[];
  rotationDeg: Keyframe<number>[];
  opacity: Keyframe<number>[];
  anchor: Vec2;
}

export interface MaskConfig {
  shape: MaskShape;
  featherPx: number;
  radiusNorm: number;
  invert: boolean;
}

export interface ShaderEffects {
  chromaticAberrationPx: number;
  glowIntensity: number;
  vignetteStrength: number;
  filmGrain: number;
}

export interface ExpressionConfig {
  mode: ExpressionMode;
  freq: number;
  amp: number;
  seed: number;
}

export interface AudioProps {
  gainLinear: number;
  pan: number;
  fadeInSec: number;
  fadeOutSec: number;
  muted: boolean;
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: 'image' | 'video' | 'audio';
  width: number;
  height: number;
  durationSec: number;
  objectUrl: string;
  waveformPeaks?: number[];
}

export interface LayerNode {
  id: string;
  badge: string;
  name: string;
  kind: LayerKind;
  parentId: string | null;
  visible: boolean;
  inTime: number;
  outTime: number;
  blendMode: BlendMode;
  transform: TransformProps;
  mask: MaskConfig;
  expression: ExpressionConfig;
  colorHex: string;
  textContent?: string;
  assetId?: string;
  mediaTrimStart?: number;
  mediaFit?: MediaFitMode;
  audio?: AudioProps;
}

export interface CompSettings {
  name: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  proxyScale: number;
}

export interface EvaluatedLayer {
  layer: LayerNode;
  active: boolean;
  worldMatrix: Float32Array;
  localPosition: Vec2;
  localScale: Vec2;
  localRotationDeg: number;
  opacity: number;
  exprOffset: Vec2;
  exprRotationDeg: number;
}

export type GraphNodeKind =
  | 'layerSource'
  | 'sdfMask'
  | 'colorGrade'
  | 'chromaticBlur'
  | 'blendMerge'
  | 'compOutput';

export type GraphPort = 'inA' | 'inB';

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  title: string;
  x: number;
  y: number;
  params: Record<string, number | string | boolean>;
}

export interface GraphEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  toPort: GraphPort;
}

export interface EffectGraphState {
  enabled: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface CompositionState {
  settings: CompSettings;
  assets: MediaAsset[];
  layers: LayerNode[];
  effects: ShaderEffects;
  effectGraph: EffectGraphState;
}
