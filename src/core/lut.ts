/**
 * Adobe .cube 3D LUT parser + trilinear sampling.
 * .cube spec (subset):
 *   LUT_3D_SIZE 2..256
 *   TITLE "name"
 *   DOMAIN_MIN / DOMAIN_MAX (optional, usually 0..1)
 *   Red Green Blue triplets, data in B-major → G → R order (i.e. red varies fastest).
 * Values are stored as Float32Array size^3 * 3, indexed r + g*size + b*size^2.
 */
export interface ParsedLut {
  name: string;
  size: number;
  data: Float32Array; // RGB triplets, r fastest
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

export function parseCube(text: string, fallbackName = 'LUT'): ParsedLut {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let name = fallbackName;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const upper = line.toUpperCase();
    if (upper.startsWith('LUT_3D_SIZE')) {
      const v = parseInt(line.split(/\s+/)[1], 10);
      if (!Number.isFinite(v) || v < 2 || v > 256) throw new Error(`Unsupported LUT_3D_SIZE: ${line}`);
      size = v;
      continue;
    }
    if (upper.startsWith('LUT_1D_SIZE')) {
      throw new Error('1D LUTs are not supported — convert to a 3D LUT (.cube) first.');
    }
    if (upper.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/i);
      if (m) name = m[1].trim();
      continue;
    }
    if (upper.startsWith('DOMAIN_MIN')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) domainMin = [p[0], p[1], p[2]];
      continue;
    }
    if (upper.startsWith('DOMAIN_MAX')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) domainMax = [p[0], p[1], p[2]];
      continue;
    }
    if (/^(LUT_1D_INPUT_SCALE|LUT_3D_INPUT_SCALE)/i.test(line)) continue;
    const parts = line.split(/\s+/).map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      values.push(parts[0], parts[1], parts[2]);
    }
  }
  if (!size) throw new Error('Not a valid .cube file: missing LUT_3D_SIZE');
  const expected = size * size * size * 3;
  if (values.length !== expected) {
    throw new Error(`Malformed LUT: expected ${expected} values, got ${values.length}`);
  }
  const data = new Float32Array(values);
  // .cube ordering: red varies fastest — already our layout.
  return { name, size, data, domainMin, domainMax };
}

export function sampleLut(lut: ParsedLut, r: number, g: number, b: number): [number, number, number] {
  const { size, data, domainMin, domainMax } = lut;
  const scale = (v: number, lo: number, hi: number) => {
    const range = hi - lo || 1;
    return Math.min(1, Math.max(0, (v - lo) / range));
  };
  const fr = scale(r, domainMin[0], domainMax[0]) * (size - 1);
  const fg = scale(g, domainMin[1], domainMax[1]) * (size - 1);
  const fb = scale(b, domainMin[2], domainMax[2]) * (size - 1);
  const r0 = Math.floor(fr), g0 = Math.floor(fg), b0 = Math.floor(fb);
  const r1 = Math.min(size - 1, r0 + 1), g1 = Math.min(size - 1, g0 + 1), b1 = Math.min(size - 1, b0 + 1);
  const tr = fr - r0, tg = fg - g0, tb = fb - b0;
  const at = (ri: number, gi: number, bi: number): [number, number, number] => {
    const i = (ri + gi * size + bi * size * size) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c000 = at(r0, g0, b0), c100 = at(r1, g0, b0), c010 = at(r0, g1, b0), c110 = at(r1, g1, b0);
  const c001 = at(r0, g0, b1), c101 = at(r1, g0, b1), c011 = at(r0, g1, b1), c111 = at(r1, g1, b1);
  const out: [number, number, number] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = lerp(c000[ch], c100[ch], tr);
    const c01 = lerp(c001[ch], c101[ch], tr);
    const c10 = lerp(c010[ch], c110[ch], tr);
    const c11 = lerp(c011[ch], c111[ch], tr);
    const c0 = lerp(c00, c10, tg);
    const c1 = lerp(c01, c11, tg);
    out[ch] = lerp(c0, c1, tb);
  }
  return out;
}

/** Apply a LUT in-place to an ImageData. `intensity` 0..1 mixes with the original. */
export function applyLutToImageData(img: ImageData, lut: ParsedLut, intensity: number): void {
  const d = img.data;
  const k = Math.min(1, Math.max(0, intensity));
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const [lr, lg, lb] = sampleLut(lut, r, g, b);
    d[i] = Math.round((d[i] / 255 * (1 - k) + lr * k) * 255);
    d[i + 1] = Math.round((d[i + 1] / 255 * (1 - k) + lg * k) * 255);
    d[i + 2] = Math.round((d[i + 2] / 255 * (1 - k) + lb * k) * 255);
  }
}
