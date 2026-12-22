import {
  OVERLAY_COLORS,
  OVERLAY_FIXED_WAVES,
  OVERLAY_WAVES,
  defaultOverlayStyle,
} from "@voltip/shared";
import { contrast, hex, lab, lch } from "./colour";
import { type LevelPoint, levelFraction } from "./loudness";
import { FIXED, WAVE_COLORS, type WaveColor, type WaveMode, waveAccent } from "./palette";
import {
  DEFAULT_WAVE,
  WAVE_STYLES,
  WAVE_WIDTH,
  type WaveBar,
  isWaveId,
  sampleWave,
  waveStyle,
} from "./styles";

const MODES: readonly WaveMode[] = ["talk", "translate", "ask"];
const THEMES = ["light", "dark"] as const;
/** A room, a low voice, ordinary speech and a loud one, in dBFS. */
const VOLUMES = [-63, -40, -25, -10.5] as const;
/** The pill, the home page's strip, a preview and the smallest pill. */
const SIZES = [
  [102, 30],
  [580, 48],
  [240, 60],
  [84, 26],
] as const;

/** Someone talking at one volume for three seconds: syllables 6 dB apart. */
function talking(dbfs: number): LevelPoint[] {
  return Array.from({ length: 91 }, (_, i) => ({
    t: 10_000 + (i * 1000) / 30,
    level: levelFraction(dbfs === -63 ? -63 : dbfs + 3 * Math.sin(i / 1.7)),
  }));
}

/** The mean height of the bars a viewer sees, over the last half second. */
function meanHeight(id: string, dbfs: number, width: number, height: number): number {
  const history = talking(dbfs);
  const heights = [12_500, 12_650, 12_800, 12_950].map((now) => {
    const bars = sampleWave(id, { history, now, width, height }).filter((b) => b.layer === "front");
    const seen = bars.reduce((sum, b) => sum + b.alpha, 0);
    return bars.reduce((sum, b) => sum + b.h * b.alpha, 0) / seen;
  });
  return heights.reduce((sum, h) => sum + h, 0) / heights.length;
}

