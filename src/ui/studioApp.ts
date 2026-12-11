import { wireLayerIntoGraph } from '../engine/effectGraph.ts';
import { evaluateExpression } from '../engine/expressions.ts';
import { createDefaultComposition, createMediaLayer, getAspectDimensions } from '../engine/presets.ts';
import type {
  AspectPreset,
  BlendMode,
  CompositionState,
  EasingKind,
  ExpressionMode,
  LayerNode,
  MaskShape,
  MediaAsset,
  MediaFitMode,
} from '../engine/types.ts';
import { WebGL2Compositor } from '../renderer/webglCompositor.ts';
import { WebAudioMixerEngine } from './audioEngine.ts';
import { MediaManager } from './mediaManager.ts';
import { NodeGraphView } from './nodeGraphView.ts';

const canvas = document.getElementById('glCanvas') as HTMLCanvasElement;
const compositor = new WebGL2Compositor(canvas);
const mediaManager = new MediaManager();
const audioEngine = new WebAudioMixerEngine();

let comp: CompositionState = createDefaultComposition('16:9');
let activeLayerId = 'shape-prism';
let currentTime = 1.25;
let isPlaying = true;
let isExporting = false;

function getActiveLayer(): LayerNode {
  return comp.layers.find((l) => l.id === activeLayerId) ?? comp.layers[1] ?? comp.layers[0];
}

function getTextLayer(): LayerNode {
  return comp.layers.find((l) => l.kind === 'text') ?? getActiveLayer();
}

function getActiveAudioLayer(): LayerNode | null {
  const cur = getActiveLayer();
  if (cur.kind === 'audio') return cur;
  return comp.layers.find((l) => l.kind === 'audio') ?? null;
}

function syncAudioControls(): void {
  const aud = getActiveAudioLayer();
  const emptyNote = document.getElementById('audioEmptyNote')!;
  const panel = document.getElementById('audioControlsWrap')!;
  if (!aud || !aud.audio) {
    emptyNote.classList.remove('hidden');
    panel.classList.add('hidden');
    return;
  }
  emptyNote.classList.add('hidden');
  panel.classList.remove('hidden');
  document.getElementById('audioActiveName')!.textContent = aud.name;
  (document.getElementById('audioMuteCheck') as HTMLInputElement).checked = aud.audio.muted;
  (document.getElementById('audioGainSlider') as HTMLInputElement).value = String(Math.round(aud.audio.gainLinear * 100));
  document.getElementById('audioGainReadout')!.textContent = `${Math.round(aud.audio.gainLinear * 100)}%`;
  (document.getElementById('audioPanSlider') as HTMLInputElement).value = String(aud.audio.pan);
  document.getElementById('audioPanReadout')!.textContent = aud.audio.pan.toFixed(2);
  (document.getElementById('audioFadeInSlider') as HTMLInputElement).value = String(aud.audio.fadeInSec);
  document.getElementById('audioFadeInReadout')!.textContent = `${aud.audio.fadeInSec.toFixed(2)}s`;
  (document.getElementById('audioFadeOutSlider') as HTMLInputElement).value = String(aud.audio.fadeOutSec);
  document.getElementById('audioFadeOutReadout')!.textContent = `${aud.audio.fadeOutSec.toFixed(2)}s`;
  (document.getElementById('audioTrimSlider') as HTMLInputElement).value = String(aud.mediaTrimStart ?? 0);
  document.getElementById('audioTrimReadout')!.textContent = `${(aud.mediaTrimStart ?? 0).toFixed(2)}s`;
}

