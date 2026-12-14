/**
 * Media probing: metadata, thumbnails, waveform peaks, content hashing,
 * and an image-sequence → WebM converter (canvas.captureStream + MediaRecorder).
 * Everything here is local — no network, no services.
 */
import type { MediaKind } from '../core/types';

export function mediaKindForFile(file: File): MediaKind | null {
  const t = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/')) return 'image';
  if (/\.(mp4|mov|webm|mkv|avi|m4v|mpg|mpeg|mts|m2ts)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff|aif|wma)$/i.test(name)) return 'audio';
  if (/\.(png|jpe?g|webp|gif|bmp|svg|avif|tiff?)$/i.test(name)) return 'image';
  return null;
}

export interface ProbeResult {
  duration: number;
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  channels: number;
}

const IMG_EXT = /\.(png|jpe?g|webp|bmp|tiff?|avif)$/i;

export async function probeFile(file: File, kind: MediaKind, _assetId?: string): Promise<ProbeResult> {
  if (kind === 'image') {
    const bmp = await createImageBitmap(file);
    const res = { duration: 5, width: bmp.width, height: bmp.height, fps: 0, sampleRate: 0, channels: 0 };
    bmp.close();
    return res;
  }
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'video') {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.src = url;
      const meta = await withTimeout(new Promise<ProbeResult>((resolve, reject) => {
        const to = window.setTimeout(() => reject(new Error('Timeout reading video metadata — the codec may not be supported by this browser.')), 15000);
        v.onloadedmetadata = () => {
          window.clearTimeout(to);
          resolve({ duration: isFinite(v.duration) ? v.duration : 0, width: v.videoWidth, height: v.videoHeight, fps: 0, sampleRate: 0, channels: 0 });
        };
        v.onerror = () => {
          window.clearTimeout(to);
          reject(new Error('This video file cannot be decoded by the browser (unsupported codec or corrupt file).'));
        };
      }), 16000, 'Timeout reading video metadata');
      // best-effort frame rate detection via requestVideoFrameCallback
      try {
        meta.fps = await detectFps(v);
      } catch { /* fps unknown — fine */ }
      v.removeAttribute('src');
      v.load();
      return meta;
    }
    // audio
    const arrayBuf = await file.arrayBuffer();
    const scratch = new OfflineAudioContext(1, 1, 8000);
    const decoded = await scratch.decodeAudioData(arrayBuf.slice(0));
    return { duration: decoded.duration, width: 0, height: 0, fps: 0, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function detectFps(v: HTMLVideoElement): Promise<number> {
  return new Promise((resolve, reject) => {
    if (!('requestVideoFrameCallback' in v)) { reject(new Error('rvfc unavailable')); return; }
    let frames = 0;
    let first = 0;
    const vfc = (_now: number, md: { mediaTime: number }) => {
      if (!first) first = md.mediaTime;
      frames++;
      const elapsed = md.mediaTime - first;
      if (elapsed >= 1 || frames > 90) {
        v.pause();
        const fps = elapsed > 0.2 ? frames / elapsed : 0;
        // snap to common rates
        const common = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
        const snapped = common.reduce((best, r) => Math.abs(r - fps) < Math.abs(best - fps) ? r : best, common[0]);
        resolve(Math.abs(snapped - fps) / snapped < 0.08 ? snapped : Math.round(fps));
      } else {
        v.requestVideoFrameCallback(vfc);
      }
    };
    v.muted = true;
    v.playbackRate = 1;
    const p = v.play();
    if (p) p.catch(reject);
    v.requestVideoFrameCallback(vfc);
    window.setTimeout(() => { if (frames === 0) reject(new Error('fps detection failed')); }, 4000);
  });
}

export async function generateThumbnail(file: File | Blob, kind: MediaKind, _assetId: string): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'image') {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 320 / bmp.width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(bmp.width * scale));
      canvas.height = Math.max(2, Math.round(bmp.height * scale));
      canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      return canvas.toDataURL('image/jpeg', 0.72);
    }
    if (kind === 'video') {
      const v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      v.src = url;
      const thumb = await new Promise<string | null>((resolve) => {
        const to = window.setTimeout(() => resolve(null), 8000);
        v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) * 0.1); };
        v.onseeked = () => {
          try {
            const scale = Math.min(1, 320 / Math.max(1, v.videoWidth));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(2, Math.round(v.videoWidth * scale));
            canvas.height = Math.max(2, Math.round(v.videoHeight * scale));
            canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height);
            window.clearTimeout(to);
            resolve(canvas.toDataURL('image/jpeg', 0.72));
          } catch { window.clearTimeout(to); resolve(null); }
        };
        v.onerror = () => { window.clearTimeout(to); resolve(null); };
      });
      v.removeAttribute('src');
      v.load();
      return thumb;
    }
    return null; // audio has no visual thumbnail
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function computeWaveformPeaks(file: File | Blob, targetPeaks = 1600): Promise<Float32Array | null> {
  try {
    const arrayBuf = await file.arrayBuffer();
    const scratch = new OfflineAudioContext(1, 1, 8000);
    const decoded = await scratch.decodeAudioData(arrayBuf);
    const ch0 = decoded.getChannelData(0);
    const len = ch0.length;
    if (!len) return null;
    const peaks = new Float32Array(targetPeaks);
    const step = len / targetPeaks;
    for (let i = 0; i < targetPeaks; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(len, Math.floor((i + 1) * step));
      let max = 0;
      // stride sampling for speed on huge files
      const stride = Math.max(1, Math.floor((end - start) / 256));
      for (let j = start; j < end; j += stride) {
        const a = Math.abs(ch0[j]);
        if (a > max) max = a;
      }
      peaks[i] = max;
    }
    return peaks;
  } catch {
    return null; // undecodable audio — caller shows no waveform
  }
}

