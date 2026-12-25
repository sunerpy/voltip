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

/** The box in the window that a canvas placed by `BLED` lies over. */
export function boxOf(canvas: HTMLCanvasElement): DOMRect {
  return (canvas.parentElement ?? canvas).getBoundingClientRect();
}

/** `px` on a whole pixel of the screen, where the edges of a bar are sharp. */
export function snapped(px: number): number {
  const k = Math.max(1, window.devicePixelRatio || 1);
  return Math.round(px * k) / k;
}

/** The box a canvas lies over, and where in it the bars have their origin. */
export interface Area {
  width: number;
  height: number;
  x: number;
  y: number;
}

/** Clears the canvas and draws `bars` over its box, at the screen's own resolution. */
export function drawBars(
  canvas: HTMLCanvasElement,
  { width, height, x, y }: Area,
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
