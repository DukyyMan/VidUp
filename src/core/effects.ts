/**
 * Effect definitions: names, categories, parameter schemas and defaults.
 * The actual pixel/canvas implementations live in engine/effectsFx.ts.
 * Pure metadata here so UI + tests can run without a canvas.
 */
export type EffectParamType = 'number' | 'select' | 'boolean' | 'color' | 'lut' | 'string';

export interface EffectParamDef {
  key: string;
  label: string;
  type: EffectParamType;
  min?: number;
  max?: number;
  step?: number;
  default: number | string | boolean;
  unit?: string;
  options?: { value: string; label: string }[];
}

export interface EffectDef {
  type: string;
  name: string;
  category: string;
  description: string;
  params: EffectParamDef[];
  /** true if the effect is time-dependent even for static clips (grain, strobe, leaks...) */
  timeBased?: boolean;
}

const num = (key: string, label: string, min: number, max: number, def: number, step = 1, unit = ''): EffectParamDef =>
  ({ key, label, type: 'number', min, max, step, default: def, unit });

export const EFFECT_CATEGORIES = [
  'Color & Correction',
  'Blur & Sharpen',
  'Keying',
  'Distort',
  'Stylize',
  'Film & Texture',
  'Generate',
] as const;

const DEFS: EffectDef[] = [
  // ── Color & Correction ──────────────────────────────────────────────
  {
    type: 'brightnessContrast', name: 'Brightness & Contrast', category: 'Color & Correction',
    description: 'Simple exposure and contrast adjustment.',
    params: [num('brightness', 'Brightness', -100, 100, 0), num('contrast', 'Contrast', -100, 100, 0)],
  },
  {
    type: 'exposure', name: 'Exposure', category: 'Color & Correction',
    description: 'Photographic exposure in stops.',
    params: [num('stops', 'Stops', -4, 4, 0, 0.01)],
  },
  {
    type: 'colorCorrection', name: 'Primary Correction', category: 'Color & Correction',
    description: 'Resolve-style primary wheels: exposure, contrast, lift/gamma/gain, temperature, tint, highlights, shadows, vibrance, hue and saturation.',
    params: [
      num('exposure', 'Exposure', -4, 4, 0, 0.01),
      num('contrast', 'Contrast', -100, 100, 0),
      num('saturation', 'Saturation', -100, 100, 0),
      num('vibrance', 'Vibrance', -100, 100, 0),
      num('temperature', 'Temperature', -100, 100, 0),
      num('tint', 'Tint', -100, 100, 0),
      num('highlights', 'Highlights', -100, 100, 0),
      num('shadows', 'Shadows', -100, 100, 0),
      num('whites', 'Whites', -100, 100, 0),
      num('blacks', 'Blacks', -100, 100, 0),
      num('lift', 'Lift', -50, 50, 0),
      num('gamma', 'Gamma', -50, 50, 0),
      num('gain', 'Gain', -50, 50, 0),
      num('hue', 'Hue Rotate', -180, 180, 0, 1, '°'),
    ],
  },
  {
    type: 'curves', name: 'RGB Curves', category: 'Color & Correction',
    description: 'Master and per-channel tone curves. Points are normalized "x,y;x,y" lists.',
    params: [
      { key: 'master', label: 'Master', type: 'string', default: '0,0;1,1' },
      { key: 'red', label: 'Red', type: 'string', default: '0,0;1,1' },
      { key: 'green', label: 'Green', type: 'string', default: '0,0;1,1' },
      { key: 'blue', label: 'Blue', type: 'string', default: '0,0;1,1' },
    ],
  },
  {
    type: 'lut', name: 'LUT (.cube)', category: 'Color & Correction',
    description: 'Apply a 3D LUT imported from a .cube file. Intensity blends with the original.',
    params: [
      { key: 'lutId', label: 'LUT', type: 'lut', default: '' },
      num('intensity', 'Intensity', 0, 100, 100, 1, '%'),
    ],
  },
  {
    type: 'tint', name: 'Tint (Duotone)', category: 'Color & Correction',
    description: 'Map luminance onto a single hue — useful for stylized looks.',
    params: [
      { key: 'color', label: 'Tint Color', type: 'color', default: '#e8b13c' },
      num('amount', 'Amount', 0, 100, 60, 1, '%'),
    ],
  },
  {
    type: 'blackWhite', name: 'Black & White', category: 'Color & Correction',
    description: 'Monochrome conversion with tonal contrast.',
    params: [num('contrast', 'Contrast', -100, 100, 0)],
  },
  {
    type: 'sepia', name: 'Sepia', category: 'Color & Correction',
    description: 'Warm vintage sepia tone.',
    params: [num('amount', 'Amount', 0, 100, 80, 1, '%')],
  },
  {
    type: 'hueSaturation', name: 'Hue & Saturation', category: 'Color & Correction',
    description: 'Global hue rotation and saturation trim.',
    params: [num('hue', 'Hue', -180, 180, 0, 1, '°'), num('saturation', 'Saturation', -100, 100, 0)],
  },

  // ── Blur & Sharpen ──────────────────────────────────────────────────
  {
    type: 'gaussianBlur', name: 'Gaussian Blur', category: 'Blur & Sharpen',
    description: 'Smooth gaussian blur.',
    params: [num('radius', 'Radius', 0, 200, 8, 0.1, 'px')],
  },
  {
    type: 'directionalBlur', name: 'Directional Blur', category: 'Blur & Sharpen',
    description: 'Motion-style blur along an angle.',
    params: [num('radius', 'Radius', 0, 200, 24, 0.1, 'px'), num('angle', 'Angle', 0, 360, 0, 1, '°')],
  },
  {
    type: 'radialBlur', name: 'Radial (Zoom) Blur', category: 'Blur & Sharpen',
    description: 'Dolly-zoom style blur radiating from a center point.',
    params: [
      num('amount', 'Amount', 0, 100, 40),
      num('centerX', 'Center X', 0, 100, 50, 1, '%'),
      num('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
  },
  {
    type: 'sharpen', name: 'Sharpen', category: 'Blur & Sharpen',
    description: 'Unsharp-mask style sharpening (3×3 convolution).',
    params: [num('amount', 'Amount', 0, 100, 50)],
  },
  {
    type: 'glow', name: 'Glow', category: 'Blur & Sharpen',
    description: 'Bloom-like glow driven by a luminance threshold.',
    params: [num('threshold', 'Threshold', 0, 255, 160), num('radius', 'Radius', 0, 200, 30, 0.1, 'px'), num('intensity', 'Intensity', 0, 200, 80, 1, '%')],
  },
  {
    type: 'bloom', name: 'Bloom', category: 'Blur & Sharpen',
    description: 'Large-radius soft bloom for highlights.',
    params: [num('threshold', 'Threshold', 0, 255, 190), num('radius', 'Radius', 0, 300, 80, 0.1, 'px'), num('intensity', 'Intensity', 0, 200, 60, 1, '%')],
  },

  // ── Keying ──────────────────────────────────────────────────────────
  {
    type: 'chromaKey', name: 'Chroma Key (Green Screen)', category: 'Keying',
    description: 'Remove a key color. Works with green, blue or any sampled color.',
    params: [
      { key: 'keyColor', label: 'Key Color', type: 'color', default: '#00b140' },
      num('tolerance', 'Tolerance', 0, 100, 32),
      num('feather', 'Edge Feather', 0, 100, 12),
      num('spill', 'Spill Suppression', 0, 100, 40),
    ],
  },
  {
    type: 'lumaKey', name: 'Luma Key', category: 'Keying',
    description: 'Key out dark or bright regions by luminance.',
    params: [
      { key: 'mode', label: 'Key', type: 'select', default: 'black', options: [{ value: 'black', label: 'Remove Black' }, { value: 'white', label: 'Remove White' }] },
      num('tolerance', 'Tolerance', 0, 100, 30),
      num('feather', 'Edge Feather', 0, 100, 10),
    ],
  },

  // ── Distort ─────────────────────────────────────────────────────────
  {
    type: 'chromaticAberration', name: 'Chromatic Aberration', category: 'Distort',
    description: 'Radial red/blue channel fringing.',
    params: [num('amount', 'Amount', 0, 40, 6, 0.1, 'px')],
  },
  {
    type: 'rgbSplit', name: 'RGB Split', category: 'Distort',
    description: 'Shift the red and blue channels in opposite directions.',
    params: [num('amount', 'Amount', 0, 60, 10, 0.1, 'px'), num('angle', 'Angle', 0, 360, 0, 1, '°')],
  },
  {
    type: 'lensDistortion', name: 'Lens Distortion', category: 'Distort',
    description: 'Barrel (positive) or pincushion (negative) distortion.',
    params: [num('k', 'Amount', -100, 100, 25)],
  },
  {
    type: 'fisheye', name: 'Fisheye', category: 'Distort',
    description: 'Strong wide-angle fisheye warp.',
    params: [num('amount', 'Amount', 0, 100, 60)],
  },
  {
    type: 'waveDistortion', name: 'Wave Distortion', category: 'Distort',
    description: 'Sinusoidal wobble — useful for heat haze or liquid looks.',
    params: [num('amplitude', 'Amplitude', 0, 120, 16, 0.1, 'px'), num('wavelength', 'Wavelength', 10, 400, 80, 1, 'px'), num('speed', 'Speed', 0, 10, 2, 0.1)],
    timeBased: true,
  },
  {
    type: 'pixelate', name: 'Pixelate / Mosaic', category: 'Distort',
    description: 'Blocky mosaic effect.',
    params: [num('size', 'Block Size', 1, 128, 16, 1, 'px')],
  },
  {
    type: 'mirror', name: 'Mirror', category: 'Distort',
    description: 'Mirror the image across an axis.',
    params: [{ key: 'axis', label: 'Axis', type: 'select', default: 'vertical', options: [{ value: 'vertical', label: 'Vertical (left↔right)' }, { value: 'horizontal', label: 'Horizontal (top↔bottom)' }] }],
  },
  {
    type: 'kaleidoscope', name: 'Kaleidoscope', category: 'Distort',
    description: 'Radial wedge mirroring.',
    params: [num('segments', 'Segments', 2, 12, 6, 1), num('rotation', 'Rotation', 0, 360, 0, 1, '°')],
  },
  {
    type: 'displacement', name: 'Displacement', category: 'Distort',
    description: 'Procedural noise displacement.',
    params: [num('amount', 'Amount', 0, 120, 20, 0.1, 'px'), num('scale', 'Scale', 1, 60, 8, 0.1)],
    timeBased: true,
  },
  {
    type: 'swirl', name: 'Swirl', category: 'Distort',
    description: 'Spiral twist around a center point.',
    params: [
      num('amount', 'Amount', -360, 360, 90, 1, '°'),
      num('radius', 'Radius', 5, 100, 60, 1, '%'),
      num('centerX', 'Center X', 0, 100, 50, 1, '%'),
      num('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
  },

  // ── Stylize ─────────────────────────────────────────────────────────
  {
    type: 'vignette', name: 'Vignette', category: 'Stylize',
    description: 'Darken the frame edges.',
    params: [num('amount', 'Amount', 0, 100, 55), num('size', 'Size', 0, 100, 55, 1, '%'), num('softness', 'Softness', 0, 100, 60, 1, '%')],
  },
  {
    type: 'posterize', name: 'Posterize', category: 'Stylize',
    description: 'Reduce color levels for a graphic look.',
    params: [num('levels', 'Levels', 2, 32, 6, 1)],
  },
  {
    type: 'edgeDetect', name: 'Edge Detection', category: 'Stylize',
    description: 'Sobel edge outlines.',
    params: [num('amount', 'Amount', 0, 100, 100)],
  },
  {
    type: 'emboss', name: 'Emboss', category: 'Stylize',
    description: 'Relief / emboss convolution.',
    params: [num('amount', 'Amount', 0, 100, 70)],
  },
  {
    type: 'glitch', name: 'Glitch', category: 'Stylize',
    description: 'Random horizontal slice displacement and channel tearing.',
    params: [num('intensity', 'Intensity', 0, 100, 40), num('speed', 'Speed', 0, 10, 4, 0.1)],
    timeBased: true,
  },
  {
    type: 'strobe', name: 'Strobe / Flash Cut', category: 'Stylize',
    description: 'Blink the layer at a fixed rate.',
    params: [num('rate', 'Rate', 0.5, 30, 8, 0.5, 'Hz'), num('duty', 'Duty Cycle', 5, 95, 50, 1, '%')],
    timeBased: true,
  },
  {
    type: 'echo', name: 'Echo / Trails', category: 'Stylize',
    description: 'Feedback trails — previous frames linger. Best on motion.',
    params: [num('decay', 'Decay', 0, 92, 65, 1, '%'), num('mix', 'Mix', 0, 100, 60, 1, '%')],
    timeBased: true,
  },

  // ── Film & Texture ──────────────────────────────────────────────────
  {
    type: 'filmGrain', name: 'Film Grain', category: 'Film & Texture',
    description: 'Animated monochrome grain.',
    params: [num('amount', 'Amount', 0, 100, 25), num('size', 'Grain Size', 1, 4, 1, 1)],
    timeBased: true,
  },
  {
    type: 'noise', name: 'Noise', category: 'Film & Texture',
    description: 'Animated color noise.',
    params: [num('amount', 'Amount', 0, 100, 20)],
    timeBased: true,
  },
  {
    type: 'filmDamage', name: 'Film Damage', category: 'Film & Texture',
    description: 'Scratches, dust specks, gate weave and flicker.',
    params: [num('scratches', 'Scratches', 0, 100, 40), num('dust', 'Dust', 0, 100, 35), num('flicker', 'Flicker', 0, 100, 30)],
    timeBased: true,
  },
  {
    type: 'vhs', name: 'VHS', category: 'Film & Texture',
    description: 'Scanlines, tracking wobble and tape noise.',
    params: [num('amount', 'Tracking', 0, 100, 40), num('noise', 'Noise', 0, 100, 30)],
    timeBased: true,
  },
  {
    type: 'crt', name: 'CRT Monitor', category: 'Film & Texture',
    description: 'Curved screen, aperture-grille scanlines and corner falloff.',
    params: [num('scanlines', 'Scanlines', 0, 100, 55), num('curvature', 'Curvature', 0, 100, 35)],
  },

  // ── Generate ────────────────────────────────────────────────────────
  {
    type: 'flash', name: 'Flash', category: 'Generate',
    description: 'White flash at clip start with exponential decay.',
    params: [{ key: 'color', label: 'Color', type: 'color', default: '#ffffff' }, num('intensity', 'Intensity', 0, 100, 90), num('decay', 'Decay', 0.2, 8, 2.2, 0.1)],
    timeBased: true,
  },
  {
    type: 'lightLeak', name: 'Light Leak', category: 'Generate',
    description: 'Warm drifting light-leak wash added over the layer.',
    params: [num('intensity', 'Intensity', 0, 100, 65), num('speed', 'Drift', 0, 6, 1.2, 0.1), num('hue', 'Hue', 0, 360, 28, 1, '°')],
    timeBased: true,
  },
  {
    type: 'lensFlare', name: 'Lens Flare', category: 'Generate',
    description: 'Procedural anamorphic flare: streak, ghosts and bloom core.',
    params: [num('intensity', 'Intensity', 0, 150, 80), num('x', 'X', 0, 100, 72, 1, '%'), num('y', 'Y', 0, 100, 34, 1, '%'), num('size', 'Size', 10, 300, 110, 1, '%')],
  },
];

export const EFFECT_DEFS: EffectDef[] = DEFS;
export const EFFECT_DEF_MAP: Record<string, EffectDef> = Object.fromEntries(DEFS.map(d => [d.type, d]));

export function effectDefaults(type: string): Record<string, number | string | boolean> {
  const def = EFFECT_DEF_MAP[type];
  const out: Record<string, number | string | boolean> = {};
  if (def) for (const p of def.params) out[p.key] = p.default;
  return out;
}

export function searchEffects(query: string): EffectDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return EFFECT_DEFS;
  return EFFECT_DEFS.filter(d =>
    d.name.toLowerCase().includes(q) ||
    d.category.toLowerCase().includes(q) ||
    d.description.toLowerCase().includes(q) ||
    d.type.toLowerCase().includes(q));
}