export async function quickHash(file: File): Promise<string> {
  const sizeBuf = new Uint8Array(8);
  const view = new DataView(sizeBuf.buffer);
  view.setBigUint64(0, BigInt(file.size));
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, 1024 * 1024)).arrayBuffer());
  const merged = new Uint8Array(sizeBuf.length + head.length);
  merged.set(sizeBuf, 0);
  merged.set(head, sizeBuf.length);
  try {
    const digest = await crypto.subtle.digest('SHA-256', merged);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // crypto.subtle unavailable (non-secure context) — fall back to size+name heuristic
    return `fallback:${file.size}:${file.name}`;
  }
}

/** Group files into numbered image-sequence runs: name_0001.png ... name_0042.png */
export function detectImageSequences(files: File[]): { sequences: File[][]; singles: File[] } {
  interface Entry { file: File; prefix: string; num: number; ext: string }
  const entries: Entry[] = [];
  const singles: File[] = [];
  for (const f of files) {
    const m = f.name.match(/^(.*?)(\d{2,6})(\.[^.]+)$/);
    if (m && IMG_EXT.test(f.name)) {
      entries.push({ file: f, prefix: m[1], num: parseInt(m[2], 10), ext: m[3].toLowerCase() });
    } else {
      singles.push(f);
    }
  }
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const key = `${e.prefix}|${e.ext}`;
    const g = groups.get(key) ?? [];
    g.push(e);
    groups.set(key, g);
  }
  const sequences: File[][] = [];
  for (const g of groups.values()) {
    if (g.length < 3) { singles.push(...g.map(x => x.file)); continue; }
    g.sort((a, b) => a.num - b.num);
    // ensure consecutiveness (allow exactly consecutive runs)
    let run: Entry[] = [g[0]];
    for (let i = 1; i < g.length; i++) {
      if (g[i].num === run[run.length - 1].num + 1) run.push(g[i]);
      else {
        if (run.length >= 3) sequences.push(run.map(x => x.file)); else singles.push(...run.map(x => x.file));
        run = [g[i]];
      }
    }
    if (run.length >= 3) sequences.push(run.map(x => x.file)); else singles.push(...run.map(x => x.file));
  }
  return { sequences, singles };
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(message)), ms);
    p.then(v => { window.clearTimeout(t); resolve(v); }, e => { window.clearTimeout(t); reject(e); });
  });
}

/**
 * Convert an image sequence to a WebM clip by rendering frames to canvas and
 * capturing via MediaRecorder. Real-time by nature (duration == wall time).
 * Falls back to null when captureStream/MediaRecorder are unavailable.
 */
export async function imageSequenceToWebm(
  frames: File[],
  fps: number,
  onProgress?: (done: number, total: number) => void,
): Promise<Blob | null> {
  if (typeof HTMLCanvasElement === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const first = await createImageBitmap(frames[0]);
  canvas.width = first.width;
  canvas.height = first.height;
  first.close();
  const ctx = canvas.getContext('2d')!;
  const stream = (canvas as HTMLCanvasElement & { captureStream(f: number): MediaStream }).captureStream(fps);
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return null;
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = () => reject(new Error('MediaRecorder failed while converting image sequence'));
  });
  recorder.start(100);
  const frameMs = 1000 / fps;
  for (let i = 0; i < frames.length; i++) {
    const bmp = await createImageBitmap(frames[i]);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    onProgress?.(i + 1, frames.length);
    await new Promise(r => window.setTimeout(r, frameMs));
  }
  recorder.stop();
  return stopped;
}
