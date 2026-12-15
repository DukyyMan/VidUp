/**
 * Easing curves. Cubic-bezier easings are solved with Newton–Raphson on the
 * x axis, mirroring CSS cubic-bezier semantics.
 */

export type BezierCoeffs = [number, number, number, number]; // x1,y1,x2,y2

export const EASE_IN: BezierCoeffs = [0.42, 0, 1, 1];
export const EASE_OUT: BezierCoeffs = [0, 0, 0.58, 1];
export const EASE_IN_OUT: BezierCoeffs = [0.42, 0, 0.58, 1];

function sampleCurveX(t: number, x1: number, x2: number): number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  return ((ax * t + bx) * t + cx) * t;
}
function sampleCurveY(t: number, y1: number, y2: number): number {
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  return ((ay * t + by) * t + cy) * t;
}
function solveCurveX(x: number, x1: number, x2: number): number {
  let t = x;
  for (let i = 0; i < 8; i++) {
    const err = sampleCurveX(t, x1, x2) - x;
    if (Math.abs(err) < 1e-6) return t;
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const d = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(d) < 1e-6) break;
    t -= err / d;
  }
  // bisection fallback
  let lo = 0, hi = 1;
  t = x;
  while (lo < hi) {
    const v = sampleCurveX(t, x1, x2);
    if (Math.abs(v - x) < 1e-6) break;
    if (x > v) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return t;
}

export function cubicBezier(p: BezierCoeffs, x: number): number {
  const [x1, y1, x2, y2] = p;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return sampleCurveY(solveCurveX(x, x1, x2), y1, y2);
}

export function applyEasing(easing: string, t: number): number {
  const x = clamp01(t);
  switch (easing) {
    case 'linear': return x;
    case 'easeIn': return cubicBezier(EASE_IN, x);
    case 'easeOut': return cubicBezier(EASE_OUT, x);
    case 'easeInOut': return cubicBezier(EASE_IN_OUT, x);
    case 'hold': return x < 1 ? 0 : 1;
    default: return x;
  }
}
function clamp01(v: number) { return Math.min(1, Math.max(0, v)); }
