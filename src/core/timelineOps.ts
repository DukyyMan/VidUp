/**
 * Pure timeline editing operations. No DOM, no React — fully unit-testable.
 * Functions operate in place on a timeline object the caller has already cloned
 * (the store clones before calling), so undo can be implemented as snapshots.
 */
import type { Clip, Timeline, Track, TrackKind } from './types';
import { uid } from './format';

export interface OpResult {
  ok: boolean;
  message?: string;
}

export function findClip(tl: Timeline, clipId: string): Clip | undefined {
  return tl.clips.find(c => c.id === clipId);
}

export const MIN_CLIP = 1 / 240; // one frame at 240fps

/** Trim the start edge of a clip to `newStart` (timeline seconds). */
export function trimClipStart(tl: Timeline, clipId: string, newStart: number): OpResult {
  const clip = findClip(tl, clipId);
  if (!clip) return { ok: false, message: 'Clip not found' };
  newStart = Math.max(0, newStart);
  const end = clip.start + clip.duration;
  // clamp so the source inPoint never goes below 0 (generated content has unbounded handles)
  const generated = clip.kind === 'text' || clip.kind === 'adjustment' || clip.kind === 'solid';
  if (!generated) {
    const maxExtendBefore = clip.inPoint / Math.abs(clip.speed || 1);
    newStart = Math.max(newStart, clip.start - maxExtendBefore);
  }
  newStart = Math.min(newStart, end - MIN_CLIP);
  const delta = newStart - clip.start;
  if (Math.abs(delta) < 1e-9) return { ok: true };
  clip.start = newStart;
  clip.duration = end - newStart;
  if (!generated) clip.inPoint = Math.max(0, clip.inPoint + delta * (clip.speed || 1));
  return { ok: true };
}

/**
 * Trim the end edge of a clip to `newEnd` (timeline seconds).
 * `maxExtension` = how many seconds the media may grow beyond the current out point
 * (Infinity for generated content). Callers compute it from the asset.
 */
export function trimClipEnd(tl: Timeline, clipId: string, newEnd: number, maxExtension = Infinity): OpResult {
  const clip = findClip(tl, clipId);
  if (!clip) return { ok: false, message: 'Clip not found' };
  const minEnd = clip.start + MIN_CLIP;
  const maxEnd = clip.start + clip.duration + maxExtension;
  const clamped = Math.min(Math.max(newEnd, minEnd), maxEnd);
  clip.duration = Math.max(MIN_CLIP, clamped - clip.start);
  return { ok: true, message: clamped !== newEnd ? 'Trimmed to end of media' : undefined };
}

/** Split a clip at absolute timeline time. Returns the id of the right-hand clip, or null. */
export function splitClipAt(tl: Timeline, clipId: string, time: number): string | null {
  const clip = findClip(tl, clipId);
  if (!clip) return null;
  if (time <= clip.start + 1e-4 || time >= clip.start + clip.duration - 1e-4) return null;
  const leftDuration = time - clip.start;
  const rightDuration = clip.duration - leftDuration;
  const offset = leftDuration * (clip.speed || 1);

  const right: Clip = JSON.parse(JSON.stringify(clip)) as Clip;
  right.id = uid();
  right.start = clip.start + leftDuration;
  right.duration = rightDuration;
  right.inPoint = clip.inPoint + offset;
  right.fadeIn = 0;
  right.transitionIn = undefined;
  right.linkedClipId = null;
  right.fusionGraphId = null;
  right.keyframes = clip.keyframes.map(tr => ({
    ...tr,
    id: uid(),
    keyframes: tr.keyframes
      .filter(k => k.time >= leftDuration)
      .map(k => ({ ...k, id: uid(), time: k.time - leftDuration })),
  })).filter(tr => tr.keyframes.length > 0);

  const leftTracks = clip.keyframes.map(tr => ({
    ...tr,
    keyframes: tr.keyframes.filter(k => k.time < leftDuration),
  })).filter(tr => tr.keyframes.length > 0);

  clip.duration = leftDuration;
  clip.fadeOut = 0;
  clip.keyframes = leftTracks;

  tl.clips.push(right);
  return right.id;
}

export function moveClip(tl: Timeline, clipId: string, trackId: string, start: number): OpResult {
  const clip = findClip(tl, clipId);
  if (!clip) return { ok: false, message: 'Clip not found' };
  const track = tl.tracks.find(t => t.id === trackId);
  if (!track) return { ok: false, message: 'Track not found' };
  if (track.locked) return { ok: false, message: `Track ${track.name} is locked` };
  const kindOk = (clip.kind === 'audio') === (track.kind === 'audio');
  if (!kindOk && clip.kind !== 'image') {
    // images may go on audio? no — images are video-kind for placement purposes
    return { ok: false, message: `Cannot place ${clip.kind} clip on ${track.kind} track ${track.name}` };
  }
  clip.start = Math.max(0, start);
  clip.trackId = trackId;
  return { ok: true };
}

/** Remove clips; returns removed clip ids. Plain delete (leaves gaps). */
export function removeClips(tl: Timeline, clipIds: string[]): string[] {
  const set = new Set(clipIds);
  const removed = tl.clips.filter(c => set.has(c.id)).map(c => c.id);
  tl.clips = tl.clips.filter(c => !set.has(c.id));
  return removed;
}