function syncActiveLayerControls(): void {
  const layer = getActiveLayer();
  document.getElementById('activeLayerLabel')!.textContent = `${layer.badge} · ${layer.name}`;

  const scale = Math.round(layer.transform.scale[0]?.value.x ?? 100);
  const rot = Math.round(layer.transform.rotationDeg[0]?.value ?? 0);
  const op = Math.round(layer.transform.opacity[0]?.value ?? 100);

  (document.getElementById('scaleSlider') as HTMLInputElement).value = String(scale);
  document.getElementById('scaleReadout')!.textContent = `${scale}%`;

  (document.getElementById('rotSlider') as HTMLInputElement).value = String(rot);
  document.getElementById('rotReadout')!.textContent = `${rot}°`;

  (document.getElementById('opacitySlider') as HTMLInputElement).value = String(op);
  document.getElementById('opacityReadout')!.textContent = `${op}%`;

  const easing = layer.transform.position[0]?.easing ?? 'easeInOut';
  document.querySelectorAll<HTMLElement>('[data-easing]').forEach((b) => {
    b.classList.toggle('active', b.dataset.easing === easing);
  });

  document.querySelectorAll<HTMLElement>('[data-blend]').forEach((b) => {
    b.classList.toggle('active', b.dataset.blend === layer.blendMode);
  });
  document.querySelectorAll<HTMLElement>('[data-mask]').forEach((b) => {
    b.classList.toggle('active', b.dataset.mask === layer.mask.shape);
  });
  (document.getElementById('featherSlider') as HTMLInputElement).value = String(layer.mask.featherPx);
  document.getElementById('featherReadout')!.textContent = `${layer.mask.featherPx}px`;
  (document.getElementById('maskInvertCheck') as HTMLInputElement).checked = layer.mask.invert;

  const fitWrap = document.getElementById('mediaFitWrap')!;
  const isMedia = layer.kind === 'image' || layer.kind === 'video';
  fitWrap.classList.toggle('hidden', !isMedia);
  if (isMedia) {
    const fit = layer.mediaFit ?? 'contain';
    document.querySelectorAll<HTMLElement>('[data-fit]').forEach((b) => {
      b.classList.toggle('active', b.dataset.fit === fit);
    });
  }

  syncAudioControls();
}

function renderLayerTimeline(): void {
  const host = document.getElementById('timelineTracks')!;
  host.innerHTML = '';

  const uiOrder = [...comp.layers].reverse();
  for (const layer of uiOrder) {
    const row = document.createElement('div');
    const selected = layer.id === activeLayerId;
    row.className = `track-row ${selected ? 'is-selected' : ''}`;

    const eyeBtn = document.createElement('button');
    eyeBtn.type = 'button';
    const isMutedAudio = layer.kind === 'audio' && layer.audio?.muted;
    eyeBtn.className = `eye-btn ${layer.visible && !isMutedAudio ? 'on' : 'off'}`;
    eyeBtn.textContent = layer.kind === 'audio' ? (isMutedAudio ? 'MUTE' : 'AUD') : (layer.visible ? 'ON' : 'OFF');
    eyeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (layer.kind === 'audio' && layer.audio) {
        layer.audio.muted = !layer.audio.muted;
        audioEngine.stopAll();
        syncAudioControls();
      } else {
        layer.visible = !layer.visible;
      }
      renderLayerTimeline();
      renderNow();
    });

    const meta = document.createElement('div');
    meta.className = 'track-meta';
    const parentNote = layer.parentId ? ' ↳' : '';
    meta.innerHTML = `<span class="badge">${layer.badge}</span><span class="name">${layer.name}${parentNote}</span>`;

    const barTrack = document.createElement('div');
    barTrack.className = 'track-bar-wrap';

    const left = (layer.inTime / comp.settings.durationSec) * 100;
    const width = ((layer.outTime - layer.inTime) / comp.settings.durationSec) * 100;
    const bar = document.createElement('div');
    bar.className = 'track-bar';
    bar.style.left = `${left}%`;
    bar.style.width = `${width}%`;
    bar.style.background = layer.kind === 'audio' ? 'rgba(168, 85, 247, 0.25)' : layer.colorHex;

    if (layer.kind === 'audio' && layer.assetId) {
      const asset = comp.assets.find((a) => a.id === layer.assetId);
      if (asset?.waveformPeaks && asset.waveformPeaks.length > 0) {
        bar.style.display = 'flex';
        bar.style.alignItems = 'center';
        bar.style.gap = '1px';
        bar.style.padding = '0 2px';
        for (const pk of asset.waveformPeaks) {
          const spike = document.createElement('span');
          spike.style.flex = '1';
          spike.style.height = `${Math.max(18, Math.round(pk * 100))}%`;
          spike.style.background = '#c084fc';
          spike.style.borderRadius = '1px';
          bar.appendChild(spike);
        }
      }
    }

    const head = document.createElement('div');
    head.className = 'playhead-line';
    head.style.left = `${(currentTime / comp.settings.durationSec) * 100}%`;

    barTrack.appendChild(bar);
    barTrack.appendChild(head);
    row.appendChild(eyeBtn);
    row.appendChild(meta);
    row.appendChild(barTrack);

    row.addEventListener('click', () => {
      activeLayerId = layer.id;
      syncActiveLayerControls();
      if (layer.kind === 'adjustment') switchDock('shaders');
      else if (layer.kind === 'text') switchDock('expr');
      else if (layer.kind === 'audio') switchDock('audio');
      else if (layer.kind === 'image' || layer.kind === 'video') switchDock('transform');
      renderLayerTimeline();
    });

    host.appendChild(row);
  }
}

