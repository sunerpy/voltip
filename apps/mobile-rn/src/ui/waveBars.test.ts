// The recording's wave (docs/mobile-rn.md §5): higher and warmer the louder it gets, rose at the
// loudest, low and blue in a pause, still with reduced motion; every bar can be seen on the card.
import { THEME_IDS } from "@voltip/shared";

import { hex } from "../../../../packages/ui/src/wave/colour";
import { paletteFor, waveColorIn, waveTheme } from "../../../../packages/ui/src/wave/palette";
import { contrast } from "../test/contrast";
import { appTheme } from "../theme/themes";
import { type LevelSample, WAVE, WAVE_COLOURS, stillBars, waveBars } from "./waveBars";

/** The level held at `level` for `ms`, a sample every 50 ms, up to `now` = `ms`. */
const held = (level: number, ms = 3000): LevelSample[] =>
  Array.from({ length: ms / 50 + 1 }, (_, i) => ({ t: i * 50, level }));

const red = (colour: string) => parseInt(colour.slice(1, 3), 16);
const middle = (WAVE.bars - 1) / 2;

// These are Jest-only. The phone app has no Node types or file-system dependency.
declare const require: { resolve(moduleName: string): string };
const fs = jest.requireActual<{ readFileSync(path: string, encoding: "utf8"): string }>("node:fs");

describe("the recording's wave", () => {
  // BubbleWaveTest.kt checks the same lines against the bubble's own computation.
  it("draws the bars the floating bubble draws", () => {
    const path =
      require.resolve("../../modules/voltip-native/android/src/test/resources/wave-bars.txt");
    const [levels = "", ...cases] = fs
      .readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .filter((line) => !line.startsWith("#"));
    const samples = levels.split(" ").map((s) => {
      const [t, level] = s.split(":").map(Number);
      return { t: t ?? 0, level: level ?? 0 };
    });
    expect(cases).toHaveLength(20);
    for (const line of cases) {
      const [day, at, ...bars] = line.split(" ");
      const drawn =
        at === "still"
          ? stillBars(day === "night" ? "glass_dark" : "glass")
          : waveBars(
              samples.filter((s) => s.t <= Number(at)),
              Number(at),
              day === "night" ? "glass_dark" : "glass",
            );
      expect(drawn.map((b) => `${b.height.toFixed(3)}${b.color}`)).toEqual(bars);
    }
  });

  // The wave was blue on the coral, the teal and the brown talk card.
  it.each(THEME_IDS)("regression: %s: has the desktop's colours of talking", (id) => {
    const { heat } = paletteFor(waveColorIn(id, "mode", "talk"), "talk", waveTheme(id));
    expect(WAVE_COLOURS[id]).toEqual(heat.map(hex));
  });

  it.each(["glass", "glass_dark"] as const)(
    "%s goes to rose at the loudest and no further",
    (id) => {
      const loudest = WAVE_COLOURS[id].at(-1);
      const bars = waveBars(held(1), 3000, id);
      expect(bars).toHaveLength(WAVE.bars);
      expect(bars[middle]?.color).toBe(loudest);
      expect(bars[middle]?.height).toBeGreaterThan(WAVE.max * 0.94);
      for (const bar of bars) {
        expect(bar.height).toBeLessThanOrEqual(WAVE.max);
        // Never past rose into orange: blue stays above green.
        expect(parseInt(bar.color.slice(5, 7), 16)).toBeGreaterThan(
          parseInt(bar.color.slice(3, 5), 16),
        );
      }
    },
  );

  it("lies low in the talking blue in a pause, and with nothing heard yet", () => {
    for (const bars of [waveBars(held(0), 3000, "glass"), waveBars([], 0, "glass")])
      for (const bar of bars) {
        expect(bar.height).toBeCloseTo(WAVE.min, 5);
        expect(bar.color).toBe(WAVE_COLOURS.glass[0]);
      }
  });

  it("grows and warms with the loudness, the same on both sides of the middle", () => {
    const [soft, loud] = [waveBars(held(0.35), 3000, "glass"), waveBars(held(0.7), 3000, "glass")];
    expect(loud[middle]?.height).toBeGreaterThan(soft[middle]?.height ?? Infinity);
    expect(red(loud[middle]?.color ?? "")).toBeGreaterThan(red(soft[middle]?.color ?? "#ffffff"));
    for (const bars of [soft, loud])
      bars.forEach((bar, i) => {
        expect(bar).toEqual(bars[WAVE.bars - 1 - i]);
      });
    // The outline is a voice's: neighbours differ.
    expect(loud[middle - 1]?.height).toBeLessThan(loud[middle - 2]?.height ?? 0);
  });

  it("reaches the middle first, and falls slower than it rose", () => {
    const quietThenLoud = [...held(0, 1000), { t: 1050, level: 0.8 }];
    const at = waveBars(quietThenLoud, 1090, "glass");
    expect(at[middle]?.height).toBeGreaterThan(WAVE.min + 5);
    expect(at[0]?.height).toBeCloseTo(WAVE.min, 5);
    const rose =
      waveBars([...held(0, 1000), { t: 1000, level: 0.8 }], 1060, "glass")[middle]?.height ?? 0;
    const fell = waveBars([...held(0.8, 1000), { t: 1000, level: 0 }], 1060, "glass")[middle]
      ?.height;
    const top = waveBars(held(0.8, 1000), 1000, "glass")[middle]?.height ?? 0;
    expect(top - (fell ?? 0)).toBeLessThan(rose - WAVE.min);
  });

  it("starts at the first loudness it hears, every bar of it", () => {
    const first = waveBars([{ t: 1000, level: 0.8 }], 1000, "glass");
    expect(first[middle]?.height).toBeGreaterThan(WAVE.max * 0.9);
    for (const { height, color } of first) {
      expect(height).toBeGreaterThan(WAVE.min + 3);
      expect(color).not.toBe(WAVE_COLOURS.glass[0]);
    }
  });

  it("does not depend on how often it is drawn", () => {
    const samples = held(0.6, 500);
    waveBars(samples, 480, "glass");
    expect(waveBars(samples, 520, "glass")).toEqual(waveBars([...samples], 520, "glass"));
  });

  it("stands at speech in the colour of talking with reduced motion", () => {
    expect(stillBars("glass")).toEqual(stillBars("glass"));
    expect(stillBars("glass")[middle]?.height).toBeGreaterThan(WAVE.max / 2);
    for (const id of THEME_IDS)
      for (const bar of stillBars(id)) expect(bar.color).toBe(WAVE_COLOURS[id][0]);
  });

  it.each(THEME_IDS)("%s: every colour keeps 3:1 on the card", (id) => {
    const theme = appTheme(id);
    for (const level of [0, 0.3, 0.5, 0.65, 0.8, 1])
      for (const { color } of waveBars(held(level), 3000, id))
        expect(contrast(color, theme.colors.surface)).toBeGreaterThanOrEqual(3);
  });
});