/** Ripple delete: remove clips and close the gaps on each affected track by shifting subsequent clips left. */
export function rippleDeleteClips(tl: Timeline, clipIds: string[]): string[] {
  const set = new Set(clipIds);
  const removed = tl.clips.filter(c => set.has(c.id));
  tl.clips = tl.clips.filter(c => !set.has(c.id));
  const byTrack = new Map<string, { at: number; len: number }[]>();
  for (const c of removed) {
    const arr = byTrack.get(c.trackId) ?? [];
    arr.push({ at: c.start, len: c.duration });
    byTrack.set(c.trackId, arr);
  }
  for (const [trackId, gaps] of byTrack) {
    gaps.sort((a, b) => a.at - b.at);
    for (const g of gaps) {
      for (const c of tl.clips) {
        if (c.trackId !== trackId) continue;
        if (c.start >= g.at + g.len - 1e-6) c.start -= g.len;
      }
    }
  }
  return removed.map(c => c.id);
}

/** Duplicate clips — copies are placed after the end of the pasted block. */
export function duplicateClips(tl: Timeline, clipIds: string[]): string[] {
  const selected = tl.clips.filter(c => clipIds.includes(c.id));
  if (!selected.length) return [];
  const minStart = Math.min(...selected.map(c => c.start));
  const maxEnd = Math.max(...selected.map(c => c.start + c.duration));
  const dt = maxEnd - minStart;
  const newIds: string[] = [];
  for (const c of selected) {
    const copy: Clip = JSON.parse(JSON.stringify(c));
    copy.id = uid();
    copy.start = Math.max(0, c.start + dt);
    copy.linkedClipId = null;
    copy.transitionIn = undefined;
    tl.clips.push(copy);
    newIds.push(copy.id);
  }
  return newIds;
}

/** Paste a copied clip block at a target time, preserving relative offsets. */
export function pasteClipsAt(tl: Timeline, payload: Clip[], atTime: number, destTrackId?: string): string[] {
  if (!payload.length) return [];
  const minStart = Math.min(...payload.map(c => c.start));
  const newIds: string[] = [];
  for (const c of payload) {
    const dest = destTrackId ?? c.trackId;
    const track = tl.tracks.find(t => t.id === dest);
    if (!track) continue;
    const clipIsAudio = c.kind === 'audio';
    if (clipIsAudio !== (track.kind === 'audio')) continue; // no cross-kind paste
    const copy: Clip = JSON.parse(JSON.stringify(c));
    copy.id = uid();
    copy.start = Math.max(0, atTime + (c.start - minStart));
    copy.transitionIn = undefined;
    copy.trackId = dest;
    tl.clips.push(copy);
    newIds.push(copy.id);
  }
  return newIds;
}

/** Snap `t` against candidates within `threshold` seconds. */
export function snapTime(t: number, candidates: number[], threshold: number): { time: number; snapped: boolean; candidate?: number } {
  let best = t;
  let bestDist = threshold;
  let found = false;
  for (const c of candidates) {
    const d = Math.abs(c - t);
    if (d <= bestDist) { bestDist = d; best = c; found = true; }
  }
  return { time: best, snapped: found, candidate: found ? best : undefined };
}

export function snapCandidates(
  tl: Timeline,
  opts: { includeClips?: boolean; includeMarkers?: boolean; excludeClipIds?: string[] } = {},
): number[] {
  const { includeClips = true, includeMarkers = true, excludeClipIds = [] } = opts;
  const out: number[] = [];
  if (includeClips) {
    const excl = new Set(excludeClipIds);
    for (const c of tl.clips) {
      if (excl.has(c.id)) continue;
      out.push(c.start, c.start + c.duration);
    }
  }
  if (includeMarkers) for (const m of tl.markers) out.push(m.time);
  return out;
}

export function moveTrack(tl: Timeline, trackId: string, dir: -1 | 1): boolean {
  const i = tl.tracks.findIndex(t => t.id === trackId);
  if (i < 0) return false;
  const j = i + dir;
  if (j < 0 || j >= tl.tracks.length) return false;
  if (tl.tracks[i].kind !== tl.tracks[j].kind) return false;
  const a = tl.tracks[i];
  tl.tracks[i] = tl.tracks[j];
  tl.tracks[j] = a;
  return true;
}

export function addTrack(tl: Timeline, kind: TrackKind): Track {
  const n = tl.tracks.filter(t => t.kind === kind).length + 1;
  const track: Track = {
    id: uid(), kind,
    name: kind === 'video' ? `V${n}` : `A${n}`,
    locked: false, hidden: false, muted: false, solo: false,
    colorLabel: '', height: kind === 'video' ? 64 : 48, opacity: 1, blendMode: 'normal',
    gain: 1, pan: 0, fx: [], duckEnabled: false, duckFrom: [], duckAmount: -9, duckAttack: 15, duckRelease: 220,
  };
  if (kind === 'video') {
    const idx = tl.tracks.findIndex(t => t.kind === 'audio');
    if (idx >= 0) tl.tracks.splice(idx, 0, track); else tl.tracks.push(track);
  } else {
    tl.tracks.push(track);
  }
  return track;
}

/** Remove a track. Refuses to remove a track that still has clips. */
export function removeTrack(tl: Timeline, trackId: string): boolean {
  const t = tl.tracks.find(t => t.id === trackId);
  if (!t) return false;
  if (tl.clips.some(c => c.trackId === trackId)) return false;
  tl.tracks = tl.tracks.filter(t => t.id !== trackId);
  return true;
}