function renderMediaBin(): void {
  const bin = document.getElementById('mediaBinList')!;
  if (comp.assets.length === 0) {
    bin.innerHTML = `<div style="color:var(--muted);font-size:12px;">No imported media yet. Import Video, Image, or Audio files or generate samples.</div>`;
    return;
  }

  bin.innerHTML = '';
  for (const asset of comp.assets) {
    const item = document.createElement('div');
    item.className = 'track-row';
    item.style.justifyContent = 'space-between';

    const info = document.createElement('div');
    info.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
    const badge = asset.kind === 'audio' ? 'AUD' : asset.kind === 'video' ? 'VID' : 'IMG';
    const metaStr = asset.kind === 'audio'
      ? `${asset.durationSec.toFixed(1)}s`
      : `${asset.width}x${asset.height}`;
    info.innerHTML = `
      <span class="badge">${badge}</span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${asset.name}</span>
      <span class="mono" style="color:var(--muted);font-size:11px;">${metaStr}</span>
    `;

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.textContent = '+ Layer';
    addBtn.addEventListener('click', () => addAssetAsLayer(asset));

    item.appendChild(info);
    item.appendChild(addBtn);
    bin.appendChild(item);
  }
}

function addAssetAsLayer(asset: MediaAsset): void {
  const layer = createMediaLayer(asset, comp);
  if (asset.kind === 'audio') {
    comp.layers.unshift(layer);
  } else {
    const insertAt = Math.min(2, comp.layers.length);
    comp.layers.splice(insertAt, 0, layer);
    wireLayerIntoGraph(comp.effectGraph, layer.id, layer.name);
  }

  activeLayerId = layer.id;
  syncActiveLayerControls();
  renderLayerTimeline();
  nodeGraphView.render();
  renderNow();
}

async function handleImportedFiles(files: FileList | null): Promise<void> {
  if (!files || files.length === 0) return;
  const mediaStatus = document.getElementById('mediaStatus')!;
  for (const file of Array.from(files)) {
    try {
      mediaStatus.textContent = `Importing ${file.name}...`;
      if (file.type.startsWith('audio/')) {
        const asset = await audioEngine.importAudioFile(file);
        comp.assets.push(asset);
        addAssetAsLayer(asset);
        mediaStatus.textContent = `Added audio "${asset.name}" (${asset.durationSec.toFixed(1)}s) to mixer.`;
      } else {
        const asset = await mediaManager.importFile(file, compositor);
        comp.assets.push(asset);
        addAssetAsLayer(asset);
        mediaStatus.textContent = `Added "${asset.name}" (${asset.width}x${asset.height}) to timeline & node graph.`;
      }
    } catch (err) {
      mediaStatus.textContent = err instanceof Error ? err.message : String(err);
    }
  }
  renderMediaBin();
}

function updatePlayheadUI(): void {
  const pct = `${(currentTime / comp.settings.durationSec) * 100}%`;
  document.querySelectorAll<HTMLElement>('.playhead-line').forEach((el) => {
    el.style.left = pct;
  });
  document.getElementById('timecodeReadout')!.textContent = `00:0${currentTime.toFixed(2)}`;
  (document.getElementById('timeScrubber') as HTMLInputElement).value = currentTime.toFixed(2);

  const exprRes = evaluateExpression(getTextLayer().expression, currentTime);
  document.getElementById('exprDeltaReadout')!.textContent =
    `Δx:${exprRes.positionOffset.x.toFixed(1)} Δy:${exprRes.positionOffset.y.toFixed(1)}`;
}

function renderNow(): void {
  mediaManager.syncVideosForPlayback(comp, currentTime, compositor);
  audioEngine.syncPlayback(comp, currentTime, isPlaying && !isExporting);
  compositor.render(comp, currentTime);
  updatePlayheadUI();
}

