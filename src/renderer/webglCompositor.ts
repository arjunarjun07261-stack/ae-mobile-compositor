import { evaluateComposition } from '../engine/dag.ts';
import { topologicalSortGraph } from '../engine/effectGraph.ts';
import type {
  BlendMode,
  CompositionState,
  EvaluatedLayer,
  LayerNode,
  MaskShape,
} from '../engine/types.ts';
import {
  BLEND_FS,
  BLIT_FS,
  COLOR_GRADE_FS,
  FULLSCREEN_VS,
  LAYER_MASK_FS,
  LAYER_QUAD_VS,
  PLASMA_FS,
  POST_FX_FS,
  SDF_MASK_PASS_FS,
} from '../shaders/compositorShaders.ts';

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

interface MediaTextureEntry {
  tex: WebGLTexture;
  width: number;
  height: number;
}

function blendModeToInt(mode: BlendMode): number {
  switch (mode) {
    case 'normal': return 0;
    case 'screen': return 1;
    case 'add': return 2;
    case 'multiply': return 3;
    case 'overlay': return 4;
    case 'difference': return 5;
  }
}

function maskShapeToInt(shape: MaskShape): number {
  switch (shape) {
    case 'none': return 0;
    case 'circle': return 1;
    case 'roundedRect': return 2;
    case 'diamond': return 3;
    case 'star': return 4;
  }
}

export class WebGL2Compositor {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private quadVao: WebGLVertexArrayObject;

  private plasmaProg: WebGLProgram;
  private layerMaskProg: WebGLProgram;
  private sdfMaskPassProg: WebGLProgram;
  private colorGradeProg: WebGLProgram;
  private blendProg: WebGLProgram;
  private postFxProg: WebGLProgram;
  private blitProg: WebGLProgram;

  private pingFbos: [FboTarget, FboTarget];
  private layerFbo: FboTarget;
  private nodeFboPool: FboTarget[] = [];

