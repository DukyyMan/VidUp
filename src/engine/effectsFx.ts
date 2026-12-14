/**
 * Effect implementations on 2D canvas — no WebGL required, works everywhere
 * including export rendering and Safari. Each function mutates `layer` in place.
 * `fx.frameIndex` is deterministic per frame for reproducible export.
 */
import type { EffectInstance } from '../core/types';
import { applyLutToImageData, type ParsedLut } from '../core/lut';

export interface FxContext {
  time: number;      // absolute timeline seconds
  clipTime: number;  // seconds since clip start (after speed)
  frameIndex: number;
  width: number;
  height: number;
  layerId: string;
  lutProvider?: (id: string) => ParsedLut | undefined;
}

export function paramVal<T extends number | string | boolean>(e: EffectInstance, key: string, def: T): T {
  const v = e.params[key];
  return (v === undefined ? def : v) as T;
}
const num = (e: EffectInstance, key: string, def: number) => Number(paramVal(e, key, def));
const str = (e: EffectInstance, key: string, def: string) => String(paramVal(e, key, def));

/* ── utilities ─────────────────────────────────────────────────────── */

const canvasPool: HTMLCanvasElement[] = [];
export function tempCanvas(w: number, h: number): HTMLCanvasElement {
  const c = canvasPool.pop() ?? document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
export function releaseCanvas(c: HTMLCanvasElement) {
  if (canvasPool.length < 6) canvasPool.push(c);
}
function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withImageData(layer: HTMLCanvasElement, fn: (img: ImageData) => void) {
  const ctx = ctx2d(layer);
  const img = ctx.getImageData(0, 0, layer.width, layer.height);
  fn(img);
  ctx.putImageData(img, 0, 0);
}

function copyLayer(src: HTMLCanvasElement): HTMLCanvasElement {
  const t = tempCanvas(src.width, src.height);
  ctx2d(t).drawImage(src, 0, 0);
  return t;
}

function filterPct(layer: HTMLCanvasElement, filter: string) {
  const t = tempCanvas(layer.width, layer.height);
  const tctx = ctx2d(t);
  tctx.filter = filter;
  tctx.drawImage(layer, 0, 0);
  const ctx = ctx2d(layer);
  ctx.save();
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(t, 0, 0);
  ctx.restore();
  releaseCanvas(t);
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function convolve3x3(layer: HTMLCanvasElement, kernel: number[], divisor = 1, offset = 0) {
  const w = layer.width, h = layer.height;
  const src = ctx2d(layer).getImageData(0, 0, w, h);
  const dst = new ImageData(w, h);
  const s = src.data, d = dst.data;
  for (let y = 0; y < h; y++) {
    const yu = Math.max(0, y - 1) * w, yc = y * w, yd = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xu = Math.max(0, x - 1), xc = x, xd = Math.min(w - 1, x + 1);
      for (let ch = 0; ch < 3; ch++) {
        const i00 = (yu + xu) * 4 + ch, i01 = (yu + xc) * 4 + ch, i02 = (yu + xd) * 4 + ch;
        const i10 = (yc + xu) * 4 + ch, i11 = (yc + xc) * 4 + ch, i12 = (yc + xd) * 4 + ch;
        const i20 = (yd + xu) * 4 + ch, i21 = (yd + xc) * 4 + ch, i22 = (yd + xd) * 4 + ch;
        const v = (
          s[i00] * kernel[0] + s[i01] * kernel[1] + s[i02] * kernel[2] +
          s[i10] * kernel[3] + s[i11] * kernel[4] + s[i12] * kernel[5] +
          s[i20] * kernel[6] + s[i21] * kernel[7] + s[i22] * kernel[8]
        ) / divisor + offset;
        d[(yc + xc) * 4 + ch] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      d[(yc + xc) * 4 + 3] = s[(yc + xc) * 4 + 3];
    }
  }
  ctx2d(layer).putImageData(dst, 0, 0);
}

/** bilinear sample from ImageData */
function sampleBilinear(img: ImageData, x: number, y: number): [number, number, number, number] {
  const w = img.width, h = img.height, d = img.data;
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return [0, 0, 0, 0];
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0, ty = y - y0;
  const px = (xx: number, yy: number) => {
    const i = (yy * w + xx) * 4;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]] as const;
  };
  const p00 = px(x0, y0), p10 = px(x1, y0), p01 = px(x0, y1), p11 = px(x1, y1);
  const out = [0, 0, 0, 0] as [number, number, number, number];
  for (let c = 0; c < 4; c++) {
    const a = p00[c] + (p10[c] - p00[c]) * tx;
    const b = p01[c] + (p11[c] - p01[c]) * tx;
    out[c] = a + (b - a) * ty;
  }
  return out;
}