function switchDock(tab: string): void {
  document.querySelectorAll<HTMLElement>('[data-dock]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dock === tab);
  });
  document.querySelectorAll<HTMLElement>('.dock-pane').forEach((pane) => {
    pane.classList.toggle('hidden', pane.id !== `pane-${tab}`);
  });
  if (tab === 'nodes') {
    nodeGraphView.render();
  } else if (tab === 'audio') {
    syncAudioControls();
  }
}

function updatePipelineBadge(): void {
  const btn = document.getElementById('pipelineModeBtn')!;
  const chk = document.getElementById('graphEnabledCheck') as HTMLInputElement;
  chk.checked = comp.effectGraph.enabled;
  btn.textContent = comp.effectGraph.enabled ? 'Mode: Node Graph' : 'Mode: Timeline Stack';
  btn.classList.toggle('active', comp.effectGraph.enabled);
}

// ---------- Initialize Node Graph View ----------
const nodeGraphView = new NodeGraphView({
  stageEl: document.getElementById('ngStage')!,
  svgEl: document.getElementById('ngEdgesSvg') as unknown as SVGSVGElement,
  nodesLayerEl: document.getElementById('ngNodesLayer')!,
  inspectorEl: document.getElementById('ngInspector')!,
  statusEl: document.getElementById('ngStatus')!,
  getComp: () => comp,
  onChanged: () => renderNow(),
});

// ---------- Wire Controls ----------
document.querySelectorAll<HTMLElement>('[data-dock]').forEach((btn) => {
  btn.addEventListener('click', () => switchDock(btn.dataset.dock!));
});

const playBtn = document.getElementById('playToggleBtn')!;
playBtn.addEventListener('click', () => {
  audioEngine.unlock();
  isPlaying = !isPlaying;
  playBtn.textContent = isPlaying ? '❚❚ Pause' : '▶ Play';
  renderNow();
});

document.getElementById('resetBtn')!.addEventListener('click', () => {
  currentTime = 0;
  audioEngine.stopAll();
  renderNow();
});

document.getElementById('timeScrubber')!.addEventListener('input', (e) => {
  isPlaying = false;
  playBtn.textContent = '▶ Play';
  currentTime = parseFloat((e.target as HTMLInputElement).value);
  audioEngine.stopAll();
  renderNow();
});

document.getElementById('pipelineModeBtn')!.addEventListener('click', () => {
  comp.effectGraph.enabled = !comp.effectGraph.enabled;
  updatePipelineBadge();
  renderNow();
});

document.getElementById('graphEnabledCheck')!.addEventListener('change', (e) => {
  comp.effectGraph.enabled = (e.target as HTMLInputElement).checked;
  updatePipelineBadge();
  renderNow();
});

document.getElementById('aspectSelect')!.addEventListener('change', (e) => {
  const preset = (e.target as HTMLSelectElement).value as AspectPreset;
  const dims = getAspectDimensions(preset);
  comp.settings.width = dims.width;
  comp.settings.height = dims.height;
  const cx = dims.width * 0.5;
  const cy = dims.height * 0.5;
  const prism = comp.layers.find((l) => l.id === 'shape-prism');
  if (prism) {
    prism.transform.position[0].value = { x: cx - dims.width * 0.14, y: cy };
    prism.transform.position[1].value = { x: cx + dims.width * 0.14, y: cy - dims.height * 0.05 };
    prism.transform.position[2].value = { x: cx - dims.width * 0.14, y: cy };
  }
  for (const l of comp.layers) {
    if (l.kind === 'image' || l.kind === 'video') {
      l.transform.position[0].value = { x: cx, y: cy };
    }
  }
  renderNow();
});

document.getElementById('proxySelect')!.addEventListener('change', (e) => {
  comp.settings.proxyScale = parseFloat((e.target as HTMLSelectElement).value);
  renderNow();
});

// Active Layer Transform Controls
document.getElementById('scaleSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('scaleReadout')!.textContent = `${v}%`;
  const layer = getActiveLayer();
  if (layer.transform.scale.length >= 3) {
    layer.transform.scale[0].value = { x: v * 0.85, y: v * 0.85 };
    layer.transform.scale[1].value = { x: v * 1.15, y: v * 1.15 };
    layer.transform.scale[2].value = { x: v * 0.85, y: v * 0.85 };
  } else {
    layer.transform.scale.forEach((k) => { k.value = { x: v, y: v }; });
  }
  renderNow();
});

