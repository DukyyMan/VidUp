/**
 * Frame compositor — renders one frame of a timeline to a canvas.
 *
 * Used by three consumers with three frame sources:
 *   • preview     — pooled <video> elements        (PreviewFrameProvider)
 *   • export      — mediabunny CanvasSink decoding (ExportFrameProvider)
 *   • thumbnails  — single-shot renders            (any of the above)
 *
 * Pipeline per clip: source → effects (in order) → masks → transition/ blend
 * onto the scene with transform, opacity, blend mode, fades.
 * Adjustment-layer clips apply their effects to everything below them.
 */
import type { Clip, ClipBlendMode, EffectInstance, MaskInstance, Project, Timeline, Track } from '../core/types';
import { activeTimeline } from '../core/types';
import { evalTrack, findTrack } from '../core/keyframes';
import { applyEffect, tempCanvas, releaseCanvas, mulberry32 } from './effectsFx';
import { evaluateFusionGraph } from './fusion';
import type { ParsedLut } from '../core/lut';

export interface PlaybackHint {
  playing: boolean;
  rate: number;
  reverse: boolean;
}
export interface FrameProvider {
  getFrame(assetId: string, sourceTime: number, clipId: string, hint?: PlaybackHint): Promise<CanvasImageSource | null>;
  /** Source pixel dimensions for contain-fit math. */
  getSourceSize(assetId: string): { width: number; height: number } | undefined;
}

export interface RenderOptions {
  width: number;
  height: number;
  time: number;
  frameRate: number;
  frameIndex: number;
  lutProvider?: (id: string) => ParsedLut | undefined;
  fusionGraphs?: Map<string, import('../core/types').FusionGraph>;
  playing?: boolean;
}

const BLEND_TO_GCO: Record<ClipBlendMode, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', 'color-dodge': 'color-dodge', 'color-burn': 'color-burn',
  'hard-light': 'hard-light', 'soft-light': 'soft-light', difference: 'difference',
  exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};

const TWO_PI = Math.PI * 2;

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Keyframed parameter resolution
 * ────────────────────────────────────────────────────────────────────────── */
function clipTime(clip: Clip, time: number): number {
  return Math.max(0, time - clip.start);
}
function evalClipNumber(clip: Clip, property: string, fallback: number, t: number): number {
  return evalTrack(findTrack(clip.keyframes, property), t, fallback);
}
function resolvedEffects(clip: Clip, t: number): EffectInstance[] {
  return clip.effects.map(e => {
    if (e.type !== 'curves' && e.type !== 'lut') {
      const out: EffectInstance = { ...e, params: { ...e.params } };
      for (const key of Object.keys(out.params)) {
        const trk = findTrack(clip.keyframes, `effects.${e.id}.${key}`);
        if (trk) {
          const v = evalTrack(trk, t, Number(out.params[key]) || 0);
          if (Number.isFinite(v)) out.params[key] = v;
        }
      }
      return out;
    }
    return e;
  });
}
function fadeMultiplier(clip: Clip, t: number): number {
  const ct = t - clip.start;
  const remain = clip.duration - ct;
  let m = 1;
  if (clip.fadeIn > 0 && ct < clip.fadeIn) m = Math.min(m, ct / clip.fadeIn);
  if (clip.fadeOut > 0 && remain < clip.fadeOut) m = Math.min(m, remain / clip.fadeOut);
  return Math.max(0, m);
}

/* ──────────────────────────────────────────────────────────────────────────
 * Source drawing
 * ────────────────────────────────────────────────────────────────────────── */
