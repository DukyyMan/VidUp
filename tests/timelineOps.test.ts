import { describe, it, expect, beforeEach } from 'vitest';
import {
  trimClipStart, trimClipEnd, splitClipAt, moveClip, removeClips, rippleDeleteClips,
  duplicateClips, pasteClipsAt, snapTime, snapCandidates, addTrack, removeTrack, moveTrack, MIN_CLIP,
} from '../src/core/timelineOps';
import { newTimeline } from '../src/core/types';
import type { Clip, Timeline } from '../src/core/types';
import { uid, DEFAULT_TRANSFORM } from './helpers';

let tl: Timeline;
let videoTrackId: string;
let audioTrackId: string;

function makeClip(over: Partial<Clip> = {}): Clip {
  return {
    id: uid(), kind: 'video', trackId: videoTrackId, name: 'Clip',
    assetId: 'asset-1', start: 1, duration: 4, inPoint: 0.5, speed: 1, reverse: false,
    volume: 1, pan: 0, fadeIn: 0.5, fadeOut: 0.5, opacity: 1, blendMode: 'normal',
    transform: { ...DEFAULT_TRANSFORM }, effects: [], masks: [], keyframes: [],
    enabled: true, linkedClipId: null, fusionGraphId: null, ...over,
  };
}

beforeEach(() => {
  tl = newTimeline('Test');
  videoTrackId = tl.tracks.find(t => t.kind === 'video')!.id;
  audioTrackId = tl.tracks.find(t => t.kind === 'audio')!.id;
});

describe('trimClipStart', () => {
  it('extends start left but never before source media start', () => {
    const c = makeClip({ start: 2, inPoint: 0.75 });
    tl.clips.push(c);
    const r = trimClipStart(tl, c.id, 0.5);
    expect(r.ok).toBe(true);
    expect(c.start).toBeCloseTo(1.25); // clamped by inPoint handle
    expect(c.inPoint).toBeCloseTo(0);
    expect(c.duration).toBeCloseTo(4.75);
  });
  it('moving start right shortens the clip and advances inPoint', () => {
    const c = makeClip({ start: 2, inPoint: 0 });
    tl.clips.push(c);
    trimClipStart(tl, c.id, 3);
    expect(c.duration).toBeCloseTo(3);
    expect(c.inPoint).toBeCloseTo(1);
  });
  it('never collapses below MIN_CLIP', () => {
    const c = makeClip({ start: 2, duration: 2 });
    tl.clips.push(c);
    trimClipStart(tl, c.id, 99);
    expect(c.duration).toBeGreaterThanOrEqual(MIN_CLIP);
  });
});

describe('trimClipEnd', () => {
  it('clamps to maxExtension', () => {
    const c = makeClip({ start: 1, duration: 4 });
    tl.clips.push(c);
    trimClipEnd(tl, c.id, 99, 2);
    expect(c.duration).toBeCloseTo(6);
  });
  it('never shorter than MIN_CLIP', () => {
    const c = makeClip({ start: 1, duration: 4 });
    tl.clips.push(c);
    trimClipEnd(tl, c.id, -5);
    expect(c.duration).toBeGreaterThanOrEqual(MIN_CLIP);
  });
});

describe('splitClipAt', () => {
  it('produces two clips with correct inPoints and keyframe split', () => {
    const c = makeClip({ start: 1, duration: 4, inPoint: 0 });
    c.keyframes.push({ id: uid(), property: 'opacity', keyframes: [
      { id: uid(), time: 0.5, value: 0, easing: 'linear' },
      { id: uid(), time: 2.5, value: 1, easing: 'linear' },
    ] });
    tl.clips.push(c);
    const rightId = splitClipAt(tl, c.id, 3);
    expect(rightId).toBeTruthy();
    const [left, right] = [tl.clips.find(x => x.id === c.id)!, tl.clips.find(x => x.id === rightId)!];
    expect(left.duration).toBeCloseTo(2);
    expect(right.duration).toBeCloseTo(2);
    expect(right.inPoint).toBeCloseTo(2);
    expect(left.keyframes[0].keyframes.map(k => k.time)).toEqual([0.5]);
    expect(right.keyframes[0].keyframes.map(k => k.time)).toEqual([0.5]);
    expect(right.transitionIn).toBeUndefined();
    expect(right.fadeIn).toBe(0);
  });
  it('refuses to split outside the clip', () => {
    const c = makeClip({ start: 1, duration: 2 });
    tl.clips.push(c);
    expect(splitClipAt(tl, c.id, 1)).toBeNull();
    expect(splitClipAt(tl, c.id, 3.5)).toBeNull();
  });
});