document.getElementById('rotSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('rotReadout')!.textContent = `${v}°`;
  const layer = getActiveLayer();
  if (layer.transform.rotationDeg.length >= 3) {
    layer.transform.rotationDeg[0].value = v;
    layer.transform.rotationDeg[1].value = v + 60;
    layer.transform.rotationDeg[2].value = v;
  } else {
    layer.transform.rotationDeg.forEach((k) => { k.value = v; });
  }
  renderNow();
});

document.getElementById('opacitySlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('opacityReadout')!.textContent = `${v}%`;
  getActiveLayer().transform.opacity[0].value = v;
  renderNow();
});

document.querySelectorAll<HTMLElement>('[data-easing]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const easing = btn.dataset.easing as EasingKind;
    const layer = getActiveLayer();
    layer.transform.position.forEach((k) => { k.easing = easing; });
    layer.transform.scale.forEach((k) => { k.easing = easing; });
    document.querySelectorAll('[data-easing]').forEach((b) => b.classList.toggle('active', b === btn));
    renderNow();
  });
});

document.querySelectorAll<HTMLElement>('[data-fit]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const layer = getActiveLayer();
    layer.mediaFit = btn.dataset.fit as MediaFitMode;
    document.querySelectorAll('[data-fit]').forEach((b) => b.classList.toggle('active', b === btn));
    renderNow();
  });
});

// Masks & Blend
document.querySelectorAll<HTMLElement>('[data-blend]').forEach((btn) => {
  btn.addEventListener('click', () => {
    getActiveLayer().blendMode = btn.dataset.blend as BlendMode;
    document.querySelectorAll('[data-blend]').forEach((b) => b.classList.toggle('active', b === btn));
    renderNow();
  });
});

document.querySelectorAll<HTMLElement>('[data-mask]').forEach((btn) => {
  btn.addEventListener('click', () => {
    getActiveLayer().mask.shape = btn.dataset.mask as MaskShape;
    document.querySelectorAll('[data-mask]').forEach((b) => b.classList.toggle('active', b === btn));
    renderNow();
  });
});

document.getElementById('featherSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('featherReadout')!.textContent = `${v}px`;
  getActiveLayer().mask.featherPx = v;
  renderNow();
});

document.getElementById('maskInvertCheck')!.addEventListener('change', (e) => {
  getActiveLayer().mask.invert = (e.target as HTMLInputElement).checked;
  renderNow();
});

// Audio Mixer Controls
const audioFileInput = document.getElementById('audioFileInput') as HTMLInputElement;
document.getElementById('importAudioBtn')!.addEventListener('click', () => {
  audioEngine.unlock();
  audioFileInput.click();
});
audioFileInput.addEventListener('change', () => {
  void handleImportedFiles(audioFileInput.files);
  audioFileInput.value = '';
});

document.getElementById('addSynthBeatBtn')!.addEventListener('click', async () => {
  audioEngine.unlock();
  const asset = await audioEngine.createSampleSynthAsset(comp.settings.durationSec);
  comp.assets.push(asset);
  addAssetAsLayer(asset);
  renderMediaBin();
  syncAudioControls();
  document.getElementById('mediaStatus')!.textContent = `Generated "${asset.name}" and added to audio mixer.`;
});

document.getElementById('audioMuteCheck')!.addEventListener('change', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud?.audio) return;
  aud.audio.muted = (e.target as HTMLInputElement).checked;
  audioEngine.stopAll();
  renderLayerTimeline();
  renderNow();
});

document.getElementById('audioGainSlider')!.addEventListener('input', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud?.audio) return;
  const pct = parseFloat((e.target as HTMLInputElement).value);
  aud.audio.gainLinear = pct / 100;
  document.getElementById('audioGainReadout')!.textContent = `${pct}%`;
  renderNow();
});

document.getElementById('audioPanSlider')!.addEventListener('input', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud?.audio) return;
  const pan = parseFloat((e.target as HTMLInputElement).value);
  aud.audio.pan = pan;
  document.getElementById('audioPanReadout')!.textContent = pan.toFixed(2);
  renderNow();
});

