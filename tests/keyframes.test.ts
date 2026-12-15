import { describe, it, expect } from 'vitest';
import { evalKeyframes, evalTrack, findTrack, upsertKeyframe, removeKeyframeAt, keyframeAt } from '../src/core/keyframes';
import type { Keyframe } from '../src/core/types';
import { uid } from '../src/core/format';

const k = (time: number, value: number, easing: Keyframe['easing'] = 'linear'): Keyframe => ({ id: uid(), time, value, easing });

describe('evalKeyframes', () => {
  const track = [k(0, 0), k(1, 10), k(2, 20)];
  it('interpolates linearly between keyframes', () => {
    expect(evalKeyframes(track, 0.5, 0)).toBeCloseTo(5);
    expect(evalKeyframes(track, 1.5, 0)).toBeCloseTo(15);
  });
  it('clamps outside the range', () => {
    expect(evalKeyframes(track, -1, 0)).toBe(0);
    expect(evalKeyframes(track, 99, 0)).toBe(20);
  });
  it('returns fallback for empty tracks', () => {
    expect(evalKeyframes([], 5, 42)).toBe(42);
    expect(evalKeyframes(undefined, 5, 42)).toBe(42);
  });
  it('hold easing steps at the boundary', () => {
    const held = [k(0, 0, 'hold'), k(1, 100, 'linear')];
    expect(evalKeyframes(held, 0.999, 0)).toBe(0);
    expect(evalKeyframes(held, 1, 0)).toBe(100);
  });
  it('unsorted keyframes are handled', () => {
    const messy = [k(2, 20), k(0, 0), k(1, 10)];
    expect(evalKeyframes(messy, 0.5, 0)).toBeCloseTo(5);
  });
});

describe('evalTrack / findTrack', () => {
  it('finds by property and evaluates', () => {
    const t = { id: uid(), property: 'transform.x', keyframes: [k(0, 100), k(1, 200)] };
    expect(evalTrack(findTrack([t], 'transform.x'), 0.5, 0)).toBeCloseTo(150);
    expect(findTrack([t], 'nope')).toBeUndefined();
  });
});

describe('upsertKeyframe', () => {
  it('inserts sorted and replaces near-equal times', () => {
    const a = k(1, 10), b = k(0.5, 5);
    let list = upsertKeyframe([a], b);
    expect(list.map(x => x.time)).toEqual([0.5, 1]);
    // replace within epsilon
    list = upsertKeyframe(list, k(0.5 + 1e-4, 55));
    expect(list).toHaveLength(2);
    expect(list[0].value).toBe(55);
  });
});

describe('removeKeyframeAt / keyframeAt', () => {
  const list = [k(0, 1), k(0.5, 2), k(1, 3)];
  it('removes within epsilon', () => {
    expect(removeKeyframeAt(list, 0.5)).toHaveLength(2);
    expect(removeKeyframeAt(list, 2)).toHaveLength(3);
  });
  it('finds within epsilon', () => {
    expect(keyframeAt(list, 0.5 + 0.001)?.value).toBe(2);
    expect(keyframeAt(list, 0.75)).toBeUndefined();
  });
});
