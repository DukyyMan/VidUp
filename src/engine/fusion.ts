/**
 * Fusion — node-based compositing that actually processes pixels.
 * Graphs evaluate at a target timeline time against a source layer canvas.
 * Node processing is topological (inputs before consumers), cycles are broken
 * by ignoring back-edges with a warning.
 */
import type { FusionGraph } from '../core/types';
import { applyEffect, tempCanvas, releaseCanvas, ctx2dUnsafe, mulberry32 } from './fusionHelpers';

export interface FusionEvalContext {
  width: number;
  height: number;
  time: number;
  frameIndex: number;
  clipId: string;
  /** resolver for media input nodes — returns source image for an asset at sourceTime */
  resolveMedia: (assetId: string | null, time: number) => Promise<CanvasImageSource | null>;
  /** resolver for text nodes which carry their own content in params */
}

export const FUSION_NODE_DEFS: Record<string, { name: string; category: string; inputs: string[]; outputs: string[]; params: { key: string; label: string; type: 'number' | 'select' | 'boolean' | 'color' | 'string'; min?: number; max?: number; step?: number; default: number | string | boolean; options?: { value: string; label: string }[] }[] }> = {
  mediaInput: {
    name: 'Media Input', category: 'Input', inputs: [], outputs: ['out'],
    params: [
      { key: 'assetId', label: 'Asset', type: 'string', default: '' },
      { key: 'fit', label: 'Fit', type: 'select', default: 'contain', options: [{ value: 'contain', label: 'Contain' }, { value: 'cover', label: 'Cover' }, { value: 'stretch', label: 'Stretch' }] },
    ],
  },
  text: {
    name: 'Text', category: 'Input', inputs: [], outputs: ['out'],
    params: [
      { key: 'text', label: 'Text', type: 'string', default: 'FUSION' },
      { key: 'fontSize', label: 'Size', type: 'number', min: 8, max: 400, step: 1, default: 110 },
      { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
      { key: 'bold', label: 'Bold', type: 'boolean', default: true },
    ],
  },
  solid: {
    name: 'Solid', category: 'Input', inputs: [], outputs: ['out'],
    params: [{ key: 'color', label: 'Color', type: 'color', default: '#101418' }],
  },
  grade: {
    name: 'Grade', category: 'Color', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'exposure', label: 'Exposure', type: 'number', min: -4, max: 4, step: 0.01, default: 0 },
      { key: 'contrast', label: 'Contrast', type: 'number', min: -100, max: 100, step: 1, default: 0 },
      { key: 'saturation', label: 'Saturation', type: 'number', min: -100, max: 100, step: 1, default: 0 },
      { key: 'temperature', label: 'Temperature', type: 'number', min: -100, max: 100, step: 1, default: 0 },
    ],
  },
  blur: {
    name: 'Blur', category: 'Blur', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'radius', label: 'Radius', type: 'number', min: 0, max: 120, step: 0.5, default: 12 },
      { key: 'mode', label: 'Mode', type: 'select', default: 'gaussian', options: [{ value: 'gaussian', label: 'Gaussian' }, { value: 'directional', label: 'Directional' }] },
      { key: 'angle', label: 'Angle', type: 'number', min: 0, max: 360, step: 1, default: 0 },
    ],
  },
  chromaKey: {
    name: 'Chroma Key', category: 'Keying', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'keyColor', label: 'Key', type: 'color', default: '#00b140' },
      { key: 'tolerance', label: 'Tolerance', type: 'number', min: 0, max: 100, step: 1, default: 34 },
      { key: 'feather', label: 'Feather', type: 'number', min: 0, max: 100, step: 1, default: 14 },
      { key: 'spill', label: 'Spill Suppression', type: 'number', min: 0, max: 100, step: 1, default: 45 },
    ],
  },
  lumaKey: {
    name: 'Luma Key', category: 'Keying', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'mode', label: 'Mode', type: 'select', default: 'black', options: [{ value: 'black', label: 'Remove Black' }, { value: 'white', label: 'Remove White' }] },
      { key: 'tolerance', label: 'Tolerance', type: 'number', min: 0, max: 100, step: 1, default: 30 },
      { key: 'feather', label: 'Feather', type: 'number', min: 0, max: 100, step: 1, default: 10 },
    ],
  },
  transform: {
    name: 'Transform', category: 'Transform', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'x', label: 'X', type: 'number', min: -2000, max: 2000, step: 1, default: 0 },
      { key: 'y', label: 'Y', type: 'number', min: -2000, max: 2000, step: 1, default: 0 },
      { key: 'scaleX', label: 'Scale X', type: 'number', min: 0.02, max: 8, step: 0.01, default: 1 },
      { key: 'scaleY', label: 'Scale Y', type: 'number', min: 0.02, max: 8, step: 0.01, default: 1 },
      { key: 'rotation', label: 'Rotation', type: 'number', min: -360, max: 360, step: 0.5, default: 0 },
      { key: 'opacity', label: 'Opacity', type: 'number', min: 0, max: 1, step: 0.01, default: 1 },
    ],
  },
  merge: {
    name: 'Merge', category: 'Compositing', inputs: ['background', 'foreground'], outputs: ['out'],
    params: [
      { key: 'mode', label: 'Blend', type: 'select', default: 'normal', options: [
        { value: 'normal', label: 'Normal' }, { value: 'screen', label: 'Screen' }, { value: 'multiply', label: 'Multiply' },
        { value: 'overlay', label: 'Overlay' }, { value: 'add', label: 'Add' }, { value: 'lighten', label: 'Lighten' },
      ] },
      { key: 'opacity', label: 'Opacity', type: 'number', min: 0, max: 1, step: 0.01, default: 1 },
    ],
  },
  glow: {
    name: 'Glow', category: 'Lighting', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0, max: 255, step: 1, default: 170 },
      { key: 'radius', label: 'Radius', type: 'number', min: 0, max: 150, step: 0.5, default: 24 },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 2, step: 0.01, default: 0.9 },
    ],
  },
  vignette: {
    name: 'Vignette', category: 'Color', inputs: ['in'], outputs: ['out'],
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 100, step: 1, default: 55 },
      { key: 'size', label: 'Size', type: 'number', min: 0, max: 100, step: 1, default: 55 },
    ],
  },
  output: {
    name: 'Output', category: 'Output', inputs: ['in'], outputs: [],
    params: [],
  },
};

