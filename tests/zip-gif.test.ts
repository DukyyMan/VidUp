import { describe, it, expect } from 'vitest';
import { crc32, makeZip } from '../src/core/zip';
import { encodeGif, quantizeToPalette } from '../src/core/gif';

describe('crc32', () => {
  it('matches known check values', () => {
    // CRC-32 of "123456789" is 0xCBF43926 (standard check value)
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array([]))).toBe(0);
  });
});

describe('makeZip', () => {
  it('produces a well-formed local header and central directory', async () => {
    const zip = makeZip([{ name: 'a.txt', data: new TextEncoder().encode('hello') }]);
    const buf = new Uint8Array(await zip.arrayBuffer());
    // local file header signature "PK\x03\x04"
    expect([buf[0], buf[1], buf[2], buf[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    // end of central directory signature "PK\x05\x06" somewhere near the tail
    const tail = buf.subarray(buf.length - 22);
    expect([tail[0], tail[1], tail[2], tail[3]]).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  it('round-trips content length', async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
    const zip = makeZip([{ name: 'bin', data: payload }]);
    expect(zip.size).toBeGreaterThan(payload.length);
  });
});

describe('encodeGif', () => {
  it('emits GIF89a with trailer for a tiny animation', () => {
    const w = 4, h = 4;
    const pixels = new Uint8ClampedArray(w * h * 4).fill(255);
    const bytes = encodeGif([
      { pixels, width: w, height: h, delayCs: 10 },
      { pixels, width: w, height: h, delayCs: 10 },
    ], w, h);
    expect(bytes[0]).toBe(0x47); // G
    expect(bytes[1]).toBe(0x49); // I
    expect(bytes[2]).toBe(0x46); // F
    expect(bytes[3]).toBe(0x38); // 8
    expect(bytes[4]).toBe(0x39); // 9
    expect(bytes[5]).toBe(0x61); // a
    expect(bytes[bytes.length - 1]).toBe(0x3b); // trailer
  });

  it('quantizeToPalette is deterministic and in-range', () => {
    for (const [r, g, b] of [[0, 0, 0], [255, 255, 255], [128, 200, 40], [10, 20, 30]]) {
      const idx = quantizeToPalette(r, g, b);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThanOrEqual(255);
      expect(quantizeToPalette(r, g, b)).toBe(idx);
    }
  });
});
