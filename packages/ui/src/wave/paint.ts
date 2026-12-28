import { clamp01 } from "./loudness";
import type { ColourStop, WaveBar } from "./row";

/** The part of a canvas context the waveform uses. */
export type WaveContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "closePath"
  | "createLinearGradient"
  | "fill"
  | "fillStyle"
  | "getTransform"
  | "globalAlpha"
  | "lineCap"
  | "lineJoin"
  | "lineTo"
  | "lineWidth"
  | "moveTo"
  | "rect"
  | "roundRect"
  | "shadowBlur"
  | "shadowColor"
  | "stroke"
  | "strokeStyle"
>;

function rgba(colour: string, alpha: number | undefined): string {
  if (alpha === undefined || alpha >= 1) return colour;
  return (
    colour +
    Math.round(clamp01(alpha) * 255)
      .toString(16)
      .padStart(2, "0")
  );
}

function gradient(
  ctx: WaveContext,
  stops: readonly ColourStop[],
  ...line: [number, number, number, number]
): CanvasGradient {
  const g = ctx.createLinearGradient(...line);
  for (const [at, colour, alpha] of stops) g.addColorStop(clamp01(at), rgba(colour, alpha));
  return g;
}

/** A line with round ends and corners through `path`. */
function drawPath(ctx: WaveContext, bar: WaveBar, path: readonly number[]): void {
  ctx.beginPath();
  for (let i = 0; i + 1 < path.length; i += 2) {
    const [x = 0, y = 0] = path.slice(i, i + 2);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.globalAlpha = bar.alpha;
  ctx.lineWidth = bar.h;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle =
    bar.across === undefined ? bar.color : gradient(ctx, bar.across, bar.x, 0, bar.x + bar.w, 0);
  ctx.stroke();
}

/** Draws `bars` in their order; the context's origin is the waveform's top left corner. */
export function paintWave(ctx: WaveContext, bars: readonly WaveBar[]): void {
  for (const bar of bars) {
    if (bar.path !== undefined) {
      drawPath(ctx, bar, bar.path);
      continue;
    }
    ctx.beginPath();
    ctx.roundRect(bar.x, bar.y, bar.w, bar.h, Math.min(bar.r, bar.h / 2));
    if (bar.glow !== undefined) {
      // A shadow's size ignores the canvas's scale.
      const k = ctx.getTransform().a;
      ctx.shadowColor = bar.glow.color;
      ctx.fillStyle = bar.glow.color;
      ctx.globalAlpha = bar.glow.alpha;
      for (const reach of [2, 0.8]) {
        ctx.shadowBlur = bar.glow.radius * reach * k;
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.shadowColor = "transparent";
    }
    ctx.globalAlpha = bar.alpha;
    ctx.fillStyle =
      bar.fill === undefined ? bar.color : gradient(ctx, bar.fill, 0, bar.y, 0, bar.y + bar.h);
    ctx.fill();
    if (bar.across !== undefined) {
      ctx.fillStyle = gradient(ctx, bar.across, bar.x, 0, bar.x + bar.w, 0);
      ctx.fill();
    }
    for (const spark of bar.spark ?? []) {
      const x = bar.x + (spark.x ?? 0);
      const y = bar.y + spark.y;
      const w = spark.w ?? bar.w;
      if (spark.h <= 0 || w <= 0) continue;
      ctx.globalAlpha = bar.alpha * spark.alpha;
      ctx.fillStyle =
        spark.fill === undefined ? spark.color : gradient(ctx, spark.fill, 0, y, 0, y + spark.h);
      ctx.beginPath();
      if (spark.pts !== undefined) {
        spark.pts.forEach(([px, py], i) => {
          if (i === 0) ctx.moveTo(bar.x + px, bar.y + py);
          else ctx.lineTo(bar.x + px, bar.y + py);
        });
        ctx.closePath();
      } else if (spark.r === undefined) ctx.rect(x, y, w, spark.h);
      else ctx.roundRect(x, y, w, spark.h, Math.min(spark.r, spark.h / 2, w / 2));
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