document.getElementById('audioFadeInSlider')!.addEventListener('input', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud?.audio) return;
  const v = parseFloat((e.target as HTMLInputElement).value);
  aud.audio.fadeInSec = v;
  document.getElementById('audioFadeInReadout')!.textContent = `${v.toFixed(2)}s`;
  renderNow();
});

document.getElementById('audioFadeOutSlider')!.addEventListener('input', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud?.audio) return;
  const v = parseFloat((e.target as HTMLInputElement).value);
  aud.audio.fadeOutSec = v;
  document.getElementById('audioFadeOutReadout')!.textContent = `${v.toFixed(2)}s`;
  renderNow();
});

document.getElementById('audioTrimSlider')!.addEventListener('input', (e) => {
  const aud = getActiveAudioLayer();
  if (!aud) return;
  const v = parseFloat((e.target as HTMLInputElement).value);
  aud.mediaTrimStart = v;
  document.getElementById('audioTrimReadout')!.textContent = `${v.toFixed(2)}s`;
  audioEngine.stopAll();
  renderNow();
});

// Shaders
document.getElementById('chromaSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('chromaReadout')!.textContent = `${v}px`;
  comp.effects.chromaticAberrationPx = v;
  renderNow();
});

document.getElementById('glowSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('glowReadout')!.textContent = `${Math.round(v * 100)}%`;
  comp.effects.glowIntensity = v;
  renderNow();
});

document.getElementById('vignetteSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('vignetteReadout')!.textContent = `${Math.round(v * 100)}%`;
  comp.effects.vignetteStrength = v;
  renderNow();
});

document.getElementById('grainSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('grainReadout')!.textContent = `${Math.round(v * 100)}%`;
  comp.effects.filmGrain = v;
  renderNow();
});

// Expressions
document.querySelectorAll<HTMLElement>('[data-expr]').forEach((btn) => {
  btn.addEventListener('click', () => {
    getTextLayer().expression.mode = btn.dataset.expr as ExpressionMode;
    document.querySelectorAll('[data-expr]').forEach((b) => b.classList.toggle('active', b === btn));
    renderNow();
  });
});

document.getElementById('exprFreqSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('exprFreqReadout')!.textContent = `${v}Hz`;
  getTextLayer().expression.freq = v;
  renderNow();
});

document.getElementById('exprAmpSlider')!.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  document.getElementById('exprAmpReadout')!.textContent = `${v}px`;
  getTextLayer().expression.amp = v;
  renderNow();
});

document.getElementById('titleTextInput')!.addEventListener('input', (e) => {
  getTextLayer().textContent = (e.target as HTMLInputElement).value || 'KINETIC FX';
  renderNow();
});

// Media Import Controls + Drag-and-Drop
const fileInput = document.getElementById('mediaFileInput') as HTMLInputElement;
document.getElementById('importMediaBtn')!.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  void handleImportedFiles(fileInput.files);
  fileInput.value = '';
});

document.getElementById('addSampleMediaBtn')!.addEventListener('click', () => {
  const asset = mediaManager.createSampleHudAsset(compositor);
  comp.assets.push(asset);
  addAssetAsLayer(asset);
  renderMediaBin();
  document.getElementById('mediaStatus')!.textContent = `Added "${asset.name}" sample plate to timeline & node graph.`;
});

const stageWrap = document.getElementById('stageDropZone')!;
stageWrap.addEventListener('dragover', (e) => {
  e.preventDefault();
  stageWrap.classList.add('drag-over');
});
stageWrap.addEventListener('dragleave', () => stageWrap.classList.remove('drag-over'));
stageWrap.addEventListener('drop', (e) => {
  e.preventDefault();
  stageWrap.classList.remove('drag-over');
  void handleImportedFiles(e.dataTransfer?.files ?? null);
});

// Node Graph Add Buttons
document.getElementById('ngAddGradeBtn')!.addEventListener('click', () => nodeGraphView.addNode('colorGrade', 'Color Grade'));
document.getElementById('ngAddMaskBtn')!.addEventListener('click', () => nodeGraphView.addNode('sdfMask', 'SDF Mask'));
document.getElementById('ngAddFxBtn')!.addEventListener('click', () => nodeGraphView.addNode('chromaticBlur', 'Chroma FX'));
document.getElementById('ngAddBlendBtn')!.addEventListener('click', () => nodeGraphView.addNode('blendMerge', 'Blend Mix'));

