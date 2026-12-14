/**
 * Multitrack timeline — virtualized canvas rendering + pointer interactions.
 * Only visible clips are drawn; waveform peaks and thumbnails are cached.
 * Playhead is a DOM element updated at 60fps without canvas redraws.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, store } from '../core/store';
import { activeTimeline, timelineDuration, type Clip, type Track } from '../core/types';
import {
  splitClipAt, moveClip, trimClipStart, trimClipEnd, snapTime, snapCandidates,
  removeTrack, addTrack, moveTrack,
} from '../core/timelineOps';
import { parseTimecode, formatTimecode, clamp, uid } from '../core/format';
import { openContextMenu } from '../core/contextMenu';
import { storage } from '../core/storage';
import { seek } from '../engine/playback';

const RULER_H = 30;
const GUTTER_W = 186;
const MIN_PPS = 4, MAX_PPS = 400;

const KIND_COLORS: Record<string, string> = {
  video: '#2e3b52', audio: '#234433', image: '#3a3b22', text: '#4a3a1e', adjustment: '#3d2b4d', solid: '#26272e',
};
const KIND_BORDER: Record<string, string> = {
  video: '#4a5c80', audio: '#3c6b4c', image: '#5f6040', text: '#7a5f28', adjustment: '#62497d', solid: '#3a3b44',
};

/* cached peaks + thumbnails at module level */
const peaksCache = new Map<string, Float32Array | null>();
const thumbCache = new Map<string, string | null>();
const peaksListeners = new Set<() => void>();
function loadPeaks(assetId: string) {
  if (peaksCache.has(assetId)) return;
  peaksCache.set(assetId, null);
  storage.loadPeaks(assetId).then(p => {
    peaksCache.set(assetId, p ?? null);
    peaksListeners.forEach(fn => fn());
  }).catch(() => {});
}
function loadThumb(assetId: string): string | null {
  const cached = thumbCache.get(assetId);
  if (cached !== undefined) return cached;
  thumbCache.set(assetId, null);
  storage.loadThumb(assetId).then(t => {
    thumbCache.set(assetId, t ?? null);
    peaksListeners.forEach(fn => fn());
  }).catch(() => {});
  return null;
}

interface DragState {
  mode: 'move' | 'trim-start' | 'trim-end' | 'marquee' | 'scrub' | 'track-resize';
  clipId?: string;
  trackId?: string;
  startX: number;
  startY: number;
  origStart?: number;
  origDuration?: number;
  origInPoint?: number;
  origTrackId?: string;
  marquee?: { x: number; y: number };
  moved: boolean;
  pointerId: number;
}

