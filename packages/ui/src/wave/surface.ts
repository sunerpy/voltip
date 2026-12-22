import { paintWave } from "./paint";
import type { WaveBar } from "./row";

/** Room around the bars for their light; the canvas reaches this far past the box on every side. */
export const WAVE_BLEED = 12;

/** Where a canvas lies over its box: `WAVE_BLEED` past it on every side. */
export const BLED = {
  left: -WAVE_BLEED,
  top: -WAVE_BLEED,
  width: `calc(100% + ${2 * WAVE_BLEED}px)`,
  height: `calc(100% + ${2 * WAVE_BLEED}px)`,
} as const;

/** Clears the canvas over a box of `width` × `height` and draws `bars` at the screen's own
 *  resolution, their origin at `x`, `y` of the box. */
export function drawBars(
  canvas: HTMLCanvasElement,
  { width, height, x = 0, y = 0 }: { width: number; height: number; x?: number; y?: number },
  bars: readonly WaveBar[],
): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  const k = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.round((width + 2 * WAVE_BLEED) * k);
  const h = Math.round((height + 2 * WAVE_BLEED) * k);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.setTransform(k, 0, 0, k, (WAVE_BLEED + x) * k, (WAVE_BLEED + y) * k);
  paintWave(ctx, bars);
}