// ---------- Streaming FFmpeg MP4 + Native Android MediaCodec Export ----------
interface AndroidCompositorBridge {
  hasNativeExport?: () => boolean;
  startNativeExport?: (w: number, h: number, fps: number, hasAudio: boolean) => string;
  pushNativeVideoFrame?: (b64Rgba: string, frameIndex: number) => string;
  pushNativeAudioPcm?: (b64Pcm16: string) => string;
  finishNativeExport?: (fileName: string) => string;
  shareExportedVideo?: (uriOrPath: string) => void;
}

function getAndroidBridge(): AndroidCompositorBridge | null {
  const win = window as unknown as { AndroidCompositor?: AndroidCompositorBridge };
  return win.AndroidCompositor?.hasNativeExport?.() ? win.AndroidCompositor : null;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

const exportBtn = document.getElementById('exportMp4Btn') as HTMLButtonElement;
const shareBtn = document.getElementById('shareMp4Btn') as HTMLButtonElement;
const exportModePill = document.getElementById('exportModePill')!;
const exportStatus = document.getElementById('exportStatus')!;
let lastSavedAndroidUri = '';

const initialBridge = getAndroidBridge();
if (initialBridge) {
  exportModePill.textContent = 'Backend: Android MediaCodec (Hardware H.264 + AAC)';
}

shareBtn.addEventListener('click', () => {
  const bridge = getAndroidBridge();
  if (bridge?.shareExportedVideo && lastSavedAndroidUri) {
    bridge.shareExportedVideo(lastSavedAndroidUri);
  }
});

exportBtn.addEventListener('click', async () => {
  if (isExporting) return;
  isExporting = true;
  const wasPlaying = isPlaying;
  isPlaying = false;
  audioEngine.stopAll();
  exportBtn.disabled = true;
  shareBtn.classList.add('hidden');

  try {
    const fps = parseInt((document.getElementById('exportFpsSelect') as HTMLSelectElement).value, 10);
    const totalFrames = Math.round(comp.settings.durationSec * fps);
    const bridge = getAndroidBridge();

    if (bridge?.startNativeExport && bridge.pushNativeVideoFrame && bridge.finishNativeExport) {
      exportStatus.textContent = 'Mixing audio tracks for Android MediaCodec...';
      const pcmBytes = await audioEngine.renderMixedPcm16(comp);
      const hasAudio = Boolean(pcmBytes && pcmBytes.byteLength > 0);

      const startInfo = JSON.parse(
        bridge.startNativeExport(comp.settings.width, comp.settings.height, fps, hasAudio)
      ) as { ok: boolean; error?: string };
      if (!startInfo.ok) throw new Error(startInfo.error || 'Native export init failed');

      for (let i = 0; i < totalFrames; i++) {
        const t = (i / totalFrames) * comp.settings.durationSec;
        await mediaManager.seekVideosForExport(comp, t, compositor);
        const rgba = compositor.captureFrameRGBA(comp, t);
        const frameRes = JSON.parse(
          bridge.pushNativeVideoFrame(uint8ToBase64(rgba), i)
        ) as { ok: boolean; error?: string };
        if (!frameRes.ok) throw new Error(frameRes.error || `Frame ${i} encode failed`);

        exportStatus.textContent = `Hardware encoding frame ${i + 1} / ${totalFrames}...`;
        await new Promise((r) => setTimeout(r, 0));
      }

      if (pcmBytes && bridge.pushNativeAudioPcm) {
        exportStatus.textContent = 'Encoding AAC audio track...';
        const chunkBytes = 176400; // 1s of 44.1kHz stereo 16-bit PCM
        for (let off = 0; off < pcmBytes.byteLength; off += chunkBytes) {
          const slice = pcmBytes.subarray(off, Math.min(pcmBytes.byteLength, off + chunkBytes));
          const audRes = JSON.parse(bridge.pushNativeAudioPcm(uint8ToBase64(slice))) as {
            ok: boolean;
            error?: string;
          };
          if (!audRes.ok) throw new Error(audRes.error || 'Native AAC audio encode failed');
        }
      }

      exportStatus.textContent = 'Finalizing MP4 via MediaMuxer...';
      const fin = JSON.parse(bridge.finishNativeExport(`${comp.settings.name}.mp4`)) as {
        ok: boolean;
        uri?: string;
        location?: string;
        sizeBytes?: number;
        error?: string;
      };
      if (!fin.ok) throw new Error(fin.error || 'Native MediaMuxer finish failed');

      lastSavedAndroidUri = fin.uri ?? '';
      if (lastSavedAndroidUri) shareBtn.classList.remove('hidden');
      exportStatus.textContent = `Saved ${((fin.sizeBytes ?? 0) / 1024).toFixed(1)} KB MP4 to ${fin.location ?? 'Movies'}`;
      return;
    }

    const audioPayloads = audioEngine.getExportAudioPayloads(comp);
    exportStatus.textContent = `Starting FFmpeg job (${comp.settings.width}x${comp.settings.height} @ ${fps}fps, ${audioPayloads.length} audio tracks)...`;

    const startRes = await fetch('/api/export/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        width: comp.settings.width,
        height: comp.settings.height,
        fps,
        durationSec: comp.settings.durationSec,
      }),
    });
    if (!startRes.ok) throw new Error(await startRes.text());
    const { jobId } = (await startRes.json()) as { jobId: string };

    for (let aIdx = 0; aIdx < audioPayloads.length; aIdx++) {
      const { bytes, ext, layer } = audioPayloads[aIdx];
      const q = new URLSearchParams({
        jobId,
        ext,
        inTime: String(layer.inTime),
        outTime: String(layer.outTime),
        trimStart: String(layer.mediaTrimStart ?? 0),
        gain: String(layer.audio?.gainLinear ?? 1),
        pan: String(layer.audio?.pan ?? 0),
        fadeIn: String(layer.audio?.fadeInSec ?? 0),
        fadeOut: String(layer.audio?.fadeOutSec ?? 0),
      });
      exportStatus.textContent = `Uploading audio track ${aIdx + 1} / ${audioPayloads.length}...`;
      const audRes = await fetch(`/api/export/audio?${q.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes,
      });
      if (!audRes.ok) throw new Error(await audRes.text());
    }

    for (let i = 0; i < totalFrames; i++) {
      const t = (i / totalFrames) * comp.settings.durationSec;
      await mediaManager.seekVideosForExport(comp, t, compositor);
      const rgba = compositor.captureFrameRGBA(comp, t);
      const frameRes = await fetch(`/api/export/frame?jobId=${encodeURIComponent(jobId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: rgba,
      });
      if (!frameRes.ok) throw new Error(await frameRes.text());
      exportStatus.textContent = `Encoding frame ${i + 1} / ${totalFrames}...`;
    }

    exportStatus.textContent = 'Muxing H.264 + AAC MP4 with FFmpeg...';
    const finRes = await fetch(`/api/export/finish?jobId=${encodeURIComponent(jobId)}`, {
      method: 'POST',
    });
    if (!finRes.ok) throw new Error(await finRes.text());

    const blob = await finRes.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${comp.settings.name}.mp4`;
    a.click();
    URL.revokeObjectURL(url);
    exportStatus.textContent = `Done! Exported ${(blob.size / 1024).toFixed(1)} KB MP4 (${audioPayloads.length} audio tracks).`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    exportStatus.textContent = `Export failed: ${msg}`;
  } finally {
    exportBtn.disabled = false;
    isExporting = false;
    isPlaying = wasPlaying;
    renderNow();
  }
});

// ---------- Main Animation Loop ----------
let lastTs = performance.now();
let fpsAcc = 0;
let fpsFrames = 0;

function loop(ts: number): void {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;

  fpsAcc += dt;
  fpsFrames += 1;
  if (fpsAcc >= 0.5) {
    const fps = Math.round(fpsFrames / fpsAcc);
    document.getElementById('fpsBadge')!.textContent = `${fps} FPS · WebGL2`;
    fpsAcc = 0;
    fpsFrames = 0;
  }

  if (isPlaying && !isExporting) {
    currentTime = (currentTime + dt) % comp.settings.durationSec;
    renderNow();
  }
  requestAnimationFrame(loop);
}

window.addEventListener('beforeunload', () => {
  mediaManager.disposeAll();
  audioEngine.disposeAll();
});

updatePipelineBadge();
syncActiveLayerControls();
renderMediaBin();
renderLayerTimeline();
nodeGraphView.render();
renderNow();
requestAnimationFrame(loop);