export function Timeline() {
  const state = useApp();
  const p = state.project;
  const [pps, setPps] = useState(() => Number(localStorage.getItem('vidup.tlZoom') ?? 90));
  const [tool, setTool] = useState<'select' | 'blade'>('select');
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [autoScroll] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyCanvas = useRef<HTMLCanvasElement>(null);
  const rulerCanvas = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [peaksTick, setPeaksTick] = useState(0);

  const tl = p ? activeTimeline(p) : null;
  const fps = p?.settings.fps ?? 30;
  const duration = tl ? Math.max(timelineDuration(tl) + 10, 30) : 30;
  const contentW = Math.ceil(duration * pps) + 240;

  const videoTracks = tl?.tracks.filter(t => t.kind === 'video') ?? [];
  const audioTracks = tl?.tracks.filter(t => t.kind === 'audio') ?? [];
  const tracks = tl?.tracks ?? [];
  const trackOffsets = useMemo(() => {
    const map = new Map<string, number>();
    let y = 0;
    for (const t of tracks) { map.set(t.id, y); y += t.height; }
    return { map, total: y };
  }, [tracks]);

  /* ── waveform/thumbnail async cache subscription ─────────────────────── */
  useEffect(() => {
    const fn = () => setPeaksTick(v => v + 1);
    peaksListeners.add(fn);
    return () => { peaksListeners.delete(fn); };
  }, []);

  useEffect(() => {
    localStorage.setItem('vidup.tlZoom', String(pps));
  }, [pps]);

  /* ── keyboard ─────────────────────────────────────────────────────────── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      if (e.key === 'v' || e.key === 'V') setTool('select');
      else if (e.key === 'b' || e.key === 'B') setTool('blade');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ── drawing ─────────────────────────────────────────────────────────── */
  const drawBody = useCallback(() => {
    const canvas = bodyCanvas.current;
    const area = scrollRef.current;
    if (!canvas || !area || !tl || !p) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const viewW = area.clientWidth, viewH = area.clientHeight;
    if (canvas.width !== viewW || canvas.height !== viewH) { canvas.width = viewW; canvas.height = viewH; }
    const sx = scroll.left, sy = scroll.top;
    ctx.clearRect(0, 0, viewW, viewH);

    // track backgrounds
    let y = 0;
    for (const t of tracks) {
      const ty = trackOffsets.map.get(t.id)! - sy;
      ctx.fillStyle = t.kind === 'video' ? (tracks.indexOf(t) % 2 ? '#12131a' : '#101118') : (tracks.indexOf(t) % 2 ? '#10151a' : '#0e1417');
      ctx.fillRect(0, ty, viewW, t.height);
      ctx.strokeStyle = '#1e1f26';
      ctx.beginPath(); ctx.moveTo(0, ty + t.height + 0.5); ctx.lineTo(viewW, ty + t.height + 0.5); ctx.stroke();
      if (t.locked) { ctx.fillStyle = 'rgba(63,167,255,0.045)'; ctx.fillRect(0, ty, viewW, t.height); }
      y = ty;
    }
    void y;

    // second grid
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    const secStep = pps >= 120 ? 1 : pps >= 30 ? 5 : 30;
    const firstSec = Math.floor(sx / pps / secStep) * secStep;
    for (let s = firstSec; s * pps < sx + viewW; s += secStep) {
      const x = Math.round(s * pps - sx) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, viewH); ctx.stroke();
    }

    // export range shading
    if (tl.exportRangeIn != null && tl.exportRangeOut != null) {
      const inX = tl.exportRangeIn * pps - sx, outX = tl.exportRangeOut * pps - sx;
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fillRect(0, 0, Math.max(0, inX), viewH);
      ctx.fillRect(Math.max(0, outX), 0, viewW, viewH);
      ctx.fillStyle = 'rgba(232,177,60,0.16)';
      ctx.fillRect(inX, 0, 2, viewH);
      ctx.fillRect(outX - 2, 0, 2, viewH);
    }

    // markers
    for (const m of tl.markers) {
      const x = m.time * pps - sx;
      if (x < -20 || x > viewW + 20) continue;
      ctx.strokeStyle = m.color + 'aa';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, viewH); ctx.stroke();
      ctx.setLineDash([]);
    }

    // clips
    const assetsById = new Map(p.media.map(a => [a.id, a]));
    for (const t of tracks) {
      const ty = trackOffsets.map.get(t.id)! - sy;
      if (ty + t.height < 0 || ty > viewH) continue;
      for (const clip of tl.clips) {
        if (clip.trackId !== t.id) continue;
        const x = clip.start * pps - sx;
        const w = Math.max(3, clip.duration * pps);
        if (x + w < 0 || x > viewW) continue;
        drawClip(ctx, clip, x, ty, w, t.height, assetsById);
      }
    }

    // marquee
    if (dragRef.current?.mode === 'marquee' && dragRef.current.marquee) {
      const { startX, startY, marquee } = dragRef.current;
      const rx = Math.min(startX, marquee.x) - sx * 0, ry = Math.min(startY, marquee.y);
      // coordinates stored in canvas space already (see pointer handler)
      ctx.fillStyle = 'rgba(232,177,60,0.10)';
      ctx.strokeStyle = '#e8b13c';
      ctx.setLineDash([4, 3]);
      ctx.fillRect(rx, ry, Math.abs(marquee.x - startX), Math.abs(marquee.y - startY));
      ctx.strokeRect(rx, ry, Math.abs(marquee.x - startX), Math.abs(marquee.y - startY));
      ctx.setLineDash([]);
    }
  }, [tl, p, tracks, trackOffsets, pps, scroll]);

  const drawClip = (ctx: CanvasRenderingContext2D, clip: Clip, x: number, ty: number, w: number, trackH: number, assetsById: Map<string, { name: string } | undefined>) => {
    const h = trackH - 6;
    const y = ty + 3;
    const selected = state.selectedClipIds.includes(clip.id);
    const base = KIND_COLORS[clip.kind] ?? '#2a2b33';
    const border = selected ? '#e8b13c' : (KIND_BORDER[clip.kind] ?? '#3a3b44');

    ctx.save();
    if (clip.enabled === false) ctx.globalAlpha = 0.45;
    roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
    ctx.fillStyle = base;
    ctx.fill();

    // content: waveform for audio, thumbnail strip for video
    if (clip.kind === 'audio' && clip.assetId) {
      loadPeaks(clip.assetId);
      const peaks = peaksCache.get(clip.assetId);
      if (peaks) {
        ctx.save();
        roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
        ctx.clip();
        ctx.strokeStyle = '#57d98d';
        ctx.lineWidth = 1;
        const midY = y + h / 2;
        const inPointPx = (clip.inPoint / Math.max(0.001, clip.duration * Math.abs(clip.speed || 1))) * 0; // peaks are full-asset; map window:
        const asset = p!.media.find(a => a.id === clip.assetId);
        const total = asset?.duration ?? clip.duration;
        void inPointPx;
        // map the visible source window onto the peaks array
        const srcPerPixel = (Math.abs(clip.speed || 1) * (clip.duration / Math.max(1, w)));
        const srcStart = clip.inPoint;
        ctx.beginPath();
        const step = Math.max(1, Math.floor(w / 800));
        for (let px = 0; px < w; px += step) {
          const srcT = srcStart + px * srcPerPixel;
          const idx = clamp(Math.floor((srcT / Math.max(0.001, total)) * peaks.length), 0, peaks.length - 1);
          const amp = peaks[idx] * (h / 2 - 3);
          ctx.moveTo(x + px, midY - amp);
          ctx.lineTo(x + px, midY + amp);
        }
        ctx.stroke();
        ctx.restore();
      }
    } else if ((clip.kind === 'video' || clip.kind === 'image') && clip.assetId) {
      const thumb = loadThumb(clip.assetId);
      if (thumb) {
        const img = getThumbImage(thumb);
        if (img?.complete && img.naturalWidth > 0) {
          ctx.save();
          roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
          ctx.clip();
          const th = h;
          const tw = (img.naturalWidth / img.naturalHeight) * th;
          ctx.globalAlpha = 0.5;
          for (let tx = x; tx < x + w; tx += tw) {
            ctx.drawImage(img, tx, y, tw, th);
          }
          ctx.globalAlpha = 1;
          ctx.restore();
        }
      }
    } else if (clip.kind === 'text') {
      ctx.fillStyle = 'rgba(232,177,60,0.18)';
      roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
      ctx.fill();
    } else if (clip.kind === 'adjustment') {
      ctx.fillStyle = 'rgba(176,132,245,0.16)';
      roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
      ctx.fill();
    }

    // border + selection
    roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
    ctx.strokeStyle = border;
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();

    // label
    ctx.fillStyle = '#f0eee6';
    ctx.font = '600 10px Inter, sans-serif';
    ctx.save();
    roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
    ctx.clip();
    const label = clip.kind === 'text' && clip.text ? clip.text.text.replace(/\n/g, ' ') : clip.name;
    ctx.fillText(label, x + 6, y + h / 2 - 1, Math.max(10, w - 12));
    ctx.fillStyle = 'rgba(240,238,230,.55)';
    ctx.font = '9px Inter, sans-serif';
    ctx.fillText(formatTimecode(clip.duration, fps), x + 6, y + h / 2 + 9, Math.max(10, w - 12));
    ctx.restore();

    // fade wedges
    if (clip.fadeIn > 0) {
      const fw = Math.min(w, clip.fadeIn * pps);
      const grad = ctx.createLinearGradient(x, 0, x + fw, 0);
      grad.addColorStop(0, 'rgba(0,0,0,.55)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, fw, 10);
    }
    if (clip.fadeOut > 0) {
      const fw = Math.min(w, clip.fadeOut * pps);
      const grad = ctx.createLinearGradient(x + w, 0, x + w - fw, 0);
      grad.addColorStop(0, 'rgba(0,0,0,.55)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x + w - fw, y, fw, 10);
    }

    // transition badge
    if (clip.transitionIn) {
      ctx.fillStyle = 'rgba(63,167,255,.85)';
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x + 10, y); ctx.lineTo(x, y + 10);
      ctx.closePath(); ctx.fill();
    }

    // link indicator
    if (clip.linkedClipId) {
      ctx.fillStyle = '#9fd0ff';
      ctx.font = '9px Inter';
      ctx.fillText('⛓', x + w - 14, y + 11);
    }
    ctx.restore();
  };

  const drawRuler = useCallback(() => {
    const canvas = rulerCanvas.current;
    const area = scrollRef.current;
    if (!canvas || !area || !tl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const viewW = area.clientWidth;
    if (canvas.width !== viewW || canvas.height !== RULER_H) { canvas.width = viewW; canvas.height = RULER_H; }
    const sx = scroll.left;
    ctx.clearRect(0, 0, viewW, RULER_H);
    ctx.fillStyle = '#16171d';
    ctx.fillRect(0, 0, viewW, RULER_H);
    ctx.strokeStyle = '#26272e';
    ctx.beginPath(); ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(viewW, RULER_H - 0.5); ctx.stroke();

    const secStep = pps >= 160 ? 1 : pps >= 60 ? 2 : pps >= 24 ? 5 : 10;
    const firstSec = Math.floor(sx / pps / secStep) * secStep;
    ctx.font = '9px ui-monospace, monospace';
    for (let s = firstSec; s * pps < sx + viewW + secStep; s += secStep) {
      const x = Math.round(s * pps - sx) + 0.5;
      ctx.strokeStyle = '#3a3b44';
      ctx.beginPath(); ctx.moveTo(x, RULER_H - 8); ctx.lineTo(x, RULER_H); ctx.stroke();
      ctx.fillStyle = '#a8a69e';
      ctx.fillText(formatTimecode(s, fps).slice(3), x + 3, RULER_H - 12);
    }
    // frame ticks when zoomed far in
    if (pps >= 200) {
      for (let f = Math.floor(sx / pps * fps); f / fps * pps < sx + viewW; f++) {
        const x = Math.round((f / fps) * pps - sx) + 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.beginPath(); ctx.moveTo(x, RULER_H - 4); ctx.lineTo(x, RULER_H); ctx.stroke();
      }
    }
    // in/out range flags
    if (tl.exportRangeIn != null) {
      const x = tl.exportRangeIn * pps - sx;
      ctx.fillStyle = '#e8b13c';
      ctx.fillRect(x - 4, 0, 8, 10);
      ctx.beginPath(); ctx.moveTo(x - 4, 10); ctx.lineTo(x, 16); ctx.lineTo(x + 4, 10); ctx.fill();
    }
    if (tl.exportRangeOut != null) {
      const x = tl.exportRangeOut * pps - sx;
      ctx.fillStyle = '#e8b13c';
      ctx.fillRect(x - 4, 0, 8, 10);
      ctx.beginPath(); ctx.moveTo(x - 4, 10); ctx.lineTo(x, 16); ctx.lineTo(x + 4, 10); ctx.fill();
    }
    // markers
    for (const m of tl.markers) {
      const x = m.time * pps - sx;
      if (x < -10 || x > viewW + 10) continue;
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.moveTo(x, 18); ctx.lineTo(x - 5, 8); ctx.lineTo(x + 5, 8);
      ctx.closePath(); ctx.fill();
    }
  }, [tl, pps, scroll, fps]);

  const redrawAll = useCallback(() => { drawBody(); drawRuler(); }, [drawBody, drawRuler]);

  useEffect(() => { redrawAll(); }, [redrawAll, state.previewTick, peaksTick]);

  /* ── playhead 60fps ─────────────────────────────────────────────────── */
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = playheadRef.current;
      if (el && p) {
        const x = store.time.current * pps - scroll.left + GUTTER_W;
        el.style.transform = `translateX(${x}px)`;
        el.style.opacity = '1';
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pps, scroll.left, p]);

  /* ── scroll handling ────────────────────────────────────────────────── */
  const onScroll = () => {
    const area = scrollRef.current;
    if (!area) return;
    setScroll({ left: area.scrollLeft, top: area.scrollTop });
  };

  const zoomAt = (clientX: number, factor: number) => {
    const area = scrollRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const anchorTime = (area.scrollLeft + clientX - rect.left) / pps;
    const newPps = clamp(pps * factor, MIN_PPS, MAX_PPS);
    setPps(newPps);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollLeft = Math.max(0, anchorTime * newPps - (clientX - rect.left));
    });
  };

  useEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(e.clientX, e.deltaY < 0 ? 1.12 : 1 / 1.12);
      } else if (e.shiftKey) {
        e.preventDefault();
        area.scrollLeft += e.deltaY;
      }
    };
    area.addEventListener('wheel', onWheel, { passive: false });
    return () => area.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pps]);

  /* ── pointer interactions ────────────────────────────────────────────── */
  const eventToTime = (e: React.PointerEvent | React.MouseEvent): number => {
    const area = scrollRef.current!;
    const rect = area.getBoundingClientRect();
    return (area.scrollLeft + e.clientX - rect.left) / pps;
  };
  const eventToCanvas = (e: React.PointerEvent | React.MouseEvent) => {
    const area = scrollRef.current!;
    const rect = area.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const trackAtY = (y: number): Track | undefined => {
    for (const t of tracks) {
      const ty = trackOffsets.map.get(t.id)! - scroll.top;
      if (y >= ty && y < ty + t.height) return t;
    }
    return undefined;
  };
  const clipAt = (time: number, trackId: string): Clip | undefined => {
    if (!tl) return undefined;
    // topmost: iterate video tracks from top
    const track = tl.tracks.find(t => t.id === trackId);
    if (!track) return undefined;
    const candidates = tl.clips.filter(c => c.trackId === trackId && time >= c.start && time < c.start + c.duration);
    return candidates[candidates.length - 1];
  };

  const onBodyPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl || !p) return;
    const { x, y } = eventToCanvas(e);
    const time = eventToTime(e);
    const track = trackAtY(y);
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);

    if (tool === 'blade') {
      const targets = tl.clips.filter(c => time >= c.start + 1e-3 && time < c.start + c.duration - 1e-3);
      if (targets.length) {
        store.update('Blade', proj => {
          const t = activeTimeline(proj);
          for (const c of targets) splitClipAt(t, c.id, time);
        });
      }
      return;
    }

    // select tool: check clip edges first
    if (track) {
      const clip = clipAt(time, track.id);
      if (clip) {
        const clipX = clip.start * pps - scroll.left;
        const clipW = clip.duration * pps;
        const edge = 7;
        let mode: DragState['mode'] = 'move';
        if (Math.abs(x - clipX) <= edge) mode = 'trim-start';
        else if (Math.abs(x - (clipX + clipW)) <= edge) mode = 'trim-end';
        if (!state.selectedClipIds.includes(clip.id)) store.setSelection([clip.id], track.id);
        dragRef.current = {
          mode, clipId: clip.id, trackId: track.id,
          startX: x, startY: y,
          origStart: clip.start, origDuration: clip.duration, origInPoint: clip.inPoint, origTrackId: clip.trackId,
          moved: false, pointerId: e.pointerId,
        };
        return;
      }
    }
    // empty space → marquee
    dragRef.current = { mode: 'marquee', startX: x, startY: y, marquee: { x, y }, moved: false, pointerId: e.pointerId };
  };

  const onBodyPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || !tl || !p) return;
    const { x, y } = eventToCanvas(e);
    const time = eventToTime(e);
    drag.moved = true;

    if (drag.mode === 'trim-start' || drag.mode === 'trim-end') {
      const clipId = drag.clipId!;
      const threshold = state.snapEnabled ? 10 / pps : 0;
      const cand = snapCandidates(tl, { excludeClipIds: [clipId] });
      store.update('Trim', proj => {
        const t = activeTimeline(proj);
        if (drag.mode === 'trim-start') {
          const sn = state.snapEnabled ? snapTime(time, cand, threshold) : { time };
          trimClipStart(t, clipId, sn.time);
        } else {
          const clip = t.clips.find(c => c.id === clipId);
          if (!clip) return;
          const sn = state.snapEnabled ? snapTime(time, cand, threshold) : { time };
          const asset = clip.assetId ? proj.media.find(a => a.id === clip.assetId) : undefined;
          // forward clips may not extend past the end of source media
          const maxTotal = asset && asset.duration > 0 && !clip.reverse ? (asset.duration - clip.inPoint) / Math.abs(clip.speed || 1) : Infinity;
          trimClipEnd(t, clipId, Math.min(sn.time, clip.start + maxTotal));
        }
      });
      return;
    }

    if (drag.mode === 'move') {
      const clipId = drag.clipId!;
      const dx = (x - drag.startX) / pps;
      const threshold = state.snapEnabled ? 10 / pps : 0;
      const targetTrack = trackAtY(y);
      store.update('Move clip', proj => {
        const t = activeTimeline(proj);
        const clip = t.clips.find(c => c.id === clipId);
        if (!clip) return;
        let newStart = Math.max(0, (drag.origStart ?? 0) + dx);
        if (state.snapEnabled) {
          const end = newStart + clip.duration;
          const cand = snapCandidates(t, { excludeClipIds: [clipId] });
          const snapStart = snapTime(newStart, cand, threshold);
          const snapEnd = snapTime(end, cand, threshold);
          if (snapStart.snapped) newStart = snapStart.time;
          else if (snapEnd.snapped) newStart = snapEnd.time - clip.duration;
        }
        // track reassignment (video↔audio kinds enforced inside moveClip)
        let destTrackId = clip.trackId;
        const tt = targetTrack;
        if (tt) {
          const clipIsAudio = clip.kind === 'audio';
          if (clipIsAudio === (tt.kind === 'audio')) destTrackId = tt.id;
        }
        moveClip(t, clipId, destTrackId, newStart);
      });
      return;
    }

    if (drag.mode === 'marquee') {
      drag.marquee = { x, y };
      // compute selection from marquee rect in canvas coords
      const x0 = Math.min(drag.startX, x), x1 = Math.max(drag.startX, x);
      const y0 = Math.min(drag.startY, y), y1 = Math.max(drag.startY, y);
      const ids: string[] = [];
      for (const t of tracks) {
        const ty = trackOffsets.map.get(t.id)! - scroll.top;
        if (ty + t.height < y0 || ty > y1) continue;
        for (const clip of tl.clips) {
          if (clip.trackId !== t.id) continue;
          const cx = clip.start * pps - scroll.left, cw = clip.duration * pps;
          if (cx + cw >= x0 && cx <= x1) ids.push(clip.id);
        }
      }
      store.setSelection(ids);
      drawBody();
      return;
    }
  };
  const onBodyPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || !tl || !p) return;
    if (drag.mode === 'marquee') { drawBody(); return; }
    if ((drag.mode === 'move' || drag.mode === 'trim-start' || drag.mode === 'trim-end') && !drag.moved) {
      // click without drag: keep selection as set on pointerdown
    }
    void e;
  };

  const onBodyDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!tl || !p) return;
    const { x } = eventToCanvas(e);
    void x;
    const time = eventToTime(e);
    const hit = tl.markers.find(m => Math.abs(m.time - time) < 0.12);
    if (hit) {
      store.update('Delete marker', proj => {
        const t = activeTimeline(proj);
        t.markers = t.markers.filter(m => m.id !== hit.id);
      });
    }
  };

  const onRulerPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl) return;
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    const scrub = (ev: React.PointerEvent | React.MouseEvent) => {
      const time = Math.max(0, eventToTime(ev as React.PointerEvent));
      seek(clamp(time, 0, timelineDuration(tl)));
    };
    scrub(e);
    dragRef.current = { mode: 'scrub', startX: 0, startY: 0, moved: true, pointerId: e.pointerId };
    const move = (ev: PointerEvent) => {
      if (!scrollRef.current) return;
      const rect = scrollRef.current.getBoundingClientRect();
      const time = Math.max(0, (scrollRef.current.scrollLeft + ev.clientX - rect.left) / pps);
      seek(clamp(time, 0, timelineDuration(tl)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      dragRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onRulerDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const time = eventToTime(e);
    store.update('Add marker', proj => {
      const t = activeTimeline(proj);
      t.markers.push({ id: uid(), time: Math.max(0, time), name: `Marker ${t.markers.length + 1}`, color: '#e8b13c' });
    });
  };

  /* ── context menu ────────────────────────────────────────────────────── */
  const onBodyContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!tl || !p) return;
    const time = eventToTime(e);
    const { x, y } = eventToCanvas(e);
    const track = trackAtY(y);
    const clip = track ? clipAt(time, track.id) : undefined;
    if (clip) {
      if (!state.selectedClipIds.includes(clip.id)) store.setSelection([clip.id], track?.id);
      openContextMenu(e, [
        { section: clip.name },
        { label: 'Cut', shortcut: 'Ctrl+X', onClick: () => store.cutSelection() },
        { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => store.copySelection() },
        { label: 'Duplicate', shortcut: 'Ctrl+D', onClick: () => store.duplicateSelection() },
        { separator: true },
        { label: 'Split at Playhead', shortcut: 'S', onClick: () => store.splitAtPlayhead() },
        { label: clip.enabled ? 'Disable Clip' : 'Enable Clip', onClick: () => store.update('Toggle clip', proj => { const t = activeTimeline(proj); const c = t.clips.find(c => c.id === clip.id); if (c) c.enabled = !c.enabled; }) },
        { label: 'Remove Effect Stack', onClick: () => store.update('Clear effects', proj => { const t = activeTimeline(proj); const c = t.clips.find(c => c.id === clip.id); if (c) c.effects = []; }) },
        { separator: true },
        { label: 'Delete', shortcut: 'Del', danger: true, onClick: () => store.deleteSelection(false) },
        { label: 'Ripple Delete (close gap)', shortcut: 'Shift+Del', danger: true, onClick: () => store.deleteSelection(true) },
      ]);
      return;
    }
    openContextMenu(e, [
      { label: 'Paste at Playhead', shortcut: 'Ctrl+V', onClick: () => store.paste() },
      { label: 'Add Text', onClick: () => { /* via palette; here: direct */ } },
      { separator: true },
      { label: 'Add Video Track', onClick: () => store.update('Add video track', proj => { addTrack(activeTimeline(proj), 'video'); }) },
      { label: 'Add Audio Track', onClick: () => store.update('Add audio track', proj => { addTrack(activeTimeline(proj), 'audio'); }) },
      { label: 'Add Marker', shortcut: 'M', onClick: () => store.update('Add marker', proj => { activeTimeline(proj).markers.push({ id: uid(), time: store.time.current, name: 'Marker', color: '#e8b13c' }); }) },
    ]);
  };

  /* ── drop from media pool ────────────────────────────────────────────── */
  const onDrop = (e: React.DragEvent) => {
    if (!tl || !p) return;
    e.preventDefault();
    let assetId = e.dataTransfer.getData('application/x-vidup-asset');
    if (!assetId) {
      // dropped files directly onto the timeline
      const files = Array.from(e.dataTransfer.files);
      if (files.length) { void store.importFiles(files); }
      return;
    }
    const asset = p.media.find(a => a.id === assetId);
    if (!asset) return;
    const time = Math.max(0, eventToTime(e as unknown as React.MouseEvent));
    const { y } = eventToCanvas(e as unknown as React.PointerEvent);
    const track = trackAtY(y);
    const isAudio = asset.kind === 'audio';
    store.update('Add to timeline', proj => {
      const t = activeTimeline(proj);
      let dest: Track | undefined = track;
      if (!dest || (dest.kind === 'audio') !== isAudio) {
        dest = t.tracks.find(tr => (tr.kind === 'audio') === isAudio);
      }
      if (!dest) return;
      const duration = asset.kind === 'image' ? 5 : Math.max(0.5, asset.duration);
      t.clips.push({
        id: uid(),
        kind: asset.kind === 'image' ? 'image' : asset.kind,
        trackId: dest.id, name: asset.name, assetId: asset.id,
        start: Math.floor(time * (proj.settings.fps || 30)) / (proj.settings.fps || 30),
        duration, inPoint: 0, speed: 1, reverse: false,
        volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, opacity: 1, blendMode: 'normal',
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 },
        effects: [], masks: [], keyframes: [],
        enabled: true, linkedClipId: null, fusionGraphId: null,
      });
    });
  };

  if (!p || !tl) return <div className="empty-state">No project open</div>;

  return (
    <div className="timeline-root">
      {/* toolbar */}
      <div className="tl-toolbar">
        <button className={`btn btn-icon btn-ghost${tool === 'select' ? ' active' : ''}`} title="Select / Trim (V)" onClick={() => setTool('select')}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6 3l12 9-7 1.5L7.5 20z" /></svg>
        </button>
        <button className={`btn btn-icon btn-ghost${tool === 'blade' ? ' active' : ''}`} title="Blade — split clips (B)" onClick={() => setTool('blade')}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="6" cy="6" r="2.6" /><circle cx="6" cy="18" r="2.6" /><path d="M8 7.5L20 19M8 16.5L20 5" /></svg>
        </button>
        <div style={{ width: 1, height: 18, background: 'var(--border)' }} />
        <button className="btn btn-icon btn-ghost" title="Zoom out" onClick={() => setPps(v => clamp(v / 1.25, MIN_PPS, MAX_PPS))}>−</button>
        <input type="range" className="ux" min={Math.log(MIN_PPS)} max={Math.log(MAX_PPS)} step={0.02} value={Math.log(pps)} onChange={e => setPps(Math.exp(Number(e.target.value)))} style={{ width: 110 }} title="Timeline zoom" />
        <button className="btn btn-icon btn-ghost" title="Zoom in" onClick={() => setPps(v => clamp(v * 1.25, MIN_PPS, MAX_PPS))}>+</button>
        <button className="btn btn-sm btn-ghost" title="Zoom to fit project" onClick={() => {
          const area = scrollRef.current;
          if (!area) return;
          const end = timelineDuration(tl);
          if (end > 0) setPps(clamp((area.clientWidth - 40) / end, MIN_PPS, MAX_PPS));
        }}>Fit</button>
        <div style={{ width: 1, height: 18, background: 'var(--border)' }} />
        <button className={`btn btn-icon btn-ghost${state.snapEnabled ? ' active' : ''}`} title="Snapping (N)" onClick={() => store.setSnapEnabled(!state.snapEnabled)}>🧲</button>
        <button className={`btn btn-icon btn-ghost${state.magneticEnabled ? ' active' : ''}`} title="Magnetic timeline — delete leaves no gaps (ripple)" onClick={() => store.setMagneticEnabled(!state.magneticEnabled)}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M5 4h4v7a5 5 0 0 0 10 0V4h4v7a9 9 0 0 1-18 0z" /></svg>
        </button>
        <button className="btn btn-icon btn-ghost" title="Split at playhead (S)" onClick={() => store.splitAtPlayhead()}>✂</button>
        <button className="btn btn-icon btn-ghost" title="Add marker (M)" onClick={() => store.update('Add marker', proj => { activeTimeline(proj).markers.push({ id: uid(), time: store.time.current, name: 'Marker', color: '#e8b13c' }); })}>⚑</button>
        <div style={{ width: 1, height: 18, background: 'var(--border)' }} />
        <button className="btn btn-sm btn-ghost" title="Add video track" onClick={() => store.update('Add video track', proj => { addTrack(activeTimeline(proj), 'video'); })}>+V</button>
        <button className="btn btn-sm btn-ghost" title="Add audio track" onClick={() => store.update('Add audio track', proj => { addTrack(activeTimeline(proj), 'audio'); })}>+A</button>
        <TimecodeInput />
        <span style={{ marginLeft: 'auto', fontSize: 9.5, color: 'var(--text-2)', letterSpacing: '.06em' }}>{state.selectedClipIds.length ? `${state.selectedClipIds.length} SELECTED` : ''}</span>
      </div>

      {/* ruler + tracks */}
      <div className="tl-body" style={{ position: 'relative' }}>
        {/* gutter */}
        <div className="tl-gutter" style={{ width: GUTTER_W, top: 0, bottom: 0, position: 'absolute', left: 0, zIndex: 5 }}>
          <div style={{ height: RULER_H, borderBottom: '1px solid var(--border-strong)', display: 'flex', alignItems: 'center', padding: '0 10px', fontSize: 9, letterSpacing: '.12em', color: 'var(--text-2)', background: 'var(--bg-2)' }}>TRACKS</div>
          <div style={{ transform: `translateY(${-scroll.top}px)` }}>
            {tracks.map(t => (
              <div
                key={t.id}
                className="tl-track-header"
                style={{ position: 'relative', height: t.height, borderLeft: `3px solid ${t.colorLabel || (t.kind === 'video' ? '#3d4a63' : '#2c4a35')}` }}
                onContextMenu={e => openContextMenu(e, [
                  { section: t.name },
                  { label: t.kind === 'video' ? 'Hide / Show Track' : 'Mute / Unmute Track', onClick: () => store.update('Track visibility', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (!tr) return; if (tr.kind === 'video') tr.hidden = !tr.hidden; else tr.muted = !tr.muted; }) },
                  { label: 'Lock / Unlock Track', onClick: () => store.update('Track lock', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.locked = !tr.locked; }) },
                  ...(t.kind === 'audio' ? [{ label: t.solo ? 'Unsolo Track' : 'Solo Track', onClick: () => store.update('Track solo', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.solo = !tr.solo; }) }] : []),
                  { separator: true },
                  { label: 'Move Track Up', onClick: () => store.update('Move track', proj => { moveTrack(activeTimeline(proj), t.id, -1); }) },
                  { label: 'Move Track Down', onClick: () => store.update('Move track', proj => { moveTrack(activeTimeline(proj), t.id, 1); }) },
                  { separator: true },
                  { section: 'Color label' },
                  ...([['#e8b13c', 'Gold'], ['#ff5d5d', 'Red'], ['#4cc26b', 'Green'], ['#3fa7ff', 'Blue'], ['#b084f5', 'Purple'], ['#f070c0', 'Pink']] as const).map(([c, name]) => ({ label: `● ${name}`, onClick: () => store.update('Track color', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.colorLabel = tr.colorLabel === c ? '' : c; }) })),
                  { separator: true },
                  { label: 'Delete Track (must be empty)', danger: true, onClick: () => store.update('Delete track', proj => { if (!removeTrack(activeTimeline(proj), t.id)) store.toast('Track is not empty — move or delete its clips first', 'error'); }) },
                ])}
              >
                <div className="tl-track-row">
                  <span className="tl-track-name" style={{ color: t.kind === 'video' ? '#9db6e0' : '#7fd9a5' }}>{t.name}</span>
                  <div className="tl-track-controls">
                    <button className={`tl-mini-btn${t.locked ? ' on' : ''}`} title="Lock track" onClick={() => store.update('Lock track', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.locked = !tr.locked; })}>{t.locked ? '🔒' : '🔓'}</button>
                    {t.kind === 'video'
                      ? <button className={`tl-mini-btn${t.hidden ? ' warn' : ''}`} title="Hide track" onClick={() => store.update('Hide track', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.hidden = !tr.hidden; })}>{t.hidden ? '🙈' : '👁'}</button>
                      : <button className={`tl-mini-btn${t.muted ? ' warn' : ''}`} title="Mute track" onClick={() => store.update('Mute track', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.muted = !tr.muted; })}>{t.muted ? '🔇' : '🔊'}</button>}
                    {t.kind === 'audio' && <button className={`tl-mini-btn${t.solo ? ' on' : ''}`} title="Solo track" onClick={() => store.update('Solo track', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.solo = !tr.solo; })}>S</button>}
                  </div>
                </div>
                <div className="tl-track-row" style={{ gap: 6 }}>
                  <input
                    type="range" className="ux" min={0} max={100} value={Math.round((t.opacity ?? 1) * 100)}
                    style={{ width: 70, height: 3 }}
                    title={`Track opacity ${Math.round((t.opacity ?? 1) * 100)}%`}
                    onChange={e => store.update('Track opacity', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.opacity = Number(e.target.value) / 100; })}
                  />
                  <button className="tl-mini-btn" style={{ fontSize: 8 }} title="Track height" onClick={() => store.update('Track height', proj => { const tr = activeTimeline(proj).tracks.find(x => x.id === t.id); if (tr) tr.height = tr.height >= 96 ? 44 : tr.height + 12; })}>↕</button>
                  <span style={{ fontSize: 8, color: 'var(--text-2)' }}>{t.kind === 'video' ? 'V' : 'A'}</span>
                </div>
                {t.locked && <div className="tl-lock-bar" />}
              </div>
            ))}
          </div>
        </div>

        {/* ruler strip */}
        <div style={{ position: 'absolute', left: GUTTER_W, right: 0, top: 0, height: RULER_H, overflow: 'hidden', zIndex: 4, borderBottom: '1px solid var(--border)' }}>
          <canvas ref={rulerCanvas} className="ruler" onPointerDown={onRulerPointerDown} onDoubleClick={onRulerDoubleClick} style={{ display: 'block' }} />
        </div>

        {/* scrollable clip area */}
        <div
          ref={scrollRef}
          className="tl-scroll"
          style={{ position: 'absolute', left: GUTTER_W, right: 0, top: RULER_H, bottom: 0, overflow: 'auto' }}
          onScroll={onScroll}
          onDrop={onDrop}
          onDragOver={e => e.preventDefault()}
        >
          <div ref={spacerRef} style={{ width: contentW, height: trackOffsets.total, position: 'relative' }} />
          <canvas
            ref={bodyCanvas}
            className="tl-canvas"
            style={{ position: 'sticky', top: 0, left: 0, display: 'block', touchAction: 'none', cursor: tool === 'blade' ? 'crosshair' : 'default' }}
            onPointerDown={onBodyPointerDown}
            onPointerMove={onBodyPointerMove}
            onPointerUp={onBodyPointerUp}
            onDoubleClick={onBodyDoubleClick}
            onContextMenu={onBodyContextMenu}
          />
        </div>

        {/* playhead (60fps DOM transform, spans ruler + tracks) */}
        <div
          ref={playheadRef}
          style={{
            position: 'absolute', top: 0, bottom: 0, left: 0, width: 0, zIndex: 6, pointerEvents: 'none',
            borderLeft: '1.5px solid #ffd34d', opacity: 0,
          }}
        />
      </div>
    </div>
  );
}

