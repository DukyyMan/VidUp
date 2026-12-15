/**
 * Preview frame providers — pooled decode elements for real-time playback.
 * Video: one pooled HTMLVideoElement per asset, drift-corrected against the
 * audio clock. Images: cached ImageBitmaps.
 * Audio for preview never comes from media elements (it comes from the Web
 * Audio mixdown), so video elements are always muted.
 */
import type { FrameProvider } from './compositor';
import { storage } from '../core/storage';

export interface PlaybackHint {
  playing: boolean;
  rate: number;   // playbackRate (>= 0)
  reverse: boolean;
}

class PreviewVideoProvider implements FrameProvider {
  private videos = new Map<string, HTMLVideoElement>();
  private bitmaps = new Map<string, ImageBitmap | null>();
  private objectUrls = new Map<string, string>();
  private seekWaiters = new Map<string, Promise<void>>();
  readonly failedAssets = new Set<string>();

  getSourceSize(assetId: string) {
    const el = this.videos.get(assetId);
    if (el && el.videoWidth) return { width: el.videoWidth, height: el.videoHeight };
    const bmp = this.bitmaps.get(assetId);
    if (bmp) return { width: bmp.width, height: bmp.height };
    return undefined; // compositor falls back to asset metadata
  }

  private async ensureElement(assetId: string): Promise<HTMLVideoElement | null> {
    let el = this.videos.get(assetId);
    if (el) return el;
    const blob = await storage.loadMedia(assetId).catch(() => undefined);
    if (!blob) { this.failedAssets.add(assetId); return null; }
    const url = URL.createObjectURL(blob);
    this.objectUrls.set(assetId, url);
    el = document.createElement('video');
    el.src = url;
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    el.addEventListener('error', () => this.failedAssets.add(assetId));
    this.videos.set(assetId, el);
    return el;
  }

  private waitSeeked(el: HTMLVideoElement, assetId: string, target: number): Promise<void> {
    const existing = this.seekWaiters.get(assetId);
    if (existing) return existing;
    const p = new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener('seeked', finish);
        resolve();
      };
      el.addEventListener('seeked', finish);
      window.setTimeout(finish, 700); // never hang the render loop on a stuck decoder
    }).finally(() => this.seekWaiters.delete(assetId));
    this.seekWaiters.set(assetId, p);
    try { el.currentTime = target; } catch { /* ignore */ }
    void target;
    return p;
  }

  /**
   * Returns a frame for the asset at `sourceTime`.
   * While playing forward, the pooled element is allowed to run freely and is
   * hard-corrected only when drift exceeds ~220 ms (smooth) — otherwise the
   * frame is pulled at exactly `sourceTime`.
   */
  async getFrame(assetId: string, sourceTime: number, clipId: string, hint?: PlaybackHint): Promise<CanvasImageSource | null> {
    void clipId;
    const blob = await storage.loadMedia(assetId).catch(() => undefined);
    // images are decoded as bitmaps (also covers GIF first frame)
    const isImage = blob?.type.startsWith('image/');
    if (isImage) {
      let bmp = this.bitmaps.get(assetId);
      if (bmp === undefined) {
        bmp = blob ? await createImageBitmap(blob).catch(() => null) : null;
        this.bitmaps.set(assetId, bmp);
      }
      return bmp;
    }
    const el = await this.ensureElement(assetId);
    if (!el) return null;
    if (this.failedAssets.has(assetId)) return null;

    const t = Math.max(0, sourceTime);
    const playing = hint?.playing ?? false;
    const reverse = hint?.reverse ?? false;
    const rate = Math.max(0.01, hint?.rate ?? 1);

    if (playing && !reverse) {
      el.playbackRate = rate;
      if (el.paused) { try { await el.play(); } catch { /* autoplay restrictions — frame may lag */ } }
      if (Math.abs(el.currentTime - t) > 0.22) {
        try { el.currentTime = t; } catch { /* ignore */ }
      }
      return el;
    }
    if (reverse && playing) {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - t) > 0.05) {
        await this.waitSeeked(el, assetId, t);
      }
      return el;
    }
    // paused scrub — pull the exact frame
    if (Math.abs(el.currentTime - t) > 1 / 240) {
      await this.waitSeeked(el, assetId, t);
    }
    if (!el.paused) el.pause();
    return el;
  }

  releaseAll() {
    for (const el of this.videos.values()) {
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* ignore */ }
    }
    this.videos.clear();
    for (const url of this.objectUrls.values()) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    for (const bmp of this.bitmaps.values()) bmp?.close();
    this.bitmaps.clear();
  }
}

export const previewProvider = new PreviewVideoProvider();
