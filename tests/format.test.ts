import { describe, it, expect } from 'vitest';
import { formatTimecode, parseTimecode, clamp, uid, formatDuration, formatBytes } from '../src/core/format';

describe('formatTimecode', () => {
  it('formats HH:MM:SS:FF at 30fps', () => {
    expect(formatTimecode(0, 30)).toBe('00:00:00:00');
    expect(formatTimecode(1, 30)).toBe('00:00:01:00');
    expect(formatTimecode(61.5, 30)).toBe('00:01:01:15');
    expect(formatTimecode(3600, 25)).toBe('01:00:00:00');
  });
  it('round-trips through parseTimecode', () => {
    for (const t of [0, 3.2, 12.64, 125.96, 3599.9]) {
      expect(parseTimecode(formatTimecode(t, 30), 30)).toBeCloseTo(t, 1);
    }
  });
  it('parseTimecode accepts raw seconds', () => {
    expect(parseTimecode('12.5', 30)).toBeCloseTo(12.5, 5);
  });
  it('parseTimecode rejects garbage', () => {
    expect(parseTimecode('nope', 30)).toBeNull();
    expect(parseTimecode('1:2:3:99x', 30)).toBeNull();
  });
});

describe('clamp / uid / durations', () => {
  it('clamp bounds values', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });
  it('uid generates unique ids', () => {
    const ids = new Set(Array.from({ length: 500 }, () => uid()));
    expect(ids.size).toBe(500);
  });
  it('formatBytes is human readable', () => {
    expect(formatBytes(0)).toMatch(/0/);
    expect(formatBytes(1024)).toMatch(/KB/i);
    expect(formatBytes(5 * 1024 * 1024)).toMatch(/MB/i);
  });
  it('formatDuration renders m:ss', () => {
    expect(formatDuration(0)).toMatch(/^0/);
    expect(formatDuration(75)).toMatch(/1/);
  });
});
