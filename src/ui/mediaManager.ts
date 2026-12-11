import type { CompositionState, MediaAsset } from '../engine/types.ts';
import type { WebGL2Compositor } from '../renderer/webglCompositor.ts';

interface LoadedMediaEntry {
  asset: MediaAsset;
  element: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
}

export class MediaManager {
  private entries = new Map<string, LoadedMediaEntry>();

  public async importFile(file: File, compositor: WebGL2Compositor): Promise<MediaAsset> {
    const id = `asset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const objectUrl = URL.createObjectURL(file);
    const isVideo = file.type.startsWith('video/');

    if (isVideo) {
      const video = document.createElement('video');
      video.src = objectUrl;
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.preload = 'auto';

      await new Promise<void>((resolve, reject) => {
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error(`Unable to decode video file: ${file.name}`));
        };
        const cleanup = () => {
          video.removeEventListener('loadeddata', onLoaded);
          video.removeEventListener('error', onErr);
        };
        video.addEventListener('loadeddata', onLoaded);
        video.addEventListener('error', onErr);
      });

      const width = video.videoWidth || 640;
      const height = video.videoHeight || 360;
      const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5.0;
      const asset: MediaAsset = {
        id,
        name: file.name,
        kind: 'video',
        width,
        height,
        durationSec,
        objectUrl,
      };
      this.entries.set(id, { asset, element: video });
      compositor.upsertMediaTexture(id, video, width, height);
      return asset;
    }

    const img = new Image();
    img.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(`Unable to load image file: ${file.name}`));
    });

    const width = img.naturalWidth || 512;
    const height = img.naturalHeight || 512;
    const asset: MediaAsset = {
      id,
      name: file.name,
      kind: 'image',
      width,
      height,
      durationSec: 5.0,
      objectUrl,
    };
    this.entries.set(id, { asset, element: img });
    compositor.upsertMediaTexture(id, img, width, height);
    return asset;
  }

  public createSampleHudAsset(compositor: WebGL2Compositor): MediaAsset {
    const id = `sample-${Date.now().toString(36).slice(-4)}`;
    const c = document.createElement('canvas');
    c.width = 720;
    c.height = 480;
    const ctx = c.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 720, 480);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.5, '#1e3a8a');
    grad.addColorStop(1, '#701a75');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 720, 480);

    // Calibration frame & vector reticle
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.lineWidth = 4;
    ctx.strokeRect(24, 24, 672, 432);

    ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(360, 240, 110, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 34px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('MEDIA PLATE // 720x480', 360, 232);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '600 20px ui-monospace, monospace';
    ctx.fillText('READY FOR MASKING & NODE GRAPH', 360, 272);

    const asset: MediaAsset = {
      id,
      name: 'HUD_Plate.png',
      kind: 'image',
      width: 720,
      height: 480,
      durationSec: 5.0,
      objectUrl: '',
    };
    this.entries.set(id, { asset, element: c });
    compositor.upsertMediaTexture(id, c, 720, 480);
    return asset;
  }

  public syncVideosForPlayback(
    comp: CompositionState,
    compTimeSec: number,
    compositor: WebGL2Compositor
  ): void {
    for (const layer of comp.layers) {
      if (layer.kind !== 'video' || !layer.assetId || !layer.visible) continue;
      const entry = this.entries.get(layer.assetId);
      if (!entry || !(entry.element instanceof HTMLVideoElement)) continue;
      const video = entry.element;
      const dur = Math.max(0.1, entry.asset.durationSec);
      const targetTime = Math.max(0, (compTimeSec - layer.inTime) + (layer.mediaTrimStart ?? 0)) % dur;

      if (Math.abs(video.currentTime - targetTime) > 0.08 && !video.seeking) {
        video.currentTime = targetTime;
      }
      if (video.readyState >= 2) {
        compositor.upsertMediaTexture(entry.asset.id, video, entry.asset.width, entry.asset.height);
      }
    }
  }

  public async seekVideosForExport(
    comp: CompositionState,
    compTimeSec: number,
    compositor: WebGL2Compositor
  ): Promise<void> {
    for (const layer of comp.layers) {
      if (layer.kind !== 'video' || !layer.assetId || !layer.visible) continue;
      const entry = this.entries.get(layer.assetId);
      if (!entry || !(entry.element instanceof HTMLVideoElement)) continue;
      const video = entry.element;
      const dur = Math.max(0.1, entry.asset.durationSec);
      const targetTime = Math.max(0, (compTimeSec - layer.inTime) + (layer.mediaTrimStart ?? 0)) % dur;

      if (Math.abs(video.currentTime - targetTime) > 0.015) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            video.removeEventListener('seeked', onSeeked);
            resolve();
          }, 180);
          const onSeeked = () => {
            clearTimeout(timer);
            video.removeEventListener('seeked', onSeeked);
            resolve();
          };
          video.addEventListener('seeked', onSeeked);
          video.currentTime = targetTime;
        });
      }

      if (video.readyState >= 2) {
        compositor.upsertMediaTexture(entry.asset.id, video, entry.asset.width, entry.asset.height);
      }
    }
  }

  public disposeAll(): void {
    for (const entry of this.entries.values()) {
      if (entry.asset.objectUrl) {
        URL.revokeObjectURL(entry.asset.objectUrl);
      }
    }
    this.entries.clear();
  }
}