function barrelDistort(layer: HTMLCanvasElement, k: number) {
  // k > 0 barrel (wide angle), k < 0 pincushion
  const w = layer.width, h = layer.height;
  const src = ctx2d(layer).getImageData(0, 0, w, h);
  const dst = new ImageData(w, h);
  const cx = w / 2, cy = h / 2;
  const maxR = Math.sqrt(cx * cx + cy * cy);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx, dy = y - cy;
      const r = Math.sqrt(dx * dx + dy * dy) / maxR;
      const f = 1 + k * r * r;
      const sx = cx + dx * f, sy = cy + dy * f;
      const [rr, gg, bb, aa] = sampleBilinear(src, sx, sy);
      const i = (y * w + x) * 4;
      dst.data[i] = rr; dst.data[i + 1] = gg; dst.data[i + 2] = bb; dst.data[i + 3] = aa;
    }
  }
  ctx2d(layer).putImageData(dst, 0, 0);
}

function shiftChannelsLinear(layer: HTMLCanvasElement, dx: number, dy: number) {
  withImageData(layer, img => {
    const src = new Uint8ClampedArray(img.data);
    const w = img.width, h = img.height;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const xr = Math.min(w - 1, Math.max(0, Math.round(x + dx)));
        const yr = Math.min(h - 1, Math.max(0, Math.round(y + dy)));
        const xb = Math.min(w - 1, Math.max(0, Math.round(x - dx)));
        const yb = Math.min(h - 1, Math.max(0, Math.round(y - dy)));
        img.data[i] = src[(yr * w + xr) * 4];           // red shifted +d
        img.data[i + 2] = src[(yb * w + xb) * 4 + 2];   // blue shifted −d
      }
    }
  });
}

function shiftChannelsRadial(layer: HTMLCanvasElement, amount: number) {
  if (amount <= 0) return;
  withImageData(layer, img => {
    const src = new Uint8ClampedArray(img.data);
    const w = img.width, h = img.height;
    const cx = w / 2, cy = h / 2;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx, dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = dx / dist, uy = dy / dist;
        const i = (y * w + x) * 4;
        const rx = Math.min(w - 1, Math.max(0, Math.round(x + ux * amount)));
        const ry = Math.min(h - 1, Math.max(0, Math.round(y + uy * amount)));
        const bx = Math.min(w - 1, Math.max(0, Math.round(x - ux * amount)));
        const by = Math.min(h - 1, Math.max(0, Math.round(y - uy * amount)));
        img.data[i] = src[(ry * w + rx) * 4];
        img.data[i + 2] = src[(by * w + bx) * 4 + 2];
      }
    }
  });
}

/* ── main dispatcher ─────────────────────────────────────────────── */

const echoCache = new Map<string, HTMLCanvasElement>();