  private shapeTex: WebGLTexture;
  private textTex: WebGLTexture;
  private mediaTextures = new Map<string, MediaTextureEntry>();
  private lastTextKey = '';

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error('WebGL2 is required for ae-mobile-compositor');
    }
    this.gl = gl;

    this.quadVao = this.createFullscreenQuad();
    this.plasmaProg = this.createProgram(FULLSCREEN_VS, PLASMA_FS);
    this.layerMaskProg = this.createProgram(LAYER_QUAD_VS, LAYER_MASK_FS);
    this.sdfMaskPassProg = this.createProgram(FULLSCREEN_VS, SDF_MASK_PASS_FS);
    this.colorGradeProg = this.createProgram(FULLSCREEN_VS, COLOR_GRADE_FS);
    this.blendProg = this.createProgram(FULLSCREEN_VS, BLEND_FS);
    this.postFxProg = this.createProgram(FULLSCREEN_VS, POST_FX_FS);
    this.blitProg = this.createProgram(FULLSCREEN_VS, BLIT_FS);

    this.pingFbos = [this.createFbo(480, 270), this.createFbo(480, 270)];
    this.layerFbo = this.createFbo(480, 270);

    this.shapeTex = this.buildPrismTexture();
    this.textTex = this.buildTextTexture('KINETIC FX', '#f8fafc', '#fbbf24');
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) throw new Error('Unable to create WebGL shader');
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`GLSL compile failed: ${log}`);
    }
    return sh;
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('Unable to create WebGL program');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      throw new Error(`GLSL link failed: ${log}`);
    }
    return prog;
  }

  private createFullscreenQuad(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return vao;
  }

  private createFbo(w: number, h: number): FboTarget {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, width: w, height: h };
  }

  private ensureFboSize(target: FboTarget, w: number, h: number): void {
    if (target.width === w && target.height === h) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    target.width = w;
    target.height = h;
  }

  private getNodeFbo(slotIndex: number, w: number, h: number): FboTarget {
    while (this.nodeFboPool.length <= slotIndex) {
      this.nodeFboPool.push(this.createFbo(w, h));
    }
    const target = this.nodeFboPool[slotIndex];
    this.ensureFboSize(target, w, h);
    return target;
  }

  private uploadSourceTexture(
    source: TexImageSource,
    existingTex?: WebGLTexture
  ): WebGLTexture {
    const gl = this.gl;
    const tex = existingTex ?? gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /**
   * Registers or refreshes an imported image/video frame texture for GPU compositing.
   */
  public upsertMediaTexture(
    assetId: string,
    source: TexImageSource,
    width: number,
    height: number
  ): void {
    const existing = this.mediaTextures.get(assetId);
    const tex = this.uploadSourceTexture(source, existing?.tex);
    this.mediaTextures.set(assetId, { tex, width, height });
  }

  private buildPrismTexture(): WebGLTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    const cx = 256, cy = 256;
    const g = ctx.createLinearGradient(80, 90, 430, 420);
    g.addColorStop(0, '#38bdf8');
    g.addColorStop(0.5, '#818cf8');
    g.addColorStop(1, '#f472b6');

    ctx.save();
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(76, 108, 360, 296, 48);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 92);
    ctx.lineTo(cx + 112, cy + 86);
    ctx.lineTo(cx - 112, cy + 86);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.arc(cx, cy + 16, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return this.uploadSourceTexture(c);
  }

  private buildTextTexture(label: string, primaryColor: string, accentColor: string): WebGLTexture {
    const key = `${label}|${primaryColor}|${accentColor}`;
    if (key === this.lastTextKey && this.textTex) {
      return this.textTex;
    }
    this.lastTextKey = key;

    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 240;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 72px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = primaryColor;
    ctx.fillText(label || 'KINETIC FX', 320, 105);

    ctx.font = '600 24px ui-monospace, monospace';
    ctx.fillStyle = accentColor;
    ctx.fillText('WEBGL2 · NODE GRAPH · MEDIA', 320, 174);

    return this.uploadSourceTexture(c, this.textTex);
  }

  private computeLayerDrawSize(layer: LayerNode, state: CompositionState): { w: number; h: number } {
    const cw = state.settings.width;
    const ch = state.settings.height;

    if (layer.kind === 'shape') {
      const m = Math.min(cw, ch) * 0.62;
      return { w: m, h: m };
    }
    if (layer.kind === 'text') {
      return { w: cw * 0.54, h: cw * 0.20 };
    }
    if ((layer.kind === 'image' || layer.kind === 'video') && layer.assetId) {
      const entry = this.mediaTextures.get(layer.assetId);
      if (entry && entry.width > 0 && entry.height > 0) {
        const fit = layer.mediaFit ?? 'contain';
        if (fit === 'stretch') return { w: cw, h: ch };
        const scale = fit === 'cover'
          ? Math.max(cw / entry.width, ch / entry.height)
          : Math.min(cw / entry.width, ch / entry.height);
        return { w: entry.width * scale, h: entry.height * scale };
      }
    }
    return { w: cw * 0.7, h: ch * 0.7 };
  }

  private renderSingleLayerToFbo(
    item: EvaluatedLayer,
    state: CompositionState,
    time: number,
    target: FboTarget,
    rw: number,
    rh: number,
    skipLayerMask = false
  ): void {
    const gl = this.gl;
    const { layer } = item;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!item.active) return;

    if (layer.kind === 'plasma') {
      gl.useProgram(this.plasmaProg);
      gl.uniform1f(gl.getUniformLocation(this.plasmaProg, 'uTime'), time);
      gl.uniform2f(gl.getUniformLocation(this.plasmaProg, 'uResolution'), rw, rh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    let tex: WebGLTexture = this.shapeTex;
    if (layer.kind === 'text') {
      tex = this.buildTextTexture(layer.textContent ?? 'KINETIC FX', '#f8fafc', layer.colorHex);
    } else if ((layer.kind === 'image' || layer.kind === 'video') && layer.assetId) {
      const media = this.mediaTextures.get(layer.assetId);
      if (!media) return;
      tex = media.tex;
    }

    const layerSize = this.computeLayerDrawSize(layer, state);
    gl.useProgram(this.layerMaskProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(this.layerMaskProg, 'uLayerTex'), 0);
    gl.uniformMatrix3fv(gl.getUniformLocation(this.layerMaskProg, 'uWorldMatrix'), false, item.worldMatrix);
    gl.uniform2f(gl.getUniformLocation(this.layerMaskProg, 'uLayerSize'), layerSize.w, layerSize.h);
    gl.uniform2f(gl.getUniformLocation(this.layerMaskProg, 'uCompSize'), state.settings.width, state.settings.height);
    gl.uniform1f(gl.getUniformLocation(this.layerMaskProg, 'uOpacity'), item.opacity);
    gl.uniform1i(
      gl.getUniformLocation(this.layerMaskProg, 'uMaskShape'),
      skipLayerMask ? 0 : maskShapeToInt(layer.mask.shape)
    );
    gl.uniform1f(gl.getUniformLocation(this.layerMaskProg, 'uMaskRadius'), layer.mask.radiusNorm);
    gl.uniform1f(gl.getUniformLocation(this.layerMaskProg, 'uMaskFeather'), layer.mask.featherPx);
    gl.uniform1i(gl.getUniformLocation(this.layerMaskProg, 'uMaskInvert'), layer.mask.invert ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private runBlendPass(baseTex: WebGLTexture, topTex: WebGLTexture, mode: BlendMode, dst: FboTarget): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.useProgram(this.blendProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseTex);
    gl.uniform1i(gl.getUniformLocation(this.blendProg, 'uBaseTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, topTex);
    gl.uniform1i(gl.getUniformLocation(this.blendProg, 'uLayerTex'), 1);
    gl.uniform1i(gl.getUniformLocation(this.blendProg, 'uBlendMode'), blendModeToInt(mode));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private renderLinearStack(
    state: CompositionState,
    evaluated: EvaluatedLayer[],
    time: number,
    rw: number,
    rh: number,
    scale: number
  ): WebGLTexture {
    const gl = this.gl;
    let accumIdx = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingFbos[accumIdx].fbo);
    gl.clearColor(0.03, 0.05, 0.09, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    for (const item of evaluated) {
      if (!item.active) continue;
      if (item.layer.kind === 'adjustment') {
        const dstIdx = 1 - accumIdx;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingFbos[dstIdx].fbo);
        gl.useProgram(this.postFxProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.pingFbos[accumIdx].tex);
        gl.uniform1i(gl.getUniformLocation(this.postFxProg, 'uSceneTex'), 0);
        gl.uniform2f(gl.getUniformLocation(this.postFxProg, 'uCompSize'), rw, rh);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uTime'), time);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uChromaPx'), state.effects.chromaticAberrationPx * scale);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uGlow'), state.effects.glowIntensity);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uVignette'), state.effects.vignetteStrength);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uGrain'), state.effects.filmGrain);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        accumIdx = dstIdx;
        continue;
      }

      this.renderSingleLayerToFbo(item, state, time, this.layerFbo, rw, rh, false);
      const dstIdx = 1 - accumIdx;
      this.runBlendPass(this.pingFbos[accumIdx].tex, this.layerFbo.tex, item.layer.blendMode, this.pingFbos[dstIdx]);
      accumIdx = dstIdx;
    }

    return this.pingFbos[accumIdx].tex;
  }

  private renderEffectGraph(
    state: CompositionState,
    evaluated: EvaluatedLayer[],
    time: number,
    rw: number,
    rh: number,
    scale: number
  ): WebGLTexture {
    const gl = this.gl;
    const evalById = new Map<string, EvaluatedLayer>();
    for (const ev of evaluated) evalById.set(ev.layer.id, ev);

    const ordered = topologicalSortGraph(state.effectGraph);
    const nodeOutput = new Map<string, FboTarget>();

    // Blank transparent fallback FBO at slot 0
    const blankFbo = this.getNodeFbo(0, rw, rh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, blankFbo.fbo);
    gl.clearColor(0.03, 0.05, 0.09, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const findInput = (nodeId: string, port: 'inA' | 'inB'): FboTarget | null => {
      const edge = state.effectGraph.edges.find(
        (e) => e.toNodeId === nodeId && e.toPort === port
      );
      return edge ? (nodeOutput.get(edge.fromNodeId) ?? null) : null;
    };

    let slot = 1;
    let finalFbo = blankFbo;

    for (const node of ordered) {
      const outFbo = this.getNodeFbo(slot++, rw, rh);

      if (node.kind === 'layerSource') {
        const layerId = String(node.params.layerId ?? '');
        const item = evalById.get(layerId);
        if (item) {
          this.renderSingleLayerToFbo(item, state, time, outFbo, rw, rh, true);
        } else {
          gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        nodeOutput.set(node.id, outFbo);
      } else if (node.kind === 'sdfMask') {
        const src = findInput(node.id, 'inA') ?? blankFbo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
        gl.useProgram(this.sdfMaskPassProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform1i(gl.getUniformLocation(this.sdfMaskPassProg, 'uInputTex'), 0);
        gl.uniform1i(gl.getUniformLocation(this.sdfMaskPassProg, 'uMaskShape'), maskShapeToInt(String(node.params.shape ?? 'circle') as MaskShape));
        gl.uniform1f(gl.getUniformLocation(this.sdfMaskPassProg, 'uMaskRadius'), Number(node.params.radiusNorm ?? 0.72));
        gl.uniform1f(gl.getUniformLocation(this.sdfMaskPassProg, 'uMaskFeather'), Number(node.params.featherPx ?? 12));
        gl.uniform1i(gl.getUniformLocation(this.sdfMaskPassProg, 'uMaskInvert'), node.params.invert ? 1 : 0);
        gl.uniform2f(gl.getUniformLocation(this.sdfMaskPassProg, 'uCompSize'), state.settings.width, state.settings.height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        nodeOutput.set(node.id, outFbo);
      } else if (node.kind === 'colorGrade') {
        const src = findInput(node.id, 'inA') ?? blankFbo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
        gl.useProgram(this.colorGradeProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform1i(gl.getUniformLocation(this.colorGradeProg, 'uInputTex'), 0);
        gl.uniform1f(gl.getUniformLocation(this.colorGradeProg, 'uBrightness'), Number(node.params.brightness ?? 0));
        gl.uniform1f(gl.getUniformLocation(this.colorGradeProg, 'uContrast'), Number(node.params.contrast ?? 1));
        gl.uniform1f(gl.getUniformLocation(this.colorGradeProg, 'uSaturation'), Number(node.params.saturation ?? 1));
        gl.uniform1f(gl.getUniformLocation(this.colorGradeProg, 'uTemperature'), Number(node.params.temperature ?? 0));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        nodeOutput.set(node.id, outFbo);
      } else if (node.kind === 'chromaticBlur') {
        const src = findInput(node.id, 'inA') ?? blankFbo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
        gl.useProgram(this.postFxProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform1i(gl.getUniformLocation(this.postFxProg, 'uSceneTex'), 0);
        gl.uniform2f(gl.getUniformLocation(this.postFxProg, 'uCompSize'), rw, rh);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uTime'), time);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uChromaPx'), Number(node.params.chromaPx ?? 4) * scale);
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uGlow'), Number(node.params.glow ?? 0.4));
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uVignette'), Number(node.params.vignette ?? 0.3));
        gl.uniform1f(gl.getUniformLocation(this.postFxProg, 'uGrain'), Number(node.params.grain ?? 0.05));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        nodeOutput.set(node.id, outFbo);
      } else if (node.kind === 'blendMerge') {
        const srcA = findInput(node.id, 'inA') ?? blankFbo;
        const srcB = findInput(node.id, 'inB');
        if (!srcB) {
          nodeOutput.set(node.id, srcA);
        } else {
          const mode = String(node.params.blendMode ?? 'normal') as BlendMode;
          this.runBlendPass(srcA.tex, srcB.tex, mode, outFbo);
          nodeOutput.set(node.id, outFbo);
        }
      } else if (node.kind === 'compOutput') {
        finalFbo = findInput(node.id, 'inA') ?? finalFbo;
        nodeOutput.set(node.id, finalFbo);
      }
    }

    return finalFbo.tex;
  }

  public render(state: CompositionState, time: number, overrideScale?: number): void {
    const gl = this.gl;
    const scale = overrideScale ?? state.settings.proxyScale;
    const rw = Math.max(128, Math.round(state.settings.width * scale));
    const rh = Math.max(128, Math.round(state.settings.height * scale));

    if (this.canvas.width !== rw || this.canvas.height !== rh) {
      this.canvas.width = rw;
      this.canvas.height = rh;
    }

    this.ensureFboSize(this.pingFbos[0], rw, rh);
    this.ensureFboSize(this.pingFbos[1], rw, rh);
    this.ensureFboSize(this.layerFbo, rw, rh);

    gl.bindVertexArray(this.quadVao);
    gl.viewport(0, 0, rw, rh);

    const evaluated = evaluateComposition(state, time);
    const outTex = state.effectGraph.enabled
      ? this.renderEffectGraph(state, evaluated, time, rw, rh, scale)
      : this.renderLinearStack(state, evaluated, time, rw, rh, scale);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.blitProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.uniform1i(gl.getUniformLocation(this.blitProg, 'uTex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  public captureFrameRGBA(state: CompositionState, time: number): Uint8Array {
    const gl = this.gl;
    this.render(state, time, 1.0);
    const w = this.canvas.width;
    const h = this.canvas.height;
    const raw = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);

    const flipped = new Uint8Array(w * h * 4);
    const rowBytes = w * 4;
    for (let y = 0; y < h; y++) {
      const srcOff = (h - 1 - y) * rowBytes;
      const dstOff = y * rowBytes;
      flipped.set(raw.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
    return flipped;
  }
}