describe("the waveform styles", () => {
  it("lists eleven, the default among them, and draws an unknown name as the default", () => {
    expect(WAVE_STYLES.map((s) => s.id)).toEqual([
      "mode",
      "aurora",
      "heat",
      "echo",
      "fine",
      "bold",
      "glow",
      "dots",
      "flow",
      "sunset",
      "mint",
    ]);
    expect(isWaveId(DEFAULT_WAVE)).toBe(true);
    // The setting and the drawings name the same styles, with the same default and the same ones
    // in colours of their own.
    expect(WAVE_STYLES.map((s) => s.id).sort()).toEqual([...OVERLAY_WAVES].sort());
    expect(DEFAULT_WAVE).toBe(defaultOverlayStyle().wave);
    expect(
      WAVE_STYLES.filter((s) => s.fixed)
        .map((s) => s.id)
        .sort(),
    ).toEqual([...OVERLAY_FIXED_WAVES].sort());
    expect(WAVE_COLORS).toEqual(OVERLAY_COLORS);
    expect(isWaveId("ribbon")).toBe(false);
    expect(waveStyle("ribbon").id).toBe(DEFAULT_WAVE);
    const input = { history: talking(-25), now: 12_900 };
    expect(sampleWave("ribbon", input)).toEqual(sampleWave(DEFAULT_WAVE, input));
  });

  it.each(WAVE_STYLES)("$id gives the same bars for the same input", ({ id }) => {
    const history = talking(-25);
    const input = { history, now: 12_777, mode: "translate", theme: "dark" } as const;
    expect(sampleWave(id, input)).toEqual(sampleWave(id, { ...input, history: [...history] }));
  });

  it.each(WAVE_STYLES)("$id does not move a pixel while it is quiet", ({ id }) => {
    const history = talking(-63);
    for (const theme of THEMES) {
      const first = sampleWave(id, { history, now: 12_000, theme });
      for (const now of [12_016, 12_100, 12_345, 12_900])
        expect(sampleWave(id, { history, now, theme })).toEqual(first);
      // Nothing heard yet looks the same.
      expect(sampleWave(id, { now: 12_345, theme })).toEqual(first);
    }
  });

  it.each(WAVE_STYLES)("$id grows clearly with each of the four volumes", ({ id }) => {
    for (const [width, height] of SIZES) {
      const [quiet = 0, soft = 0, normal = 0, loud = 0] = VOLUMES.map((dbfs) =>
        meanHeight(id, dbfs, width, height),
      );
      for (const [name, lower, higher] of [
        ["quiet → soft", quiet, soft],
        ["soft → normal", soft, normal],
        ["normal → loud", normal, loud],
      ] as const) {
        expect(higher - lower, `${id} ${width} ${name}`).toBeGreaterThan(height * 0.04);
        expect(higher / lower, `${id} ${width} ${name}`).toBeGreaterThan(1.2);
      }
      expect(quiet, `${id} rests as short bars`).toBeLessThan(height * 0.24);
      expect(loud, `${id} is tall when loud`).toBeGreaterThan(height * 0.4);
    }
  });

  it.each(WAVE_STYLES)("$id stays inside its box, and a wider one has more bars", ({ id }) => {
    const history = talking(-6);
    const count = (width: number, height: number): number => {
      const bars = sampleWave(id, { history, now: 12_900, width, height });
      for (const bar of bars) {
        expect(bar.w, `${id} fits`).toBeGreaterThan(0);
        expect(bar.y, `${id} fits`).toBeGreaterThanOrEqual(-0.001);
        expect(bar.y + bar.h, `${id} fits`).toBeLessThanOrEqual(height + 0.001);
        // The second layer of 双层余影 reaches a little past its bar.
        expect(bar.x, `${id} fits`).toBeGreaterThanOrEqual(-2);
        expect(bar.x + bar.w, `${id} fits`).toBeLessThanOrEqual(width + 2);
      }
      return bars.filter((b) => b.layer === "front").length;
    };
    expect(count(580, 30)).toBeGreaterThan(4 * count(WAVE_WIDTH, 30));
    // Ends of a wide one hear the voice too.
    const wide = sampleWave(id, { history, now: 12_900, width: 580, height: 48 });
    expect(Math.max(...wide.slice(-6).map((b) => b.h))).toBeGreaterThan(48 * 0.15);
  });

  it("keeps the thickness of a bar when it gets wider, and thickens it a little when higher", () => {
    const thickness = (width: number, height: number): number | undefined =>
      sampleWave("mode", { width, height })[0]?.w;
    expect(thickness(102, 30)).toBe(3);
    expect(thickness(580, 30)).toBe(3);
    expect(thickness(580, 48)).toBe(4);
  });

  it("reads as what is heard now with less motion, the same at every moment", () => {
    const history: LevelPoint[] = [{ t: 0, level: 0.7 }];
    for (const { id } of WAVE_STYLES) {
      const first = sampleWave(id, { history, now: 4000, still: true });
      expect(sampleWave(id, { history, now: 4321, still: true })).toEqual(first);
      expect(Math.max(...first.map((b) => b.h))).toBeGreaterThan(12);
    }
  });
});

