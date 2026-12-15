import { describe, it, expect } from 'vitest';
import { applyEasing } from '../src/core/easing';

describe('applyEasing', () => {
  it('endpoints are exact for every easing', () => {
    for (const e of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'] as const) {
      expect(applyEasing(e, 0)).toBeCloseTo(0, 6);
      expect(applyEasing(e, 1)).toBeCloseTo(1, 6);
    }
  });
  it('linear is identity', () => {
    expect(applyEasing('linear', 0.25)).toBeCloseTo(0.25);
    expect(applyEasing('linear', 0.75)).toBeCloseTo(0.75);
  });
  it('hold snaps to the end value only at t=1 (step semantics)', () => {
    expect(applyEasing('hold', 0.5)).toBe(0);
    expect(applyEasing('hold', 0.999)).toBe(0);
    expect(applyEasing('hold', 1)).toBe(1);
  });
  it('easeInOut is symmetric around 0.5', () => {
    expect(applyEasing('easeInOut', 0.5)).toBeCloseTo(0.5, 6);
    expect(applyEasing('easeInOut', 0.25)).toBeCloseTo(1 - applyEasing('easeInOut', 0.75), 6);
  });
});