describe('moveClip', () => {
  it('moves to another track of matching kind', () => {
    const c = makeClip();
    tl.clips.push(c);
    const otherVideo = tl.tracks.filter(t => t.kind === 'video')[1].id;
    const r = moveClip(tl, c.id, otherVideo, 5);
    expect(r.ok).toBe(true);
    expect(c.trackId).toBe(otherVideo);
    expect(c.start).toBe(5);
  });
  it('refuses video clip on audio track', () => {
    const c = makeClip();
    tl.clips.push(c);
    const r = moveClip(tl, c.id, audioTrackId, 5);
    expect(r.ok).toBe(false);
  });
  it('refuses locked tracks', () => {
    const c = makeClip();
    tl.clips.push(c);
    tl.tracks[0].locked = true;
    const r = moveClip(tl, c.id, tl.tracks[0].id, 5);
    expect(r.ok).toBe(false);
  });
});

describe('delete ops', () => {
  it('removeClips deletes without rippling', () => {
    const a = makeClip({ start: 0, duration: 2 }), b = makeClip({ start: 5, duration: 2 });
    tl.clips.push(a, b);
    removeClips(tl, [a.id]);
    expect(tl.clips).toHaveLength(1);
    expect(tl.clips[0].start).toBe(5);
  });
  it('rippleDeleteClips closes the gap on the track', () => {
    const a = makeClip({ start: 0, duration: 2 });
    const b = makeClip({ start: 2, duration: 2 });
    const c = makeClip({ start: 4, duration: 2 });
    tl.clips.push(a, b, c);
    rippleDeleteClips(tl, [b.id]);
    expect(tl.clips.find(x => x.id === c.id)!.start).toBeCloseTo(2);
  });
});

describe('duplicate + paste', () => {
  it('duplicateClips offsets by the copied duration', () => {
    const c = makeClip({ start: 1, duration: 2 });
    tl.clips.push(c);
    const [newId] = duplicateClips(tl, [c.id]);
    const copy = tl.clips.find(x => x.id === newId)!;
    expect(copy.start).toBeCloseTo(3);
    expect(copy.id).not.toBe(c.id);
  });
  it('pasteClipsAt pastes relative to the playhead', () => {
    const c = makeClip({ start: 5, duration: 2 });
    tl.clips.push(c);
    const payload = JSON.parse(JSON.stringify([c])) as Clip[];
    const ids = pasteClipsAt(tl, payload, 10);
    expect(ids).toHaveLength(1);
    expect(tl.clips.find(x => x.id === ids[0])!.start).toBeCloseTo(10);
  });
});

describe('snapping', () => {
  it('snaps within threshold and reports the candidate', () => {
    const r = snapTime(9.97, [0, 10], 0.08);
    expect(r.snapped).toBe(true);
    expect(r.time).toBe(10);
  });
  it('does not snap outside threshold', () => {
    const r = snapTime(9.5, [0, 10], 0.08);
    expect(r.snapped).toBe(false);
    expect(r.time).toBe(9.5);
  });
  it('snapCandidates includes clip edges and markers', () => {
    const c = makeClip({ start: 3, duration: 2 });
    tl.clips.push(c);
    tl.markers.push({ id: uid(), time: 8, name: 'M', color: '#fff' });
    const cand = snapCandidates(tl);
    expect(cand).toContain(3);
    expect(cand).toContain(5);
    expect(cand).toContain(8);
    const excl = snapCandidates(tl, { excludeClipIds: [c.id] });
    expect(excl).not.toContain(3);
    expect(excl).toContain(8);
  });
});

describe('track ops', () => {
  it('addTrack appends a track of the requested kind', () => {
    const before = tl.tracks.length;
    const t = addTrack(tl, 'video');
    expect(tl.tracks).toHaveLength(before + 1);
    expect(t.kind).toBe('video');
  });
  it('removeTrack refuses non-empty tracks', () => {
    const v = tl.tracks.find(t => t.kind === 'video')!;
    tl.clips.push(makeClip({ trackId: v.id }));
    expect(removeTrack(tl, v.id)).toBe(false);
  });
  it('removeTrack deletes empty tracks', () => {
    const before = tl.tracks.length;
    expect(removeTrack(tl, tl.tracks.find(t => t.kind === 'audio')!.id)).toBe(true);
    expect(tl.tracks).toHaveLength(before - 1);
  });
  it('moveTrack reorders', () => {
    const [a, b] = tl.tracks.filter(t => t.kind === 'video');
    const ok = moveTrack(tl, b.id, -1);
    expect(ok).toBe(true);
    expect(tl.tracks.filter(t => t.kind === 'video')[0].id).toBe(b.id);
    expect(tl.tracks.filter(t => t.kind === 'video')[1].id).toBe(a.id);
  });
});
