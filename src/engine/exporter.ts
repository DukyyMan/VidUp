/**
 * Export pipeline: timeline → canvas frames (mediabunny-decoded sources) →
 * WebCodecs H.264/VP9/AV1 encode → MP4/WebM mux (mediabunny) + Web Audio mixdown.
 *
 * The exported file is rendered frame-by-frame from the project model — it is
 * NOT a capture of the preview window.
 */
import {
  Input, ALL_FORMATS, BlobSource, CanvasSink, Output, BufferTarget,
  Mp4OutputFormat, WebMOutputFormat, CanvasSource, AudioBufferSource, Quality,
  type InputVideoTrack,
} from 'mediabunny';
import type { Project, Timeline, ExportSettings } from '../core/types';
import { timelineDuration } from '../core/types';
import { renderScene, type FrameProvider } from './compositor';
import { renderMixdown, clearAudioCaches } from './audioEngine';
import { clearEchoCache } from './effectsFx';
import { storage } from '../core/storage';
import type { ParsedLut } from '../core/lut';

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'finalizing' | 'done' | 'cancelled' | 'error';
  frame: number;
  totalFrames: number;
  message?: string;
  startedAt: number;
}

let cancelRequested = false;
export function cancelExport() { cancelRequested = true; }
export class ExportCancelled extends Error { constructor() { super('Export cancelled'); this.name = 'ExportCancelled'; } }

interface ClipDecoderState {
  input: Input;
  sink: CanvasSink;
  iterator: AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number; duration: number }, void, unknown>;
  pending: { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number; duration: number } | null;
  current: { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number; duration: number } | null;
  lastRequested: number;
}

export class ExportFrameProvider implements FrameProvider {
  private states = new Map<string, ClipDecoderState>();
  private imageCache = new Map<string, ImageBitmap | null>();
  private sizes = new Map<string, { width: number; height: number }>();
  private opened: Promise<void>[] = [];

  constructor(private project: Project) {
    for (const asset of project.media) {
      if (asset.width > 0 && asset.height > 0) this.sizes.set(asset.id, { width: asset.width, height: asset.height });
    }
  }
  getSourceSize(assetId: string) { return this.sizes.get(assetId); }

  private async ensureDecoder(assetId: string, t: number, clipId: string): Promise<ClipDecoderState | null> {
    const key = clipId;
    const existing = this.states.get(key);
    if (existing && t >= existing.lastRequested - 1e-6) return existing;
    // fresh decoder state (backward jump or first call)
    if (existing) { try { await existing.input.dispose(); } catch { /* already dead */ } this.states.delete(key); }
    const blob = await storage.loadMedia(assetId).catch(() => undefined);
    if (!blob) return null;
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack().catch(() => null);
    if (!track) { try { await input.dispose(); } catch { /* ignore */ } return null; }
    const sink = new CanvasSink(track as InputVideoTrack, { poolSize: 2 });
    const st: ClipDecoderState = {
      input, sink,
      iterator: sink.canvases(Math.max(0, t - 3)),
      pending: null, current: null, lastRequested: t,
    };
    this.states.set(key, st);
    return st;
  }

  async getFrame(assetId: string, sourceTime: number, clipId: string): Promise<CanvasImageSource | null> {
    const asset = this.project.media.find(m => m.id === assetId);
    if (asset?.kind === 'image') {
      let bmp = this.imageCache.get(assetId);
      if (bmp === undefined) {
        const blob = await storage.loadMedia(assetId).catch(() => null);
        bmp = blob ? await createImageBitmap(blob).catch(() => null) : null;
        this.imageCache.set(assetId, bmp);
      }
      return bmp;
    }
    const t = Math.max(0, sourceTime);
    const st = await this.ensureDecoder(assetId, t, clipId);
    if (!st) return null;
    st.lastRequested = t;
    // advance the iterator until `current` is the last frame ≤ t and `pending` is the next one (> t)
    for (;;) {
      if (st.pending) {
        if (st.pending.timestamp <= t) {
          st.current = st.pending;
          const nxt = await st.iterator.next();
          st.pending = nxt.done ? null : nxt.value;
          continue;
        }
        break;
      }
      const nxt = await st.iterator.next();
      if (nxt.done) break;
      if (nxt.value.timestamp <= t) st.current = nxt.value;
      else { st.pending = nxt.value; break; }
    }
    return (st.current?.canvas ?? null) as CanvasImageSource | null;
  }

  async dispose() {
    for (const st of this.states.values()) {
      try { await st.input.dispose(); } catch { /* ignore */ }
    }
    this.states.clear();
    for (const bmp of this.imageCache.values()) bmp?.close();
    this.imageCache.clear();
  }
}

async function preloadLuts(project: Project): Promise<Map<string, ParsedLut>> {
  const map = new Map<string, ParsedLut>();
  const ids = new Set<string>();
  for (const tl of project.timelines) {
    for (const clip of tl.clips) {
      for (const ef of clip.effects) {
        if (ef.type === 'lut' && typeof ef.params.lutId === 'string' && ef.params.lutId) ids.add(ef.params.lutId);
      }
    }
  }
  for (const id of ids) {
    const lut = await storage.loadLut(id);
    if (lut) map.set(id, lut);
  }
  return map;
}

