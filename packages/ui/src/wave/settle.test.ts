import type { LevelPoint } from "./loudness";
import { DONE_MARK, POLISH_TINT } from "./palette";
import { SETTLE, settleWave } from "./settle";
import { WAVE_HEIGHT, WAVE_STYLES, WAVE_WIDTH, type WaveBar, sampleWave } from "./styles";

const THEMES = ["light", "dark"] as const;
const history: LevelPoint[] = Array.from({ length: 91 }, (_, i) => ({
  t: 10_000 + (i * 1000) / 30,
  level: 0.6 + 0.12 * Math.sin(i / 1.7),
}));
const talking = (id: string, more: Parameters<typeof sampleWave>[1] = {}): WaveBar[] =>
  sampleWave(id, { history, now: 12_900, ...more });

/** The line or the check mark, without the light that runs along it. */
const strand = (bars: readonly WaveBar[]): readonly number[] => bars[0]?.path ?? [];
/** Where the light is: the middle of its brightest layer. */
const light = (bars: readonly WaveBar[]): number | undefined => {
  const path = bars.at(-1)?.path;
  return bars.length < 2 || path === undefined ? undefined : ((path[0] ?? 0) + (path[2] ?? 0)) / 2;
};
const top = (bars: readonly WaveBar[]): number => Math.min(...bars.map((bar) => bar.y));
const bottom = (bars: readonly WaveBar[]): number =>
  Math.max(...bars.map((bar) => (bar.path === undefined ? bar.y + bar.h : bar.y + bar.h / 2)));

describe.each(WAVE_STYLES)("$id after the recording", ({ id }) => {
  it("starts as what was drawn, and gives the same picture for the same moment", () => {
    for (const theme of THEMES) {
      const bars = talking(id, { theme });
      const before = structuredClone(bars);
      const first = settleWave(bars, 0, { theme });
      const front = bars.filter((bar) => bar.layer === "front" && bar.alpha > 0.05);
      const drawn = first.filter((bar) => bar.layer === "front");
      const heights = (list: readonly WaveBar[]) => {
        const all = list.map((bar) => bar.h);
        all.sort((a, b) => a - b);
        return all;
      };
      expect(heights(drawn)).toEqual(heights(front));
      for (const t of [0, 90, 200, 700, 1200])
        for (const more of [{}, { done: 800 }, { cancel: 150 }])
          expect(settleWave(bars, t, { theme, ...more })).toEqual(
            settleWave(before, t, { theme, ...more }),
          );
      // What was drawn is not touched: every later moment begins from it again.
      expect(bars).toEqual(before);
    }
  });

  it("falls into one thin line, the ends first, and never grows on the way", () => {
    const bars = talking(id);
    let last = Number.POSITIVE_INFINITY;
    for (let t = 0; t < SETTLE.fall; t += 10) {
      const now = settleWave(bars, t).filter((bar) => bar.layer === "front");
      const height = Math.max(...now.map((bar) => bar.h));
      expect(height, `${t} ms`).toBeLessThanOrEqual(last + 0.001);
      last = height;
    }
    expect(last).toBeLessThan(3);
    const down = settleWave(bars, SETTLE.fall);
    expect(strand(down)).toEqual([16, WAVE_HEIGHT / 2, 86, WAVE_HEIGHT / 2]);
    expect(down[0]?.h).toBe(SETTLE.weight);
  });

  it("stays as high as the waveform, and inside its width", () => {
    const bars = talking(id);
    for (let t = 0; t < 1400; t += 35)
      for (const more of [{}, { done: 500 }]) {
        const now = settleWave(bars, t, more);
        expect(top(now), `${t} ms`).toBeGreaterThanOrEqual(-0.001);
        expect(bottom(now), `${t} ms`).toBeLessThanOrEqual(WAVE_HEIGHT + 0.001);
        for (const bar of now) {
          expect(bar.x, `${t} ms`).toBeGreaterThanOrEqual(-2);
          expect(bar.x + bar.w, `${t} ms`).toBeLessThanOrEqual(WAVE_WIDTH + 2);
        }
      }
  });

  it("carries a light to and fro while the speech is recognised", () => {
    const bars = talking(id);
    const places = Array.from({ length: 16 }, (_, i) =>
      light(settleWave(bars, SETTLE.fall + 200 + (i * SETTLE.sweep) / 16)),
    );
    expect(places).not.toContain(undefined);
    const known = places.map((x) => x ?? 0);
    expect(Math.max(...known)).toBeGreaterThan(70);
    expect(Math.min(...known)).toBeLessThan(32);
    // One round later it is where it was.
    const at = (t: number) => light(settleWave(bars, t));
    expect(at(700 + SETTLE.sweep)).toBeCloseTo(at(700) ?? 0, 6);
  });

  it("folds into a check mark in its own colours, and rests", () => {
    for (const theme of THEMES) {
      const bars = talking(id, { theme });
      const end = settleWave(bars, 900 + SETTLE.check, { theme, done: 900, tick: 30 });
      expect(end).toHaveLength(1);
      const path = strand(end);
      expect(path).toHaveLength(6);
      const [from = 0, , , , to = 0] = path;
      expect((from + to) / 2).toBeCloseTo(30, 6);
      expect(to - from).toBeLessThan(18);
      // Its middle point is the lowest: it is a check mark, not a line.
      expect(path[3]).toBeGreaterThan(Math.max(path[1] ?? 0, path[5] ?? 0) + 3);
      expect(settleWave(bars, 9000, { theme, done: 900, tick: 30 })).toEqual(end);
      const own = new Set(settleWave(bars, 9000, { theme, still: true })[0]?.across?.map(String));
      expect(new Set(end[0]?.across?.map(String))).toEqual(own);
    }
  });

  it("fades where it is when the take is given up, and leaves nothing", () => {
    const bars = talking(id);
    const shown = (list: readonly WaveBar[]) => Math.max(...list.map((bar) => bar.alpha));
    for (const cancel of [0, 120, 800]) {
      const before = settleWave(bars, cancel);
      const half = settleWave(bars, cancel + SETTLE.fade / 2, { cancel });
      expect(half.map((bar) => [bar.x, bar.h])).toEqual(before.map((bar) => [bar.x, bar.h]));
      expect(shown(half)).toBeCloseTo(shown(before) / 2, 6);
      expect(settleWave(bars, cancel + SETTLE.fade, { cancel })).toEqual([]);
    }
  });

  it("goes from one to the next at once with less motion, and nothing runs", () => {
    const bars = talking(id, { still: true });
    const line = settleWave(bars, 0, { still: true });
    expect(line).toHaveLength(1);
    for (const t of [16, 300, 2000]) expect(settleWave(bars, t, { still: true })).toEqual(line);
    const mark = settleWave(bars, 2000, { still: true, done: 2000 });
    expect(strand(mark)).toHaveLength(6);
    expect(settleWave(bars, 5000, { still: true, done: 2000 })).toEqual(mark);
    expect(settleWave(bars, 2000, { still: true, cancel: 2000 })).toEqual([]);
  });
});