/* ── helpers ─────────────────────────────────────────────────────── */
function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
const thumbImages = new Map<string, HTMLImageElement>();
function getThumbImage(src: string): HTMLImageElement {
  let img = thumbImages.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    thumbImages.set(src, img);
  }
  return img;
}

function TimecodeInput() {
  const state = useApp();
  const fps = state.project?.settings.fps ?? 30;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const displayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (displayRef.current) displayRef.current.textContent = formatTimecode(store.time.current, fps);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps]);
  if (!editing) {
    return (
      <button
        ref={displayRef}
        className="btn btn-ghost mono"
        style={{ color: 'var(--accent)', minWidth: 86, justifyContent: 'center' }}
        title="Click to edit — accepts HH:MM:SS:FF or seconds"
        onClick={() => { setEditing(true); setValue(store.time.current.toFixed(3)); setTimeout(() => ref.current?.select(), 30); }}
      />
    );
  }
  return (
    <input
      ref={ref}
      className="input mono"
      style={{ width: 110 }}
      autoFocus
      value={value}
      onChange={e => setValue(e.target.value)}
      onBlur={() => setEditing(false)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          if (e.key === 'Enter') {
            const tc = parseTimecode(value, fps);
            if (tc !== null) seek(tc);
            else if (isFinite(Number(value))) seek(Math.max(0, Number(value)));
            else store.toast('Invalid timecode', 'error');
          }
          setEditing(false);
        }
      }}
    />
  );
}