function drawContain(ctx: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, w: number, h: number, mode: 'contain' | 'cover' = 'contain') {
  if (sw <= 0 || sh <= 0) { ctx.drawImage(src, 0, 0, w, h); return; }
  const s = mode === 'cover' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
  const dw = sw * s, dh = sh * s;
  ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function drawTextLayer(ctx: CanvasRenderingContext2D, clip: Clip, w: number, h: number, u: number) {
  const t = clip.text;
  if (!t) return;
  const size = t.fontSize * u;
  ctx.clearRect(0, 0, w, h);
  ctx.font = `${t.fontWeight} ${size}px ${t.fontFamily}`;
  try { (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${t.letterSpacing * u}px`; } catch { /* older engines */ }
  ctx.textBaseline = 'middle';
  const lines = t.text.split('\n');
  const lineH = size * t.lineHeight;
  const totalH = lineH * lines.length;
  let maxW = 0;
  for (const ln of lines) maxW = Math.max(maxW, ctx.measureText(ln).width);
  const padX = size * 0.35, padY = lineH * 0.45;
  const boxW = maxW + padX * 2, boxH = totalH + padY * 2;
  if (t.backgroundEnabled) {
    ctx.fillStyle = t.backgroundColor + 'cc';
    roundRect(ctx, w / 2 - boxW / 2, h / 2 - boxH / 2, boxW, boxH, Math.min(24 * u, boxH * 0.3));
    ctx.fill();
  }
  if (t.shadow) {
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = t.shadowBlur * u;
    ctx.shadowOffsetY = 3 * u;
  }
  ctx.textAlign = t.align;
  const ax = t.align === 'center' ? w / 2 : t.align === 'left' ? w / 2 - boxW / 2 + padX : w / 2 + boxW / 2 - padX;
  let y = h / 2 - totalH / 2 + lineH / 2;
  for (const ln of lines) {
    if (t.strokeWidth > 0) {
      ctx.strokeStyle = t.strokeColor;
      ctx.lineWidth = t.strokeWidth * u;
      ctx.lineJoin = 'round';
      ctx.strokeText(ln, ax, y);
    }
    ctx.fillStyle = t.color;
    ctx.fillText(ln, ax, y);
    y += lineH;
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Apply masks as alpha modifiers to the layer. */
function applyMasks(layer: HTMLCanvasElement, masks: MaskInstance[], u: number) {
  const w = layer.width, h = layer.height;
  for (const mask of masks) {
    if (!mask.enabled) continue;
    const mc = tempCanvas(w, h);
    const mctx = mc.getContext('2d')!;
    mctx.fillStyle = '#fff';
    if (mask.feather > 0) mctx.filter = `blur(${mask.feather * u}px)`;
    mctx.globalAlpha = Math.max(0, Math.min(1, mask.opacity));
    mctx.beginPath();
    if (mask.kind === 'rect' && mask.points.length >= 2) {
      const [a, b] = mask.points;
      mctx.rect(a[0] * w, a[1] * h, (b[0] - a[0]) * w, (b[1] - a[1]) * h);
    } else if (mask.kind === 'ellipse' && mask.points.length >= 2) {
      const [a, b] = mask.points;
      mctx.ellipse((a[0] + b[0]) / 2 * w, (a[1] + b[1]) / 2 * h, Math.abs(b[0] - a[0]) / 2 * w, Math.abs(b[1] - a[1]) / 2 * h, 0, 0, TWO_PI);
    } else if (mask.kind === 'polygon' && mask.points.length >= 3) {
      mctx.moveTo(mask.points[0][0] * w, mask.points[0][1] * h);
      for (let i = 1; i < mask.points.length; i++) mctx.lineTo(mask.points[i][0] * w, mask.points[i][1] * h);
      mctx.closePath();
    } else {
      releaseCanvas(mc);
      continue;
    }
    mctx.fill();
    mctx.filter = 'none';
    const ctx = ctx2d(layer);
    ctx.save();
    ctx.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
    ctx.drawImage(mc, 0, 0);
    ctx.restore();
    releaseCanvas(mc);
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Clip layer rendering
 * ────────────────────────────────────────────────────────────────────────── */
async function renderClipLayer(
  clip: Clip,
  project: Project,
  opts: RenderOptions,
  provider: FrameProvider,
  targetW: number,
  targetH: number,
  u: number,
): Promise<HTMLCanvasElement> {
  const layer = document.createElement('canvas');
  layer.width = targetW;
  layer.height = targetH;
  const ctx = ctx2d(layer);
  const t = opts.time;
  const ct = clipTime(clip, t);
  const frameRate = project.settings.fps || 30;
  const frameIndex = Math.floor(t * frameRate);
  const absFrame = frameIndex;
  const fxBase = { time: t, clipTime: ct, frameIndex: absFrame, width: targetW, height: targetH, layerId: clip.id, lutProvider: opts.lutProvider };

  // ── source ──
  if (clip.kind === 'solid') {
    ctx.fillStyle = clip.solidColor ?? '#0b0e14';
    ctx.fillRect(0, 0, targetW, targetH);
  } else if (clip.kind === 'text') {
    drawTextLayer(ctx, clip, targetW, targetH, u);
  } else {
    let src: CanvasImageSource | HTMLImageElement | HTMLVideoElement | null = null;
    let sw = 0, sh = 0;
    const asset = clip.assetId ? project.media.find(m => m.id === clip.assetId) : undefined;
    if (clip.kind === 'image') {
      src = await provider.getFrame(clip.assetId ?? '', 0, clip.id, { playing: false, rate: 1, reverse: false });
      const bmp = src as ImageBitmap | null;
      if (bmp) { sw = bmp.width; sh = bmp.height; }
    } else if (clip.kind === 'video') {
      const offset = ct * Math.abs(clip.speed || 1);
      const span = clip.duration * Math.abs(clip.speed || 1);
      const sourceTime = clip.reverse
        ? clip.inPoint + Math.max(0, span - offset)
        : clip.inPoint + offset;
      src = await provider.getFrame(clip.assetId ?? '', Math.max(0, sourceTime), clip.id, { playing: opts.playing ?? false, rate: Math.abs(clip.speed) || 1, reverse: clip.reverse });
      const size = clip.assetId ? provider.getSourceSize(clip.assetId) : undefined;
      if (size) { sw = size.width; sh = size.height; }
      else if (src && 'videoWidth' in src) { sw = (src as HTMLVideoElement).videoWidth; sh = (src as HTMLVideoElement).videoHeight; }
    }
    if (src) {
      if (sw === 0 || sh === 0) {
        const anySrc = src as { width?: number; height?: number; videoWidth?: number; videoHeight?: number };
        sw = anySrc.videoWidth ?? anySrc.width ?? targetW;
        sh = anySrc.videoHeight ?? anySrc.height ?? targetH;
      }
      drawContain(ctx, src, sw, sh, targetW, targetH, 'contain');
    } else {
      // media offline — never a silent black frame
      ctx.fillStyle = '#18080a';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.fillStyle = '#ff5d5d';
      ctx.font = `600 ${Math.round(targetH * 0.036)}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('MEDIA OFFLINE', targetW / 2, targetH / 2);
      ctx.font = `400 ${Math.round(targetH * 0.022)}px Inter, sans-serif`;
      ctx.fillStyle = '#c98a8a';
      ctx.fillText(asset?.name ?? clip.name, targetW / 2, targetH / 2 + targetH * 0.05);
    }
  }

  // ── effects (in order, params keyframed at t) ──
  for (const ef of resolvedEffects(clip, ct)) {
    if (ef.enabled) applyEffect(layer, ef, fxBase);
  }

  // ── fusion graph attached to this clip ──
  if (clip.fusionGraphId && opts.fusionGraphs) {
    const graph = opts.fusionGraphs.get(clip.fusionGraphId);
    if (graph) {
      await evaluateFusionGraph(graph, layer, {
        width: targetW, height: targetH, time: ct, frameIndex: absFrame, clipId: clip.id,
        resolveMedia: async () => layer, // the clip layer itself feeds media inputs by default
      });
    }
  }

  // ── masks ──
  if (clip.masks.length) applyMasks(layer, clip.masks, u);

  return layer;
}

/** Draw a rendered layer onto the scene with clip transform + blend/opacity. */
function drawLayerOnScene(
  sceneCanvas: HTMLCanvasElement,
  layer: HTMLCanvasElement,
  clip: Clip,
  opts: RenderOptions,
  targetW: number,
  targetH: number,
  u: number,
  alphaMul = 1,
  inSceneOffsetX = 0,
  inSceneOffsetY = 0,
  overrideScale?: { x: number; y: number },
  overrideRotation?: number,
) {
  const t = opts.time;
  const ct = clipTime(clip, t);
  const tx = evalClipNumber(clip, 'transform.x', clip.transform.x, ct) * u + inSceneOffsetX;
  const ty = evalClipNumber(clip, 'transform.y', clip.transform.y, ct) * u + inSceneOffsetY;
  const sx = overrideScale?.x ?? evalClipNumber(clip, 'transform.scaleX', clip.transform.scaleX, ct);
  const sy = overrideScale?.y ?? evalClipNumber(clip, 'transform.scaleY', clip.transform.scaleY, ct);
  const rot = (overrideRotation ?? evalClipNumber(clip, 'transform.rotation', clip.transform.rotation, ct)) * Math.PI / 180;
  const opacity = Math.max(0, Math.min(1, evalClipNumber(clip, 'opacity', clip.opacity, ct))) * fadeMultiplier(clip, t) * alphaMul;
  if (opacity <= 0.001) return;
  const scene = ctx2d(sceneCanvas);

  scene.save();
  scene.globalAlpha = opacity;
  scene.globalCompositeOperation = BLEND_TO_GCO[clip.blendMode] ?? 'source-over';
  scene.translate(targetW / 2 + tx, targetH / 2 + ty);
  scene.rotate(rot);
  scene.scale(sx, sy);
  scene.drawImage(layer, -targetW / 2, -targetH / 2);
  scene.restore();
}

/* ──────────────────────────────────────────────────────────────────────────
 * Transitions
 * ────────────────────────────────────────────────────────────────────────── */
interface ClipWithTrack extends Clip { trackId: string }

function findPrevClip(timeline: Timeline, clip: Clip): Clip | null {
  const c = clip as ClipWithTrack;
  let best: Clip | null = null;
  for (const o of timeline.clips) {
    if (o.id === clip.id) continue;
    const oc = o as ClipWithTrack;
    if (oc.trackId !== c.trackId) continue;
    const oEnd = o.start + o.duration;
    if (oEnd <= clip.start + 1e-6) {
      if (!best || oEnd > best.start + best.duration) best = o;
    }
  }
  return best;
}

function transitionProgress(clip: Clip, time: number): number | null {
  const tr = clip.transitionIn;
  if (!tr || tr.duration <= 0) return null;
  const ct = time - clip.start;
  if (ct < 0 || ct >= tr.duration) return null;
  return ct / tr.duration;
}

async function renderWithTransition(
  sceneCanvas: HTMLCanvasElement,
  belowSnapshot: HTMLCanvasElement,
  prevLayer: HTMLCanvasElement,
  curLayer: HTMLCanvasElement,
  prevClip: Clip,
  curClip: Clip,
  p: number,
  opts: RenderOptions,
  project: Project,
  targetW: number,
  targetH: number,
  u: number,
) {
  const scene = ctx2d(sceneCanvas);
  const kind = curClip.transitionIn!.type;
  const pE = p * p * (3 - 2 * p); // smoothstep ease
  const W = targetW, H = targetH;

  const drawBelow = (alpha: number) => {
    scene.save();
    scene.globalAlpha = alpha;
    scene.drawImage(belowSnapshot, 0, 0);
    scene.restore();
  };
  const drawPrev = (alpha: number, offsetX = 0, offsetY = 0, blur = 0, ownTransform = true) => {
    if (ownTransform) {
      drawLayerOnScene(sceneCanvas, prevLayer, prevClip, opts, W, H, u, alpha, offsetX, offsetY);
    } else {
      scene.save();
      scene.globalAlpha = alpha;
      if (blur > 0) scene.filter = `blur(${blur}px)`;
      scene.drawImage(prevLayer, offsetX, offsetY);
      scene.restore();
    }
  };
  const drawCur = (alpha: number, offsetX = 0, offsetY = 0, blur = 0, scaleOverride?: { x: number; y: number }, rotationOverride?: number, ownTransform = true) => {
    if (ownTransform) {
      drawLayerOnScene(sceneCanvas, curLayer, curClip, opts, W, H, u, alpha, offsetX, offsetY, scaleOverride, rotationOverride);
    } else {
      scene.save();
      scene.globalAlpha = alpha;
      if (blur > 0) scene.filter = `blur(${blur}px)`;
      if (scaleOverride || rotationOverride !== undefined) {
        scene.translate(W / 2 + offsetX, H / 2 + offsetY);
        scene.rotate((rotationOverride ?? 0) * Math.PI / 180);
        scene.scale(scaleOverride?.x ?? 1, scaleOverride?.y ?? 1);
        scene.drawImage(curLayer, -W / 2, -H / 2);
      } else {
        scene.drawImage(curLayer, offsetX, offsetY);
      }
      scene.restore();
    }
  };

  switch (kind) {
    case 'crossDissolve':
      drawBelow(1);
      drawPrev(1, 0, 0);
      drawCur(pE, 0, 0);
      return;
    case 'dipToBlack': {
      scene.fillStyle = '#000';
      scene.fillRect(0, 0, W, H);
      if (p < 0.5) { const k = Math.max(0, 1 - p * 2); drawBelow(k); drawPrev(k); }
      else { const k = (p - 0.5) * 2; drawBelow(k); drawCur(k); }
      return;
    }
    case 'dipToWhite': {
      scene.fillStyle = '#fff';
      scene.fillRect(0, 0, W, H);
      if (p < 0.5) { const k = Math.max(0, 1 - p * 2); drawBelow(k); drawPrev(k); }
      else { const k = (p - 0.5) * 2; drawBelow(k); drawCur(k); }
      return;
    }
    case 'fadeFromBlack': {
      scene.fillStyle = '#000';
      scene.fillRect(0, 0, W, H);
      drawBelow(pE); drawCur(pE);
      return;
    }
    case 'wipe': {
      drawBelow(1);
      drawPrev(1);
      scene.save();
      scene.beginPath();
      scene.rect(0, 0, W * pE, H);
      scene.clip();
      drawCur(1);
      scene.restore();
      // edge line
      scene.fillStyle = 'rgba(255,255,255,0.85)';
      scene.fillRect(W * pE - 1, 0, 2, H);
      return;
    }
    case 'push':
      drawBelow(1);
      drawPrev(1, -pE * W, 0);
      drawCur(1, (1 - pE) * W, 0);
      return;
    case 'slide':
      drawBelow(1);
      drawPrev(1);
      drawCur(1, (1 - pE) * W, 0);
      return;
    case 'iris': {
      drawBelow(1);
      drawPrev(1);
      const maxR = Math.hypot(W, H) / 2;
      scene.save();
      scene.beginPath();
      scene.arc(W / 2, H / 2, Math.max(1, pE * maxR), 0, TWO_PI);
      scene.clip();
      drawCur(1);
      scene.restore();
      return;
    }
    case 'zoomIn':
      drawBelow(1);
      drawPrev(1, 0, 0);
      drawCur(pE, 0, 0, 0, { x: 1.6 - 0.6 * pE, y: 1.6 - 0.6 * pE });
      return;
    case 'blurDissolve': {
      const blur = 26 * (1 - Math.abs(2 * pE - 1));
      drawBelow(1);
      drawPrev(1 - pE, 0, 0, blur, false);
      drawCur(pE, 0, 0, blur, undefined, undefined, false);
      return;
    }
    case 'spin':
      drawBelow(1);
      drawPrev(1 - pE);
      drawCur(pE, 0, 0, 0, { x: 0.35 + 0.65 * pE, y: 0.35 + 0.65 * pE }, -140 * (1 - pE));
      return;
    case 'whipPan': {
      const blur = 34 * Math.sin(pE * Math.PI);
      drawBelow(1);
      scene.save();
      scene.filter = `blur(${blur}px)`;
      drawPrev(1, -pE * 1.35 * W, 0, 0, false);
      drawCur(1, (1 - pE) * 1.35 * W, 0, 0, undefined, undefined, false);
      scene.restore();
      return;
    }
    case 'glitch': {
      drawBelow(1);
      const useCur = pE >= 0.5;
      const frameIndex = Math.floor(opts.time * (project.settings.fps || 30));
      const rand = mulberry32(frameIndex * 2654435761 >>> 0);
      const active = useCur ? curLayer : prevLayer;
      const activeClip = useCur ? curClip : prevClip;
      drawLayerOnScene(sceneCanvas, active, activeClip, opts, W, H, u, 1);
      // slice displacement burst near the cut
      const strength = Math.sin(pE * Math.PI);
      if (strength > 0.15) {
        const slices = Math.floor(4 + strength * 10);
        for (let i = 0; i < slices; i++) {
          const sy = rand() * H;
          const sh = Math.max(2, rand() * H * 0.06 + 2);
          const off = (rand() - 0.5) * strength * W * 0.22;
          scene.drawImage(active, 0, sy, W, sh, off, sy, W, sh);
        }
        scene.fillStyle = `rgba(255,255,255,${0.22 * strength})`;
        scene.fillRect(0, Math.floor(rand() * H), W, 2);
      }
      return;
    }
    case 'flashFrame': {
      drawBelow(1);
      drawPrev(Math.max(0, 1 - pE * 1.15));
      drawCur(Math.min(1, pE * 1.15));
      const flash = Math.max(0, 1 - Math.abs(pE - 0.5) / 0.085);
      scene.fillStyle = `rgba(255,255,255,${Math.min(1, flash)})`;
      scene.fillRect(0, 0, W, H);
      return;
    }
    case 'pixelDissolve': {
      drawBelow(1);
      drawPrev(1);
      const cell = Math.max(8, Math.round(26 * u));
      const seed = 1234;
      const frameIndex = Math.floor(opts.time * (project.settings.fps || 30));
      void frameIndex;
      scene.save();
      scene.beginPath();
      for (let cy = 0; cy < Math.ceil(H / cell); cy++) {
        for (let cx = 0; cx < Math.ceil(W / cell); cx++) {
          const r = mulberry32(seed + cy * 73856093 ^ cx * 19349663)();
          if (r < pE) scene.rect(cx * cell, cy * cell, cell, cell);
        }
      }
      scene.clip();
      drawCur(1);
      scene.restore();
      return;
    }
    case 'lightLeakFlash': {
      drawBelow(1);
      drawPrev(1 - pE);
      drawCur(pE);
      const a = Math.sin(pE * Math.PI);
      const g = scene.createRadialGradient(W * 0.8, H * 0.15, 10, W * 0.8, H * 0.15, Math.max(W, H));
      g.addColorStop(0, `rgba(255,190,90,${0.95 * a})`);
      g.addColorStop(0.4, `rgba(255,120,60,${0.5 * a})`);
      g.addColorStop(1, 'rgba(255,120,60,0)');
      scene.save();
      scene.globalCompositeOperation = 'screen';
      scene.fillStyle = g;
      scene.fillRect(0, 0, W, H);
      scene.restore();
      return;
    }
    default:
      // unknown transition — clean cross dissolve rather than a crash
      drawBelow(1);
      drawPrev(1);
      drawCur(pE);
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Scene render
 * ────────────────────────────────────────────────────────────────────────── */
export async function renderScene(
  target: HTMLCanvasElement,
  project: Project,
  timeline: Timeline,
  opts: RenderOptions,
  provider: FrameProvider,
): Promise<void> {
  const ctx = ctx2d(target);
  const W = target.width, H = target.height;
  const u = W / project.settings.width;
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = project.settings.background || '#000000';
  ctx.fillRect(0, 0, W, H);

  const videoTracks = timeline.tracks.filter(t => t.kind === 'video');
  const soloed = videoTracks.filter(t => t.solo);
  const trackVisible = (t: Track) => !t.hidden && (soloed.length === 0 || t.solo);
  const renderOrder = [...videoTracks].reverse(); // top-most track in array = last drawn

  // ── active clips + transition consumption ──
  const active = timeline.clips.filter(c => {
    const track = timeline.tracks.find(t => t.id === c.trackId);
    if (!track || track.kind !== 'video') return false;
    if (!trackVisible(track)) return false;
    if (!c.enabled) return false;
    return opts.time >= c.start && opts.time < c.start + c.duration;
  });
  const consumed = new Set<string>();
  for (const c of active) {
    const p = transitionProgress(c, opts.time);
    if (p === null) continue;
    const prev = findPrevClip(timeline, c);
    if (prev) consumed.add(prev.id);
  }

  for (const track of renderOrder) {
    if (!trackVisible(track)) continue;
    // clips on this track, drawn in start order
    const trackClips = active.filter(c => c.trackId === track.id).sort((a, b) => a.start - b.start);
    for (const clip of trackClips) {
      if (consumed.has(clip.id)) continue;
      const p = transitionProgress(clip, opts.time);
      if (p !== null) {
        // snapshot below-tracks for dip-to-black style transitions
        const below = document.createElement('canvas');
        below.width = W; below.height = H;
        ctx2d(below).drawImage(target, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const prev = findPrevClip(timeline, clip)!;
        const [prevLayer, curLayer] = await Promise.all([
          renderClipLayer(prev, project, opts, provider, W, H, u),
          renderClipLayer(clip, project, opts, provider, W, H, u),
        ]);
        await renderWithTransition(target, below, prevLayer, curLayer, prev, clip, p, opts, project, W, H, u);
        releaseCanvas(prevLayer); releaseCanvas(curLayer);
        continue;
      }
      if (clip.kind === 'adjustment') {
        // applies its effects to everything drawn so far
        const t = opts.time;
        const ct = clipTime(clip, t);
        const frameRate = project.settings.fps || 30;
        const fxBase = { time: t, clipTime: ct, frameIndex: Math.floor(t * frameRate), width: W, height: H, layerId: clip.id, lutProvider: opts.lutProvider };
        for (const ef of resolvedEffects(clip, ct)) {
          if (ef.enabled) applyEffect(target, ef, fxBase);
        }
        continue;
      }
      const layer = await renderClipLayer(clip, project, opts, provider, W, H, u);
      const trackOpacity = track.opacity ?? 1;
      const alpha = Math.max(0, Math.min(1, trackOpacity));
      if (alpha > 0) {
        ctx.save();
        if (track.blendMode && track.blendMode !== 'normal') ctx.globalCompositeOperation = BLEND_TO_GCO[track.blendMode];
        drawLayerOnScene(target, layer, clip, opts, W, H, u, alpha);
        ctx.restore();
      }
      releaseCanvas(layer);
    }
  }
  ctx.restore();
}

export { activeTimeline };