describe("settleWave", () => {
  it("regression: the line has the clean-up's colour while the text is polished, the voice's own before that, and the check mark's after it", () => {
    // The pill's icon and edge were purple by then, and the line between them still blue.
    for (const theme of THEMES) {
      const tint = { color: POLISH_TINT[theme], at: 800 };
      const check = DONE_MARK[theme].ok;
      const bars = talking("mode", { theme });
      const colour = (t: number, more: Parameters<typeof settleWave>[2] = {}) =>
        settleWave(bars, t, { theme, tint, check, ...more })[0]?.color;
      const own = settleWave(bars, 700, { theme })[0]?.color;
      expect(own).not.toBe(tint.color);
      expect([colour(700), colour(800), colour(800 + SETTLE.tint)]).toEqual([own, own, tint.color]);
      // On its way there it is neither.
      expect([own, tint.color]).not.toContain(colour(800 + SETTLE.tint / 2));
      expect(colour(2000 + SETTLE.check, { done: 2000 })).toBe(check);
      // Without a colour for it, the mark is in the voice's own again.
      expect(colour(2000 + SETTLE.check, { done: 2000, check: undefined })).toBe(own);
      // With less motion it changes at once.
      expect([colour(800, { still: true }), colour(2000, { still: true, done: 2000 })]).toEqual([
        tint.color,
        check,
      ]);
    }
  });

  it.each(WAVE_STYLES)(
    "$id: the check mark takes the colour given for it as it folds, whatever the voice was drawn in",
    ({ id }) => {
      for (const theme of THEMES) {
        const check = DONE_MARK[theme].ok;
        const bars = talking(id, { theme });
        const colours = (t: number, more: Parameters<typeof settleWave>[2] = {}) =>
          new Set(
            settleWave(bars, t, { theme, check, done: 900, ...more }).flatMap((bar) => [
              bar.color,
              ...(bar.across ?? []).map(([, colour]) => colour),
            ]),
          );
        // Not before the text is there.
        expect(colours(899)).not.toContain(check);
        expect(colours(900 + SETTLE.check)).toEqual(new Set([check]));
        // From the clean-up's colour too, and at once with less motion.
        const tint = { color: POLISH_TINT[theme], at: 400 };
        expect(colours(900 + SETTLE.check, { tint })).toEqual(new Set([check]));
        expect(colours(900, { still: true })).toEqual(new Set([check]));
      }
    },
  );

  it("lets the bars land before the check mark when the text is there at once", () => {
    const bars = talking("heat");
    expect(settleWave(bars, 100, { done: 0 })).toEqual(settleWave(bars, 100));
    expect(strand(settleWave(bars, SETTLE.fall, { done: 0 }))).toEqual(
      strand(settleWave(bars, SETTLE.fall)),
    );
    expect(settleWave(bars, SETTLE.fall + SETTLE.check, { done: 0 })).toHaveLength(1);
  });

  it("is as long as the waveform is wide, around the place kept for it", () => {
    const bars = talking("prism", { width: 330, height: 34 });
    const line = strand(settleWave(bars, 600, { width: 330, height: 34, centre: 150 }));
    expect(line[1]).toBe(17);
    expect(((line[0] ?? 0) + (line[2] ?? 0)) / 2).toBeCloseTo(150, 6);
    expect((line[2] ?? 0) - (line[0] ?? 0) + SETTLE.weight).toBeCloseTo((72 / 102) * 330, 6);
  });

  it("leaves what is no waveform as it is", () => {
    expect(settleWave([], 500)).toEqual([]);
    const one = talking("bold").slice(0, 1);
    expect(settleWave(one, 500)).toEqual(one);
    expect(settleWave(talking("heat"), -1)).toEqual(talking("heat"));
  });
});