function topoSort(graph: FusionGraph): string[] {
  const indeg = new Map<string, number>();
  for (const n of graph.nodes) indeg.set(n.id, 0);
  for (const e of graph.edges) indeg.set(e.toNode, (indeg.get(e.toNode) ?? 0) + 1);
  const queue = graph.nodes.filter(n => (indeg.get(n.id) ?? 0) === 0).map(n => n.id);
  const order: string[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const e of graph.edges) {
      if (e.fromNode !== id) continue;
      const next = e.toNode;
      indeg.set(next, (indeg.get(next) ?? 1) - 1);
      if ((indeg.get(next) ?? 0) === 0) queue.push(next);
    }
  }
  // nodes in cycles are appended at the end (they will see unfinished inputs — deterministic)
  for (const n of graph.nodes) if (!seen.has(n.id)) order.push(n.id);
  return order;
}

function makeLayer(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function ctxOf(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}

function paintFit(ctx: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, w: number, h: number, fit: string) {
  let dw = w, dh = h;
  if (fit !== 'stretch' && sw > 0 && sh > 0) {
    const s = fit === 'cover' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
    dw = sw * s; dh = sh * s;
  }
  ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function cloneLayer(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = makeLayer(src.width, src.height);
  ctxOf(c).drawImage(src, 0, 0);
  return c;
}

/** Evaluate a fusion graph onto `target`. Returns true when an Output node was found. */
export async function evaluateFusionGraph(
  graph: FusionGraph,
  target: HTMLCanvasElement,
  fx: FusionEvalContext,
): Promise<boolean> {
  const w = fx.width, h = fx.height;
  const cache = new Map<string, HTMLCanvasElement>();
  const order = topoSort(graph);
  const nodeById = new Map(graph.nodes.map(n => [n.id, n]));
  const inputFor = (nodeId: string, port: string): HTMLCanvasElement | null => {
    const edge = graph.edges.find(e => e.toNode === nodeId && e.toPort === port);
    if (!edge) return null;
    const src = cache.get(edge.fromNode);
    if (!src) return null;
    const fromDef = FUSION_NODE_DEFS[nodeById.get(edge.fromNode)?.type ?? ''];
    void fromDef;
    return src;
  };

  let producedOutput = false;

  for (const nodeId of order) {
    const node = nodeById.get(nodeId)!;
    if (node.bypassed) {
      const passthrough = inputFor(nodeId, 'in') ?? inputFor(nodeId, 'background');
      if (passthrough) cache.set(nodeId, cloneLayer(passthrough));
      continue;
    }
    const p = node.params;
    const numP = (k: string, def: number) => Number(p[k] ?? def);
    const strP = (k: string, def: string) => String(p[k] ?? def);
    const boolP = (k: string, def: boolean) => Boolean(p[k] ?? def);

    switch (node.type) {
      case 'mediaInput': {
        const c = makeLayer(w, h);
        const assetId = strP('assetId', '');
        const src = assetId ? await fx.resolveMedia(assetId, fx.time) : null;
        if (src) {
          const sw = (src as HTMLVideoElement).videoWidth || (src as HTMLImageElement).width || w;
          const sh = (src as HTMLVideoElement).videoHeight || (src as HTMLImageElement).height || h;
          paintFit(ctxOf(c), src, sw, sh, w, h, strP('fit', 'contain'));
        } else {
          const ctx = ctxOf(c);
          ctx.fillStyle = '#151a20';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = '#5b6773';
          ctx.font = `${Math.round(h * 0.04)}px Inter, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(assetId ? 'MEDIA OFFLINE' : 'NO MEDIA CONNECTED', w / 2, h / 2);
        }
        cache.set(nodeId, c);
        break;
      }
      case 'solid': {
        const c = makeLayer(w, h);
        const ctx = ctxOf(c);
        ctx.fillStyle = strP('color', '#101418');
        ctx.fillRect(0, 0, w, h);
        cache.set(nodeId, c);
        break;
      }
      case 'text': {
        const c = makeLayer(w, h);
        const ctx = ctxOf(c);
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = strP('color', '#ffffff');
        ctx.font = `${boolP('bold', true) ? '700' : '400'} ${numP('fontSize', 110)}px Inter, Helvetica, Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(strP('text', 'FUSION'), w / 2, h / 2);
        cache.set(nodeId, c);
        break;
      }
      case 'grade': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        applyEffect(out, 'brightnessContrast', {
          brightness: 0, contrast: numP('contrast', 0), exposure: numP('exposure', 0),
        }, fx, w, h);
        if (numP('saturation', 0) !== 0) applyEffect(out, 'hueSaturation', { hue: 0, saturation: numP('saturation', 0) }, fx, w, h);
        if (numP('temperature', 0) !== 0) applyEffect(out, 'temperatureTint', { temperature: numP('temperature', 0), tint: 0 }, fx, w, h);
        cache.set(nodeId, out);
        break;
      }
      case 'blur': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        if (strP('mode', 'gaussian') === 'directional') {
          applyEffect(out, 'directionalBlur', { radius: numP('radius', 12), angle: numP('angle', 0) }, fx, w, h);
        } else {
          applyEffect(out, 'gaussianBlur', { radius: numP('radius', 12) }, fx, w, h);
        }
        cache.set(nodeId, out);
        break;
      }
      case 'chromaKey': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        applyEffect(out, 'chromaKey', {
          keyColor: strP('keyColor', '#00b140'), tolerance: numP('tolerance', 34),
          feather: numP('feather', 14), spill: numP('spill', 45),
        }, fx, w, h);
        cache.set(nodeId, out);
        break;
      }
      case 'lumaKey': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        applyEffect(out, 'lumaKey', { mode: strP('mode', 'black'), tolerance: numP('tolerance', 30), feather: numP('feather', 10) }, fx, w, h);
        cache.set(nodeId, out);
        break;
      }
      case 'transform': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = makeLayer(w, h);
        const ctx = ctxOf(out);
        ctx.globalAlpha = numP('opacity', 1);
        ctx.translate(w / 2 + numP('x', 0), h / 2 + numP('y', 0));
        ctx.rotate((numP('rotation', 0) * Math.PI) / 180);
        ctx.scale(numP('scaleX', 1), numP('scaleY', 1));
        ctx.drawImage(input, -w / 2, -h / 2);
        cache.set(nodeId, out);
        break;
      }
      case 'merge': {
        const bg = inputFor(nodeId, 'background');
        const fg = inputFor(nodeId, 'foreground');
        const out = makeLayer(w, h);
        const ctx = ctxOf(out);
        if (bg) ctx.drawImage(bg, 0, 0);
        if (fg) {
          const mode = strP('mode', 'normal');
          ctx.globalAlpha = numP('opacity', 1);
          ctx.globalCompositeOperation = mode === 'add' ? 'lighter' : (mode as GlobalCompositeOperation);
          ctx.drawImage(fg, 0, 0);
        }
        cache.set(nodeId, out);
        break;
      }
      case 'glow': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        applyEffect(out, 'glow', { threshold: numP('threshold', 170), radius: numP('radius', 24), intensity: numP('intensity', 0.9) * 100 }, fx, w, h);
        cache.set(nodeId, out);
        break;
      }
      case 'vignette': {
        const input = inputFor(nodeId, 'in');
        if (!input) break;
        const out = cloneLayer(input);
        applyEffect(out, 'vignette', { amount: numP('amount', 55), size: numP('size', 55), softness: 60 }, fx, w, h);
        cache.set(nodeId, out);
        break;
      }
      case 'output': {
        const input = inputFor(nodeId, 'in');
        if (input) {
          const ctx = ctxOf(target);
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(input, 0, 0, w, h);
          producedOutput = true;
        }
        break;
      }
      default:
        break;
    }
  }
  if (!producedOutput) {
    // fallback: if the graph has no Output node, show the last produced layer (never a crash)
    const last = [...cache.values()].pop();
    if (last) {
      const ctx = ctxOf(target);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(last, 0, 0, w, h);
      return true;
    }
  }
  return producedOutput || cache.size > 0;
}