export interface ExportResult {
  blob: Blob;
  mimeType: string;
  fileName: string;
  durationSeconds: number;
  sizeBytes: number;
}

export async function exportTimeline(
  project: Project,
  timeline: Timeline,
  settings: ExportSettings,
  onProgress: (p: ExportProgress) => void,
): Promise<ExportResult> {
  cancelRequested = false;
  clearEchoCache();     // don't let feedback effects trail across exports
  clearAudioCaches();   // pick up relinked media blobs
  const startedAt = Date.now();
  const fps = settings.fps || 30;
  const tlDuration = timelineDuration(timeline);
  const start = settings.range === 'range' ? Math.max(0, timeline.exportRangeIn ?? 0) : 0;
  const end = settings.range === 'range' ? Math.min(tlDuration, timeline.exportRangeOut ?? tlDuration) : tlDuration;
  if (end - start <= 0) throw new Error('Export range is empty — set an in/out range or add clips to the timeline.');
  const duration = end - start;
  const totalFrames = Math.max(1, Math.ceil(duration * fps));

  onProgress({ phase: 'preparing', frame: 0, totalFrames, startedAt });

  // audio mixdown first (offline render, cached buffers)
  const mix = await renderMixdown(project, timeline, start, duration);

  // video pipeline
  const canvas = document.createElement('canvas');
  canvas.width = settings.width;
  canvas.height = settings.height;

  const format = settings.container === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat();
  const target = new BufferTarget();
  const output = new Output({ format, target });

  // CBR → pure bitrate; VBR → bitrate target + CRF-style quantizer (bitrate stays as fallback)
  const videoQuality = settings.bitrateMode === 'cbr'
    ? new Quality({ bitrate: settings.videoBitrate, bitrateMode: 'constant' })
    : new Quality({ bitrate: settings.videoBitrate, bitrateMode: 'variable', quantizer: Math.max(0, Math.min(51, Math.round(settings.crf))) });
  const canvasSource = new CanvasSource(canvas, {
    codec: settings.videoCodec,
    quality: videoQuality,
    keyFrameInterval: Math.max(0.5, settings.keyframeInterval),
  });
  output.addVideoTrack(canvasSource);

  const audioSource = new AudioBufferSource({
    codec: settings.audioCodec,
    bitrate: settings.audioBitrate,
  });
  output.addAudioTrack(audioSource);

  await output.start();

  const luts = await preloadLuts(project);
  const provider = new ExportFrameProvider(project);
  const fusionGraphs = new Map(project.fusionGraphs.map(g => [g.id, g]));

  let frame = 0;
  try {
    for (let f = 0; f < totalFrames; f++) {
      if (cancelRequested) throw new ExportCancelled();
      const t = start + f / fps;
      await renderScene(canvas, project, timeline, {
        width: settings.width,
        height: settings.height,
        time: t,
        frameRate: fps,
        frameIndex: f,
        lutProvider: id => luts.get(id),
        fusionGraphs,
      }, provider);
      await canvasSource.add(f / fps, 1 / fps);
      frame = f + 1;
      onProgress({ phase: 'rendering', frame, totalFrames, startedAt });
    }
  } catch (err) {
    try { await output.cancel(); } catch { /* ignore */ }
    await provider.dispose();
    if (err instanceof ExportCancelled) {
      onProgress({ phase: 'cancelled', frame, totalFrames, startedAt });
      throw err;
    }
    throw err;
  }

  onProgress({ phase: 'finalizing', frame, totalFrames, startedAt });
  await audioSource.add(mix);
  await output.finalize();
  await provider.dispose();

  const buffer = target.buffer;
  if (!buffer) throw new Error('Muxing produced no output buffer');
  const mimeType = settings.container === 'mp4' ? 'video/mp4' : 'video/webm';
  const blob = new Blob([buffer], { type: mimeType });
  onProgress({ phase: 'done', frame: totalFrames, totalFrames, startedAt });
  return { blob, mimeType, fileName: ensureExtension(settings.fileName, settings.container), durationSeconds: duration, sizeBytes: blob.size };
}

/** Standalone GIF-free audio export: WAV (PCM 16-bit) — always works, no encoder needed. */
export async function exportWav(project: Project, timeline: Timeline, startTime: number, endTime: number): Promise<Blob> {
  clearAudioCaches();
  const duration = endTime - startTime;
  const mix = await renderMixdown(project, timeline, startTime, duration);
  return audioBufferToWav(mix);
}

export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numCh = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = frames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  const chans: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function ensureExtension(name: string, container: 'mp4' | 'webm'): string {
  const ext = container === 'mp4' ? '.mp4' : '.webm';
  const trimmed = name.trim() || 'vidup-export';
  return trimmed.toLowerCase().endsWith(ext) ? trimmed : trimmed + ext;
}

/** Rough size estimate in bytes for the UI. */
export function estimateFileSize(settings: ExportSettings, durationSeconds: number): number {
  const videoBits = settings.videoBitrate * durationSeconds;
  const audioBits = settings.audioBitrate * durationSeconds;
  return Math.round((videoBits + audioBits) / 8 * 1.02);
}
