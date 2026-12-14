/**
 * Minimal GIF89a encoder — animated, 8-bit, global 216-color web-safe palette
 * (plus 40 extra gray levels to fill 256). No dependencies. Good enough for
 * small stylized exports; capped by the caller to modest resolutions.
 */

// 216 web-safe + 40 grays
const PALETTE: [number, number, number][] = (() => {
  const p: [number, number, number][] = [];
  for (const r of [0, 51, 102, 153, 204, 255]) for (const g of [0, 51, 102, 153, 204, 255]) for (const b of [0, 51, 102, 153, 204, 255]) p.push([r, g, b]);
  // 40 extra grays (246 would exceed 256-216=40 exactly)
  for (let i = 1; i <= 40; i++) { const v = Math.round((i / 41) * 255); p.push([v, v, v]); }
  while (p.length < 256) p.push([0, 0, 0]);
  return p;
})();
const PALETTE_FLAT: number[] = PALETTE.flat();

export function quantizeToPalette(r: number, g: number, b: number): number {
  // nearest of the first 216 web-safe entries (grays are the same grid quantized)
  const ri = Math.round(r / 51), gi = Math.round(g / 51), bi = Math.round(b / 51);
  return (ri * 6 + gi) * 6 + bi;
}

class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private nbits = 0;
  write(code: number, size: number) {
    this.cur |= code << this.nbits;
    this.nbits += size;
    while (this.nbits >= 8) {
      this.bytes.push(this.cur & 0xff);
      this.cur >>>= 8;
      this.nbits -= 8;
    }
  }
  finish(): Uint8Array {
    if (this.nbits > 0) { this.bytes.push(this.cur & 0xff); this.cur = 0; this.nbits = 0; }
    return new Uint8Array(this.bytes);
  }
}

function lzwCompress(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const writer = new BitWriter();
  const dict = new Map<number, number>(); // key: (prefix << 16) | byte  → code
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const keyOf = (prefix: number, k: number) => ((prefix + 1) << 8) | k;
  writer.write(clearCode, codeSize);
  if (indices.length === 0) { writer.write(eoiCode, codeSize); return writer.finish(); }
  let w = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = keyOf(w, k);
    const found = dict.get(key);
    if (found !== undefined) { w = found; continue; }
    writer.write(w, codeSize);
    if (nextCode < 4096) {
      dict.set(key, nextCode);
      nextCode++;
      if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      writer.write(clearCode, codeSize);
      dict.clear();
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
    }
    w = k;
  }
  writer.write(w, codeSize);
  writer.write(eoiCode, codeSize);
  return writer.finish();
}

export interface GifFrame {
  /** RGBA pixels, width*height*4 */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** delay in centiseconds */
  delayCs: number;
}

export function encodeGif(frames: GifFrame[], width: number, height: number, loopForever = true): Uint8Array {
  if (!frames.length) throw new Error('GIF needs at least one frame');
  const out: number[] = [];
  const push = (...bytes: number[]) => out.push(...bytes);
  const pushStr = (s: string) => { for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); };
  const pushU16 = (v: number) => { out.push(v & 0xff, (v >> 8) & 0xff); };

  pushStr('GIF89a');
  pushU16(width);
  pushU16(height);
  push(0xf7);      // GCT present, 256 colors (8 bits)
  push(0);         // background color index
  push(0);         // pixel aspect ratio
  for (const v of PALETTE_FLAT) out.push(v);

  if (loopForever) {
    push(0x21, 0xff, 0x0b);
    pushStr('NETSCAPE2.0');
    push(0x03, 0x01);
    pushU16(0);    // loop count 0 = infinite
    push(0x00);
  }

  for (const frame of frames) {
    // Graphic Control Extension
    push(0x21, 0xf9, 0x04, 0x04); // packed: disposal method 1, no transparency
    pushU16(Math.max(1, Math.round(frame.delayCs)));
    push(0x00, 0x00);

    // Image Descriptor
    push(0x2c);
    pushU16(0); pushU16(0);
    pushU16(frame.width); pushU16(frame.height);
    push(0x00);    // no local color table

    // quantize
    const indices = new Uint8Array(frame.width * frame.height);
    for (let i = 0; i < indices.length; i++) {
      const o = i * 4;
      indices[i] = quantizeToPalette(frame.pixels[o], frame.pixels[o + 1], frame.pixels[o + 2]);
    }

    const minCodeSize = 8;
    push(minCodeSize);
    const lzw = lzwCompress(indices, minCodeSize);
    for (let i = 0; i < lzw.length; i += 255) {
      const chunk = lzw.subarray(i, Math.min(i + 255, lzw.length));
      push(chunk.length);
      for (const b of chunk) out.push(b);
    }
    push(0x00);
  }

  push(0x3b); // trailer
  return new Uint8Array(out);
}