export function applyEffect(layer: HTMLCanvasElement, e: EffectInstance, fx: FxContext): void {
  if (!e.enabled) return;
  const ctx = ctx2d(layer);
  const w = layer.width, h = layer.height;

  switch (e.type) {
    /* ——— Color & Correction ——— */
    case 'brightnessContrast':
      filterPct(layer, `brightness(${1 + num(e, 'brightness', 0) / 100}) contrast(${1 + num(e, 'contrast', 0) / 100})`);
      return;
    case 'exposure':
      filterPct(layer, `brightness(${Math.pow(2, num(e, 'stops', 0))})`);
      return;
    case 'hueSaturation':
      filterPct(layer, `hue-rotate(${num(e, 'hue', 0)}deg) saturate(${1 + num(e, 'saturation', 0) / 100})`);
      return;
    case 'blackWhite':
      filterPct(layer, `grayscale(1) contrast(${1 + num(e, 'contrast', 0) / 200})`);
      return;
    case 'sepia':
      filterPct(layer, `sepia(${num(e, 'amount', 80) / 100})`);
      return;
    case 'tint': {
      const color = str(e, 'color', '#e8b13c');
      const amount = num(e, 'amount', 60) / 100;
      const rgb = hexToRgb(color);
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const L = luma(d[i], d[i + 1], d[i + 2]) / 255;
          const tr = rgb.r * L, tg = rgb.g * L, tb = rgb.b * L;
          d[i] = d[i] * (1 - amount) + tr * amount;
          d[i + 1] = d[i + 1] * (1 - amount) + tg * amount;
          d[i + 2] = d[i + 2] * (1 - amount) + tb * amount;
        }
      });
      return;
    }
    case 'temperatureTint':
    case 'colorCorrection': {
      // Pass 1: filter-based ops (exposure/contrast/saturation/hue)
      const exposure = num(e, 'exposure', 0);
      const contrast = num(e, 'contrast', 0);
      const saturation = num(e, 'saturation', 0);
      const hue = num(e, 'hue', 0);
      const filterParts = [
        `brightness(${Math.pow(2, exposure)})`,
        `contrast(${1 + contrast / 100})`,
        `saturate(${1 + saturation / 100})`,
      ];
      if (hue) filterParts.push(`hue-rotate(${hue}deg)`);
      filterPct(layer, filterParts.join(' '));
      // Pass 2: pixel ops (temperature/tint, tonal zones, lift/gamma/gain, vibrance)
      const temperature = num(e, 'temperature', 0);
      const tint = num(e, 'tint', 0);
      const highlights = num(e, 'highlights', 0);
      const shadows = num(e, 'shadows', 0);
      const whites = num(e, 'whites', 0);
      const blacks = num(e, 'blacks', 0);
      const lift = num(e, 'lift', 0);
      const gamma = num(e, 'gamma', 0);
      const gain = num(e, 'gain', 0);
      const vibrance = num(e, 'vibrance', 0);
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          let r = d[i], g = d[i + 1], b = d[i + 2];
          // white balance
          r += temperature * 0.6; b -= temperature * 0.6; g += tint * 0.5;
          // normalized 0..1
          let nr = r / 255, ng = g / 255, nb = b / 255;
          const L = luma(nr, ng, nb);
          // tonal zones
          const hi = Math.pow(L, 2), lo = Math.pow(1 - L, 2);
          const whitesMask = smoothstep(0.72, 1, L), blacksMask = 1 - smoothstep(0, 0.28, L);
          const adj = (highlights * hi + shadows * lo + whites * whitesMask + blacks * blacksMask) / 255;
          nr += adj; ng += adj; nb += adj;
          // lift / gamma / gain
          const lf = lift * 0.005, gf = 1 / (1 + gamma * 0.01), gnf = 1 + gain * 0.01;
          nr = Math.pow(Math.max(0, nr + lf), gf) * gnf;
          ng = Math.pow(Math.max(0, ng + lf), gf) * gnf;
          nb = Math.pow(Math.max(0, nb + lf), gf) * gnf;
          // vibrance: boost low-saturation pixels most
          if (vibrance !== 0) {
            const maxC = Math.max(nr, ng, nb), minC = Math.min(nr, ng, nb);
            const sat = maxC - minC;
            const boost = (vibrance / 100) * (1 - sat) * 0.6;
            const avg = (nr + ng + nb) / 3;
            nr += (nr - avg) * boost; ng += (ng - avg) * boost; nb += (nb - avg) * boost;
          }
          d[i] = clamp255(nr * 255); d[i + 1] = clamp255(ng * 255); d[i + 2] = clamp255(nb * 255);
        }
      });
      return;
    }
    case 'curves': {
      const master = parseCurve(str(e, 'master', '0,0;1,1'));
      const cr = parseCurve(str(e, 'red', '0,0;1,1'));
      const cg = parseCurve(str(e, 'green', '0,0;1,1'));
      const cb = parseCurve(str(e, 'blue', '0,0;1,1'));
      const lutMaster = curveToLut(master), lutR = curveToLut(cr), lutG = curveToLut(cg), lutB = curveToLut(cb);
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          d[i] = lutR[lutMaster[d[i]]];
          d[i + 1] = lutG[lutMaster[d[i + 1]]];
          d[i + 2] = lutB[lutMaster[d[i + 2]]];
        }
      });
      return;
    }
    case 'lut': {
      const lutId = str(e, 'lutId', '');
      const lut = lutId ? fx.lutProvider?.(lutId) : undefined;
      if (lut) withImageData(layer, img => applyLutToImageData(img, lut, num(e, 'intensity', 100) / 100));
      return;
    }

    /* ——— Blur & Sharpen ——— */
    case 'gaussianBlur': {
      const r = num(e, 'radius', 8);
      if (r > 0) filterPct(layer, `blur(${r}px)`);
      return;
    }
    case 'directionalBlur': {
      const radius = num(e, 'radius', 24);
      const angle = (num(e, 'angle', 0) * Math.PI) / 180;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const steps = Math.max(4, Math.min(24, Math.round(radius / 2)));
      const src = copyLayer(layer);
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < steps; i++) {
        const t = (i / (steps - 1) - 0.5) * 2; // -1..1
        ctx.globalAlpha = 1 / steps * 1.6;
        ctx.drawImage(src, dx * t * radius * 0.5, dy * t * radius * 0.5);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      releaseCanvas(src);
      return;
    }
    case 'radialBlur': {
      const amount = num(e, 'amount', 40) / 100;
      const cx = (num(e, 'centerX', 50) / 100) * w, cy = (num(e, 'centerY', 50) / 100) * h;
      const steps = 14;
      const src = copyLayer(layer);
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < steps; i++) {
        const scale = 1 + (i / (steps - 1)) * amount * 0.35;
        ctx.globalAlpha = i === 0 ? 1 : 1 / (i + 1);
        ctx.drawImage(src, cx - (cx * scale), cy - (cy * scale), w * scale, h * scale);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      releaseCanvas(src);
      return;
    }
    case 'sharpen': {
      const a = (num(e, 'amount', 50) / 100) * 0.9;
      convolve3x3(layer, [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0]);
      return;
    }
    case 'emboss': {
      const a = num(e, 'amount', 70) / 100;
      convolve3x3(layer, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1 / Math.max(0.001, a), 128);
      return;
    }
    case 'edgeDetect': {
      const a = num(e, 'amount', 100) / 100;
      const src = ctx2d(layer).getImageData(0, 0, w, h);
      // grayscale sobel
      const gray = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) gray[i] = luma(src.data[i * 4], src.data[i * 4 + 1], src.data[i * 4 + 2]);
      const out = new ImageData(w, h);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          const gx = -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] + gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1];
          const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
          const m = Math.min(255, Math.sqrt(gx * gx + gy * gy));
          const o = i * 4;
          const orig = a * m + (1 - a) * luma(src.data[o], src.data[o + 1], src.data[o + 2]);
          out.data[o] = out.data[o + 1] = out.data[o + 2] = orig;
          out.data[o + 3] = src.data[o + 3];
        }
      }
      ctx.putImageData(out, 0, 0);
      return;
    }
    case 'glow':
    case 'bloom': {
      const threshold = num(e, 'threshold', 160);
      const radius = num(e, 'radius', e.type === 'bloom' ? 80 : 30);
      const intensity = num(e, 'intensity', 70) / 100;
      const src = copyLayer(layer);
      // threshold the copy: keep only bright pixels
      withImageData(src, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const L = luma(d[i], d[i + 1], d[i + 2]);
          const k = smoothstep(threshold, 255, L);
          d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; d[i + 3] *= k;
        }
      });
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = intensity;
      ctx.filter = `blur(${radius}px)`;
      ctx.drawImage(src, 0, 0);
      ctx.filter = 'none';
      ctx.globalAlpha = intensity * 0.7;
      ctx.drawImage(src, 0, 0);
      ctx.restore();
      releaseCanvas(src);
      return;
    }

    /* ——— Keying ——— */
    case 'chromaKey': {
      const key = hexToRgb(str(e, 'keyColor', '#00b140'));
      const tolerance = (num(e, 'tolerance', 32) / 100) * 255;
      const feather = Math.max(1, (num(e, 'feather', 12) / 100) * 128);
      const spill = num(e, 'spill', 40) / 100;
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const dist = Math.sqrt((r - key.r) ** 2 + (g - key.g) ** 2 + (b - key.b) ** 2);
          let alpha = smoothstep(tolerance, tolerance + feather, dist);
          // spill suppression on key-dominant pixels
          if (key.g >= key.r && key.g >= key.b) {
            const maxRB = Math.max(r, b);
            if (g > maxRB) d[i + 1] = maxRB + (g - maxRB) * (1 - spill);
          } else if (key.b >= key.r) {
            const maxRG = Math.max(r, g);
            if (b > maxRG) d[i + 2] = maxRG + (b - maxRG) * (1 - spill);
          } else {
            const maxGB = Math.max(g, b);
            if (r > maxGB) d[i] = maxGB + (r - maxGB) * (1 - spill);
          }
          d[i + 3] = d[i + 3] * alpha;
        }
      });
      return;
    }
    case 'lumaKey': {
      const mode = str(e, 'mode', 'black');
      const tol = (num(e, 'tolerance', 30) / 100) * 160;
      const feather = Math.max(1, (num(e, 'feather', 10) / 100) * 120);
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const L = luma(d[i], d[i + 1], d[i + 2]);
          const alpha = mode === 'black'
            ? smoothstep(tol, tol + feather, L)
            : 1 - smoothstep(255 - tol - feather, 255 - tol, L);
          d[i + 3] = d[i + 3] * alpha;
        }
      });
      return;
    }

    /* ——— Distort ——— */
    case 'chromaticAberration':
      shiftChannelsRadial(layer, num(e, 'amount', 6));
      return;
    case 'rgbSplit': {
      const a = (num(e, 'angle', 0) * Math.PI) / 180;
      shiftChannelsLinear(layer, Math.cos(a) * num(e, 'amount', 10), Math.sin(a) * num(e, 'amount', 10));
      return;
    }
    case 'lensDistortion':
      barrelDistort(layer, num(e, 'k', 25) / 100);
      return;
    case 'fisheye':
      barrelDistort(layer, (num(e, 'amount', 60) / 100) * 1.6);
      return;
    case 'waveDistortion': {
      const amplitude = num(e, 'amplitude', 16);
      const wavelength = Math.max(10, num(e, 'wavelength', 80));
      const speed = num(e, 'speed', 2);
      const phase = fx.time * speed;
      const src = copyLayer(layer);
      ctx.clearRect(0, 0, w, h);
      for (let y = 0; y < h; y++) {
        const off = Math.sin((y / wavelength) * Math.PI * 2 + phase) * amplitude;
        ctx.drawImage(src, 0, y, w, 1, off, y, w, 1);
      }
      releaseCanvas(src);
      return;
    }
    case 'pixelate': {
      const size = Math.max(1, Math.round(num(e, 'size', 16)));
      const sw = Math.max(1, Math.floor(w / size)), sh = Math.max(1, Math.floor(h / size));
      const small = tempCanvas(sw, sh);
      const sctx = ctx2d(small);
      sctx.imageSmoothingEnabled = true;
      sctx.drawImage(layer, 0, 0, sw, sh);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(small, 0, 0, w, h);
      ctx.restore();
      releaseCanvas(small);
      return;
    }
    case 'mirror': {
      const axis = str(e, 'axis', 'vertical');
      const src = copyLayer(layer);
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      if (axis === 'vertical') {
        ctx.drawImage(src, 0, 0, w / 2, h, 0, 0, w / 2, h);
        ctx.translate(w, 0); ctx.scale(-1, 1);
        ctx.drawImage(src, 0, 0, w / 2, h, 0, 0, w / 2, h);
      } else {
        ctx.drawImage(src, 0, 0, w, h / 2, 0, 0, w, h / 2);
        ctx.translate(0, h); ctx.scale(1, -1);
        ctx.drawImage(src, 0, 0, w, h / 2, 0, 0, w, h / 2);
      }
      ctx.restore();
      releaseCanvas(src);
      return;
    }
    case 'kaleidoscope': {
      const segments = Math.max(2, Math.round(num(e, 'segments', 6)));
      const rotation = (num(e, 'rotation', 0) * Math.PI) / 180;
      const src = copyLayer(layer);
      const cx = w / 2, cy = h / 2;
      const R = Math.sqrt(cx * cx + cy * cy);
      const s = (Math.PI * 2) / segments;
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      ctx.translate(cx, cy);
      ctx.rotate(rotation);
      for (let i = 0; i < segments; i++) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, R, i * s, (i + 1) * s);
        ctx.closePath();
        ctx.clip();
        if (i % 2 === 0) {
          ctx.rotate(i * s);
          ctx.drawImage(src, -cx, -cy);
        } else {
          ctx.rotate((i + 1) * s);
          ctx.scale(1, -1);
          ctx.drawImage(src, -cx, -cy);
        }
        ctx.restore();
      }
      ctx.restore();
      releaseCanvas(src);
      return;
    }
    case 'displacement': {
      const amount = num(e, 'amount', 20);
      const scale = Math.max(0.5, num(e, 'scale', 8));
      withImageData(layer, img => {
        const src = new Uint8ClampedArray(img.data);
        const t = fx.time * 0.8;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const nx = x / scale, ny = y / scale;
            const ox = (Math.sin(ny * 1.7 + t) + Math.sin(nx * 2.3 - t * 1.3) + Math.sin((nx + ny) * 0.9 + t * 0.7)) * (amount / 3);
            const oy = (Math.cos(nx * 1.9 - t * 0.9) + Math.cos(ny * 2.1 + t * 1.1) + Math.cos((nx - ny) * 1.1 + t * 0.5)) * (amount / 3);
            const sx = Math.min(w - 1, Math.max(0, Math.round(x + ox)));
            const sy = Math.min(h - 1, Math.max(0, Math.round(y + oy)));
            const si = (sy * w + sx) * 4, di = (y * w + x) * 4;
            img.data[di] = src[si]; img.data[di + 1] = src[si + 1]; img.data[di + 2] = src[si + 2]; img.data[di + 3] = src[si + 3];
          }
        }
      });
      return;
    }
    case 'swirl': {
      const amount = (num(e, 'amount', 90) * Math.PI) / 180;
      const radius = (num(e, 'radius', 60) / 100) * Math.min(w, h);
      const cx = (num(e, 'centerX', 50) / 100) * w, cy = (num(e, 'centerY', 50) / 100) * h;
      const srcImg = ctx2d(layer).getImageData(0, 0, w, h);
      const src = srcImg; // sampleBilinear reads from an ImageData
      const dst = new ImageData(w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x - cx, dy = y - cy;
          const r = Math.sqrt(dx * dx + dy * dy);
          let sx = x, sy = y;
          if (r < radius && r > 0.001) {
            const factor = Math.pow(1 - r / radius, 2);
            const a = amount * factor;
            const cos = Math.cos(a), sin = Math.sin(a);
            sx = cx + dx * cos - dy * sin;
            sy = cy + dx * sin + dy * cos;
          }
          const [rr, gg, bb, aa] = sampleBilinear(src, sx, sy);
          const i = (y * w + x) * 4;
          dst.data[i] = rr; dst.data[i + 1] = gg; dst.data[i + 2] = bb; dst.data[i + 3] = aa;
        }
      }
      ctx2d(layer).putImageData(dst, 0, 0);
      return;
    }

    /* ——— Stylize ——— */
    case 'vignette': {
      const amount = num(e, 'amount', 55) / 100;
      const size = num(e, 'size', 55) / 100;
      const softness = Math.max(0.01, num(e, 'softness', 60) / 100);
      const inner = (1 - size) * 0.55 * Math.min(w, h);
      const outer = inner + softness * Math.min(w, h) * 0.75 + 1;
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.max(1, inner), w / 2, h / 2, outer);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${amount})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      return;
    }
    case 'posterize': {
      const levels = Math.max(2, Math.round(num(e, 'levels', 6)));
      const step = 255 / (levels - 1);
      withImageData(layer, img => {
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          d[i] = Math.round(Math.round(d[i] / step) * step);
          d[i + 1] = Math.round(Math.round(d[i + 1] / step) * step);
          d[i + 2] = Math.round(Math.round(d[i + 2] / step) * step);
        }
      });
      return;
    }
    case 'glitch': {
      const intensity = num(e, 'intensity', 40) / 100;
      const speed = num(e, 'speed', 4);
      const rand = mulberry32(Math.floor(fx.time * speed * 13.7) + fx.frameIndex * 7);
      const slices = Math.floor(3 + intensity * 9);
      const src = copyLayer(layer);
      for (let i = 0; i < slices; i++) {
        const sy = Math.floor(rand() * h);
        const sh = Math.max(2, Math.floor(rand() * h * 0.08) + 2);
        const off = (rand() - 0.5) * intensity * w * 0.25;
        ctx.drawImage(src, 0, sy, w, sh, off, sy, w, sh);
      }
      if (rand() < 0.45) {
        shiftChannelsLinear(layer, (rand() - 0.5) * intensity * 30, 0);
      }
      releaseCanvas(src);
      return;
    }
    case 'strobe': {
      const rate = num(e, 'rate', 8);
      const duty = num(e, 'duty', 50) / 100;
      const phase = (fx.time * rate) % 1;
      if (phase > duty) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-in';
        ctx.fillStyle = 'rgba(0,0,0,0.02)';
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      return;
    }
    case 'echo': {
      const decay = num(e, 'decay', 65) / 100;
      const mix = num(e, 'mix', 60) / 100;
      const key = `${fx.layerId}:${e.id}`;
      let prev = echoCache.get(key);
      if (!prev) { prev = tempCanvas(w, h); echoCache.set(key, prev); }
      const pctx = ctx2d(prev);
      // newPrev = current + prev*decay
      const acc = tempCanvas(w, h);
      const actx = ctx2d(acc);
      actx.globalAlpha = mix;
      actx.drawImage(prev, 0, 0);
      actx.globalAlpha = 1 - mix * 0.5;
      actx.drawImage(layer, 0, 0);
      // composite trails under current frame
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = decay * mix;
      ctx.drawImage(prev, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(acc, 0, 0);
      ctx.restore();
      pctx.clearRect(0, 0, w, h);
      pctx.drawImage(acc, 0, 0);
      releaseCanvas(acc);
      return;
    }

    /* ——— Film & Texture ——— */
    case 'filmGrain': {
      const amount = num(e, 'amount', 25) / 100;
      const size = Math.max(1, Math.round(num(e, 'size', 1)));
      const rand = mulberry32(fx.frameIndex * 7919 + 13);
      const sw = Math.ceil(w / size), sh = Math.ceil(h / size);
      const noise = tempCanvas(sw, sh);
      const nctx = ctx2d(noise);
      const nimg = nctx.createImageData(sw, sh);
      for (let i = 0; i < nimg.data.length; i += 4) {
        const v = Math.floor(rand() * 255);
        nimg.data[i] = nimg.data[i + 1] = nimg.data[i + 2] = v;
        nimg.data[i + 3] = 255;
      }
      nctx.putImageData(nimg, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = amount * 0.7;
      ctx.imageSmoothingEnabled = size === 1;
      ctx.drawImage(noise, 0, 0, w, h);
      ctx.restore();
      releaseCanvas(noise);
      return;
    }
    case 'noise': {
      const amount = num(e, 'amount', 20) / 100;
      const rand = mulberry32(fx.frameIndex * 104729 + 7);
      const noise = tempCanvas(Math.ceil(w / 2), Math.ceil(h / 2));
      const nctx = ctx2d(noise);
      const nimg = nctx.createImageData(noise.width, noise.height);
      for (let i = 0; i < nimg.data.length; i += 4) {
        nimg.data[i] = Math.floor(rand() * 255);
        nimg.data[i + 1] = Math.floor(rand() * 255);
        nimg.data[i + 2] = Math.floor(rand() * 255);
        nimg.data[i + 3] = 255;
      }
      nctx.putImageData(nimg, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = amount * 0.6;
      ctx.drawImage(noise, 0, 0, w, h);
      ctx.restore();
      releaseCanvas(noise);
      return;
    }
    case 'filmDamage': {
      const scratches = num(e, 'scratches', 40) / 100;
      const dust = num(e, 'dust', 35) / 100;
      const flicker = num(e, 'flicker', 30) / 100;
      const rand = mulberry32(Math.floor(fx.time * 24) * 2654435761 >>> 0);
      // gate weave
      const weave = 1.6 * (scratches + dust + flicker) * 0.33;
      if (weave > 0.2) {
        const src = copyLayer(layer);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(src, (rand() - 0.5) * weave * 2, (rand() - 0.5) * weave * 2);
        releaseCanvas(src);
      }
      // scratches: vertical lines
      const nS = Math.floor(rand() * scratches * 4);
      for (let i = 0; i < nS; i++) {
        const x = rand() * w;
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.5)' : 'rgba(20,20,20,0.55)';
        ctx.fillRect(x, 0, rand() > 0.85 ? 2 : 1, h);
      }
      // dust specks
      const nD = Math.floor(rand() * dust * 24);
      for (let i = 0; i < nD; i++) {
        const x = rand() * w, y = rand() * h, r = rand() * 2.4 + 0.6;
        ctx.fillStyle = rand() > 0.4 ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.7)';
        ctx.beginPath();
        ctx.ellipse(x, y, r, r * (0.6 + rand() * 0.8), rand() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
      // flicker
      if (flicker > 0) {
        const f = (rand() - 0.5) * flicker * 0.3;
        ctx.fillStyle = f > 0 ? `rgba(255,255,255,${f})` : `rgba(0,0,0,${-f})`;
        ctx.fillRect(0, 0, w, h);
      }
      return;
    }
    case 'vhs': {
      const tracking = num(e, 'amount', 40) / 100;
      const noiseAmt = num(e, 'noise', 30) / 100;
      // wobble bands
      const bands = 6;
      const src = copyLayer(layer);
      for (let i = 0; i < bands; i++) {
        const y = Math.floor(Math.abs(Math.sin(fx.time * 3.1 + i * 1.7)) * h);
        const bh = Math.max(2, Math.floor(h * 0.02 * (1 + Math.sin(i * 9 + fx.time * 7))));
        const off = Math.sin(fx.time * 13 + i * 2.3) * tracking * 24;
        ctx.drawImage(src, 0, y, w, bh, off, y, w, bh);
      }
      releaseCanvas(src);
      // scanlines
      ctx.save();
      ctx.globalAlpha = 0.22 + tracking * 0.15;
      ctx.fillStyle = '#000';
      for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
      ctx.restore();
      // chroma bleed
      shiftChannelsLinear(layer, tracking * 2.5, 0);
      // noise
      if (noiseAmt > 0) {
        const rand = mulberry32(fx.frameIndex * 31 + 17);
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = noiseAmt * 0.5;
        for (let i = 0; i < 40; i++) {
          ctx.fillStyle = `rgb(${rand() * 255 | 0},${rand() * 255 | 0},${rand() * 255 | 0})`;
          ctx.fillRect(rand() * w, rand() * h, rand() * 90 + 10, 1.5);
        }
        ctx.restore();
      }
      return;
    }
    case 'crt': {
      const scan = num(e, 'scanlines', 55) / 100;
      const curvature = num(e, 'curvature', 35) / 100;
      if (curvature > 0.02) barrelDistort(layer, curvature * 0.5);
      // aperture grille (vertical RGB stripes)
      ctx.save();
      ctx.globalAlpha = 0.10 + scan * 0.12;
      const stripe = ctx.createLinearGradient(0, 0, 3, 0);
      stripe.addColorStop(0, '#f00');
      stripe.addColorStop(0.33, '#0f0');
      stripe.addColorStop(0.66, '#00f');
      stripe.addColorStop(1, '#f00');
      ctx.fillStyle = stripe;
      // draw stripes sparsely — a 3px period across the whole frame
      const pat = ctx.createPattern((() => { const pc = document.createElement('canvas'); pc.width = 3; pc.height = 1; const pctx = pc.getContext('2d')!; pctx.fillStyle = stripe; pctx.fillRect(0, 0, 3, 1); return pc; })(), 'repeat');
      if (pat) { ctx.fillStyle = pat; ctx.fillRect(0, 0, w, h); }
      ctx.restore();
      // scanlines
      ctx.save();
      ctx.globalAlpha = scan * 0.5;
      ctx.fillStyle = '#000';
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 2);
      ctx.restore();
      // corner falloff
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.72);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      return;
    }

    /* ——— Generate ——— */
    case 'flash': {
      const intensity = num(e, 'intensity', 90) / 100;
      const decay = Math.max(0.1, num(e, 'decay', 2.2));
      const alpha = intensity * Math.exp(-fx.clipTime * decay);
      if (alpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.fillStyle = str(e, 'color', '#ffffff');
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      return;
    }
    case 'lightLeak': {
      const intensity = num(e, 'intensity', 65) / 100;
      const speed = num(e, 'speed', 1.2);
      const hue = num(e, 'hue', 28);
      const t = fx.time * speed;
      const cx = w * (0.5 + 0.45 * Math.sin(t * 0.9 + 1.3));
      const cy = h * (0.4 + 0.35 * Math.cos(t * 0.7 + 0.4));
      const r = Math.max(w, h) * (0.55 + 0.15 * Math.sin(t * 1.7));
      const g = ctx.createRadialGradient(cx, cy, 1, cx, cy, r);
      g.addColorStop(0, `hsla(${hue}, 95%, 72%, ${0.9 * intensity})`);
      g.addColorStop(0.55, `hsla(${hue + 18}, 90%, 55%, ${0.42 * intensity})`);
      g.addColorStop(1, 'hsla(0,0%,0%,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      return;
    }
    case 'lensFlare': {
      const intensity = num(e, 'intensity', 80) / 100;
      const x = (num(e, 'x', 72) / 100) * w, y = (num(e, 'y', 34) / 100) * h;
      const sizeF = num(e, 'size', 110) / 100;
      const cx = w / 2, cy = h / 2;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      // core
      const coreR = 40 * sizeF;
      const core = ctx.createRadialGradient(x, y, 1, x, y, coreR);
      core.addColorStop(0, `rgba(255,255,255,${0.95 * intensity})`);
      core.addColorStop(0.25, `rgba(210,235,255,${0.7 * intensity})`);
      core.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = core;
      ctx.fillRect(x - coreR, y - coreR, coreR * 2, coreR * 2);
      // horizontal streak
      const streakLen = w * 0.55 * sizeF;
      const streak = ctx.createLinearGradient(x - streakLen, y, x + streakLen, y);
      streak.addColorStop(0, 'rgba(255,255,255,0)');
      streak.addColorStop(0.5, `rgba(220,240,255,${0.8 * intensity})`);
      streak.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1, 0.018);
      ctx.translate(-x, -y);
      ctx.fillStyle = streak;
      ctx.fillRect(x - streakLen, y - streakLen, streakLen * 2, streakLen * 2);
      ctx.restore();
      // ghosts along the axis through center
      const vx = cx - x, vy = cy - y;
      const ghosts: Array<[number, number, string]> = [
        [0.45, 0.10, 'rgba(140,200,255,'], [0.75, 0.16, 'rgba(255,220,160,'],
        [1.1, 0.075, 'rgba(190,160,255,'], [1.45, 0.12, 'rgba(150,255,200,'],
      ];
      for (const [t, rel, col] of ghosts) {
        const gx = x + vx * t, gy = y + vy * t;
        const gr = w * 0.028 * sizeF * (rel * 9);
        const gg = ctx.createRadialGradient(gx, gy, 1, gx, gy, gr);
        gg.addColorStop(0, 'rgba(255,255,255,0)');
        gg.addColorStop(0.72, `${col}${0.55 * intensity})`);
        gg.addColorStop(0.82, `rgba(255,255,255,${0.65 * intensity})`);
        gg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(gx, gy, gr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    default:
      return; // unknown effect types are skipped, never crash the render
  }
}

export function clearEchoCache() { echoCache.clear(); }

/* ── helpers shared with the compositor ────────────────────────────── */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export function clamp255(v: number): number { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
export function parseCurve(points: string): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const pair of points.split(';')) {
    const [x, y] = pair.split(',').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  if (!pts.length) return [[0, 0], [1, 1]];
  if (pts[0][0] > 0) pts.unshift([0, pts[0][1]]);
  if (pts[pts.length - 1][0] < 1) pts.push([1, pts[pts.length - 1][1]]);
  return pts;
}
export function curveToLut(points: Array<[number, number]>): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  for (let x = 0; x < 256; x++) {
    const t = x / 255;
    // find segment
    let i = 0;
    while (i < points.length - 2 && points[i + 1][0] < t) i++;
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const f = x1 === x0 ? 0 : (t - x0) / (x1 - x0);
    const y = y0 + (y1 - y0) * Math.min(1, Math.max(0, f));
    lut[x] = Math.round(y * 255);
  }
  return lut;
}
