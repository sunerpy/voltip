import { type WaveContext, paintWave } from "./paint";
import type { WaveBar } from "./styles";

/** A canvas context that writes down what was drawn, with the colours it had. */
function recorder() {
  const drawn: string[] = [];
  const gradients: { line: number[]; stops: [number, string][] }[] = [];
  let shape = "";
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: "",
    beginPath: () => {
      shape = "";
    },
    closePath: () => {
      shape += "z";
    },
    moveTo: (x: number, y: number) => {
      shape += `M${x},${y}`;
    },
    lineTo: (x: number, y: number) => {
      shape += `L${x},${y}`;
    },
    rect: (...box: number[]) => {
      shape += `rect(${box.join(",")})`;
    },
    roundRect: (...box: number[]) => {
      shape += `round(${box.join(",")})`;
    },
    getTransform: () => ({ a: 2 }),
    createLinearGradient: (...line: number[]) => {
      const entry = { line, stops: [] as [number, string][] };
      gradients.push(entry);
      return {
        toString: () => `gradient${gradients.length}`,
        addColorStop: (at: number, colour: string) => {
          entry.stops.push([at, colour]);
        },
      };
    },
    stroke: () => {
      drawn.push(
        `${shape} stroke ${ctx.lineWidth} ${ctx.lineCap} ${ctx.lineJoin} ${ctx.strokeStyle} @${ctx.globalAlpha}`,
      );
    },
    fill: () => {
      const blur = ctx.shadowBlur > 0 ? ` blur ${ctx.shadowBlur}` : "";
      drawn.push(`${shape} ${ctx.fillStyle} @${ctx.globalAlpha}${blur}`);
    },
  };
  return { ctx: ctx as unknown as WaveContext, drawn, gradients };
}

const bar = (more: Partial<WaveBar> = {}): WaveBar => ({
  x: 10,
  y: 5,
  w: 4,
  h: 20,
  r: 2,
  color: "#112233",
  alpha: 1,
  layer: "front",
  ...more,
});

describe("paintWave", () => {
  it("fills each bar with its colour, in order, never rounder than it is high", () => {
    const { ctx, drawn } = recorder();
    paintWave(ctx, [bar({ alpha: 0.5, color: "#aabbcc" }), bar({ x: 20, h: 2 })]);
    expect(drawn).toEqual(["round(10,5,4,20,2) #aabbcc @0.5", "round(20,5,4,2,1) #112233 @1"]);
    expect(ctx.globalAlpha).toBe(1);
  });

  it("puts the light behind a glowing bar, at the canvas's scale", () => {
    const { ctx, drawn } = recorder();
    paintWave(ctx, [bar({ glow: { color: "#00ff00", radius: 5, alpha: 0.3 } })]);
    expect(drawn).toEqual([
      "round(10,5,4,20,2) #00ff00 @0.3 blur 20",
      "round(10,5,4,20,2) #00ff00 @0.3 blur 8",
      "round(10,5,4,20,2) #112233 @1",
    ]);
    expect(ctx.shadowBlur).toBe(0);
  });

  it("draws a bar's gradients from top to bottom and from left to right", () => {
    const { ctx, drawn, gradients } = recorder();
    paintWave(ctx, [
      bar({
        fill: [
          [0, "#ffffff"],
          [1, "#000000", 0.5],
        ],
        across: [[0.5, "#123456", 0]],
      }),
    ]);
    expect(gradients).toEqual([
      {
        line: [0, 5, 0, 25],
        stops: [
          [0, "#ffffff"],
          [1, "#00000080"],
        ],
      },
      { line: [10, 0, 14, 0], stops: [[0.5, "#12345600"]] },
    ]);
    expect(drawn).toHaveLength(2);
  });

  it("draws highlights inside a bar: as wide as it, in a place of their own, or as a polygon", () => {
    const { ctx, drawn, gradients } = recorder();
    paintWave(ctx, [
      bar({
        alpha: 0.5,
        spark: [
          { y: 2, h: 3, color: "#ffffff", alpha: 0.5 },
          { y: 1, h: 2, x: 1, w: 2, r: 4, color: "#fffff0", alpha: 1 },
          { y: 1, h: 0, color: "#ff0000", alpha: 1 },
          {
            y: 0,
            h: 4,
            color: "#0000ff",
            alpha: 1,
            fill: [[0, "#ffffff"]],
            pts: [
              [0, 0],
              [4, 0],
              [0, 4],
            ],
          },
        ],
      }),
    ]);
    expect(drawn).toEqual([
      "round(10,5,4,20,2) #112233 @0.5",
      "rect(10,7,4,3) #ffffff @0.25",
      "round(11,6,2,2,1) #fffff0 @0.5",
      "M10,5L14,5L10,9z gradient1 @0.5",
    ]);
    expect(gradients[0]?.line).toEqual([0, 5, 0, 9]);
  });

  it("draws a line through its points, as thick as it says, with round ends and corners", () => {
    const { ctx, drawn, gradients } = recorder();
    paintWave(ctx, [
      bar({ x: 4, w: 16, h: 2, alpha: 0.4, path: [4, 15, 9, 20, 20, 9] }),
      bar({ x: 4, w: 16, h: 2, path: [4, 15, 20, 15], across: [[0.5, "#abcdef", 0]] }),
    ]);
    expect(drawn).toEqual([
      "M4,15L9,20L20,9 stroke 2 round round #112233 @0.4",
      "M4,15L20,15 stroke 2 round round gradient1 @1",
    ]);
    expect(gradients).toEqual([{ line: [4, 0, 20, 0], stops: [[0.5, "#abcdef00"]] }]);
  });
});