describe("the waveform's colours", () => {
  /** What a style may stand on: the panels' lightest and warmest whites, and every dark one. */
  const GROUNDS = {
    light: ["#ffffff", "#fffcf6", "#fbfcfe"],
    dark: ["#212636", "#2c2538", "#1d2b32", "#1e202a", "#2d3344"],
  } as const;
  const OWN: readonly WaveColor[] = ["#ffff00", "#000000", "#ffffff", "#e65a00", "#8d8d8d"];

  /** The colours of what is drawn in full; a bar that fades out at an end is not one of them. */
  function colours(bars: readonly WaveBar[]): string[] {
    return bars.filter((b) => b.layer === "front" && b.alpha > 0.99).map((b) => b.color);
  }

  it.each(WAVE_STYLES)("$id stands out from light and dark panels by 3:1", ({ id }) => {
    for (const theme of THEMES)
      for (const mode of MODES)
        for (const color of [...WAVE_COLORS, ...OWN])
          for (const dbfs of VOLUMES) {
            const bars = sampleWave(id, {
              history: talking(dbfs),
              now: 12_900,
              theme,
              mode,
              color,
            });
            for (const colour of new Set(colours(bars)))
              for (const ground of GROUNDS[theme])
                expect(
                  contrast(colour, ground),
                  `${id} ${theme} ${mode} ${color} ${dbfs}: ${colour} on ${ground}`,
                ).toBeGreaterThanOrEqual(2.98);
          }
  });

  const hues = (mode: WaveMode, theme: "light" | "dark", dbfs: number): number[] =>
    colours(
      sampleWave("heat", { history: talking(dbfs), now: 12_900, mode, theme, width: 102 }),
    ).map((c) => lch(lab(c))[2]);

  it("随声变色 goes from the mode's colour to rose or yellow-green, never through orange", () => {
    for (const theme of THEMES) {
      for (const mode of MODES) {
        for (const dbfs of [...VOLUMES, -3, 0]) {
          for (const hue of hues(mode, theme, dbfs))
            // Orange and amber, the warnings' colours, lie between 30 and 95 degrees.
            expect(hue > 30 && hue < 95, `${mode} ${theme} at ${dbfs}: ${hue}`).toBe(false);
        }
      }
      for (const mode of ["talk", "translate"] as const)
        for (const hue of hues(mode, theme, 0).slice(5, 10))
          expect(hue > 340 || hue < 20, `${mode} ${theme} loud: ${hue}`).toBe(true);
      for (const hue of hues("ask", theme, 0).slice(5, 10)) {
        expect(hue).toBeGreaterThan(100);
        expect(hue).toBeLessThan(140);
      }
    }
  });

  it("随声变色 tells the three modes apart at an ordinary volume", () => {
    const mean = (mode: WaveMode, theme: "light" | "dark"): number[] => {
      const labs = colours(
        sampleWave("heat", { history: talking(-25), now: 12_900, mode, theme }),
      ).map(lab);
      return [0, 1, 2].map((k) => labs.reduce((s, c) => s + (c[k] ?? 0), 0) / labs.length);
    };
    for (const theme of THEMES)
      for (const [one, other] of [
        ["talk", "translate"],
        ["translate", "ask"],
        ["ask", "talk"],
      ] as const) {
        const a = mean(one, theme);
        const b = mean(other, theme);
        const apart = Math.hypot(...a.map((v, k) => v - (b[k] ?? 0)));
        expect(apart, `${one} and ${other}, ${theme}`).toBeGreaterThan(0.05);
      }
  });

  it("applies a chosen colour to the styles without colours of their own", () => {
    const at = (id: string, color: WaveColor): WaveBar[] =>
      sampleWave(id, { history: talking(-25), now: 12_900, mode: "ask", color });
    for (const { id, fixed } of WAVE_STYLES) {
      const changed = JSON.stringify(at(id, "#d02090")) !== JSON.stringify(at(id, "mode"));
      expect(changed, `${id} takes the colour`).toBe(!fixed);
      // A colour that cannot be read is the mode's own.
      expect(at(id, "#zz")).toEqual(at(id, "mode"));
    }
    expect(at("mode", "blue")).toEqual(
      sampleWave("mode", { history: talking(-25), now: 12_900, mode: "talk" }),
    );
  });

  it("gives what stands beside the waveform its colour, readable there", () => {
    expect(waveAccent("mode", "light")).toBeUndefined();
    expect(waveAccent("#12", "light")).toBeUndefined();
    expect(waveAccent("blue", "light")).toBe("#2583ff");
    for (const theme of THEMES)
      for (const color of ["pink", "purple", "green", ...OWN] as const)
        for (const ground of GROUNDS[theme])
          expect(contrast(waveAccent(color, theme) ?? "", ground)).toBeGreaterThanOrEqual(2.98);
    // Many colours tried in a row do not pile up.
    for (let i = 0; i < 80; i++)
      expect(waveAccent(`#${(i * 4096).toString(16).padStart(6, "0")}`, "dark")).toMatch(/^#/);
  });

  it("mixes and converts without a drift", () => {
    for (const colour of ["#2583ff", "#ff75a8", "#0b9781", "#ffffff", "#000000"])
      expect(hex(lab(colour))).toBe(colour);
    expect(FIXED.light.sunset).toHaveLength(3);
  });
});
