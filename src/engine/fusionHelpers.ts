/** Internal adapters for the fusion evaluator — keeps fusion.ts focused. */
import { applyEffect as applyEffectFx, tempCanvas as _tempCanvas, releaseCanvas as _releaseCanvas, mulberry32 as _mulberry32 } from './effectsFx';
import type { FxContext } from './effectsFx';
import type { FusionEvalContext } from './fusion';

export { _tempCanvas as tempCanvas, _releaseCanvas as releaseCanvas, _mulberry32 as mulberry32 };

export function ctx2dUnsafe(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}

export function applyEffect(
  layer: HTMLCanvasElement,
  type: string,
  params: Record<string, number | string | boolean>,
  fx: FusionEvalContext,
  w: number,
  h: number,
): void {
  const fctx: FxContext = {
    time: fx.time,
    clipTime: fx.time,
    frameIndex: fx.frameIndex,
    width: w,
    height: h,
    layerId: `fusion-${fx.clipId}`,
  };
  applyEffectFx(layer, { id: `fusion-${type}`, type, enabled: true, params }, fctx);
}
