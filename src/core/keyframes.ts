import type { Keyframe, KeyframeTrack } from './types';
import { applyEasing } from './easing';

/** Evaluate a keyframe track at time t (seconds, relative to clip start). */
export function evalKeyframes(kf: Keyframe[] | undefined, t: number, fallback: number): number {
  if (!kf || kf.length === 0) return fallback;
  if (kf.length === 1) return kf[0].value;
  const sorted = [...kf].sort((a, b) => a.time - b.time);
  if (t <= sorted[0].time) return sorted[0].value;
  if (t >= sorted[sorted.length - 1].time) return sorted[sorted.length - 1].value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (t >= a.time && t <= b.time) {
      const span = b.time - a.time;
      const local = span === 0 ? 0 : (t - a.time) / span;
      const eased = applyEasing(a.easing, local); // easing stored on the outgoing keyframe
      return a.value + (b.value - a.value) * eased;
    }
  }
  return fallback;
}

export function evalTrack(track: KeyframeTrack | undefined, t: number, fallback: number): number {
  if (!track) return fallback;
  return evalKeyframes(track.keyframes, t, fallback);
}

export function findTrack(tracks: KeyframeTrack[], property: string): KeyframeTrack | undefined {
  return tracks.find(k => k.property === property);
}

/** Insert or replace a keyframe; keeps the array sorted. Returns new array. */
export function upsertKeyframe(kf: Keyframe[], frame: Keyframe): Keyframe[] {
  const EPS = 1 / 240;
  const idx = kf.findIndex(k => Math.abs(k.time - frame.time) < EPS);
  const next = idx >= 0
    ? kf.map((k, i) => (i === idx ? { ...frame, id: k.id } : k))
    : [...kf, frame];
  next.sort((a, b) => a.time - b.time);
  return next;
}

export function removeKeyframeAt(kf: Keyframe[], time: number): Keyframe[] {
  const EPS = 1 / 240;
  return kf.filter(k => Math.abs(k.time - time) >= EPS);
}

export function keyframeAt(kf: Keyframe[], time: number): Keyframe | undefined {
  const EPS = 1 / 240;
  return kf.find(k => Math.abs(k.time - time) < EPS);
}
