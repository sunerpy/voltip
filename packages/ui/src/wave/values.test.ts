import { readFileSync } from "node:fs";
import type { LevelPoint } from "./loudness";
import type { ColourStop, WaveBar } from "./row";
import { settleWave } from "./settle";
import { WAVE_STYLES, sampleWave } from "./styles";

const PHONE =
  "../../../../apps/mobile-rn/modules/voltip-native/android/src/test/resources/wave-bars.txt";

const read = (path: string): string[] =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .filter((line) => !line.startsWith("#"));
const levelsOf = (line: string): LevelPoint[] =>
  line.split(" ").map((point) => {
    const [t = 0, level = 0] = point.split(":").map(Number);
    return { t, level };
  });

const n = (value: number): string => String(Math.round(value * 100) / 100);
const stops = (list: readonly ColourStop[]): string =>
  list.map(([at, colour, alpha = 1]) => `${n(at)}:${colour}@${n(alpha)}`).join(" ");

/** The picture in one line: every bar, then the middle one's colours. A line that is drawn as a
 *  whole is its points, its thickness and five of its colours. */
function written(bars: readonly WaveBar[]): string {
  const middle = bars.filter((bar) => bar.layer === "front" && bar.path === undefined);
  const { fill, across, line } = middle[Math.floor(middle.length / 2)] ?? {};
  return [
    ...bars.map((bar) => {
      if (bar.path === undefined) {
        const back = bar.layer === "back" ? "back " : "";
        return `${back}${[bar.x, bar.y, bar.w, bar.h].map(n).join(",")}${bar.color}@${n(bar.alpha)}`;
      }
      const all = bar.across ?? [];
      const some = all.filter((_, i) => i % Math.max(1, (all.length - 1) / 4) === 0);
      return `line ${bar.path.map(n).join(",")} ${n(bar.h)}${bar.color} ${stops(some)}`;
    }),
    ...(fill === undefined ? [] : [`down ${stops(fill)}`]),
    ...(across === undefined ? [] : [`across ${stops(across)}`]),
    ...(line === undefined ? [] : [`settles ${line}`]),
  ].join("; ");
}

describe("the recorded pictures (values.txt)", () => {
  const [levels = "", ...lines] = read("./values.txt");
  const history = levelsOf(levels);
  const cases = lines.map((line) => {
    const [what = "", picture = ""] = line.split(" = ");
    const [id = "", ground = "", at, ...more] = what.split(" ");
    const theme = ground === "dark" ? ("dark" as const) : ("light" as const);
    const mode = theme === "light" ? ("talk" as const) : ("translate" as const);
    const bars = sampleWave(id, { history, now: 2300, theme, mode });
    const times = Object.fromEntries(more.length === 2 ? [[more[0], Number(more[1])]] : []);
    const drawn = at === undefined ? bars : settleWave(bars, Number(at), { theme, ...times });
    return { what, id, picture, drawn };
  });

  it("has every style on both grounds, and settling", () => {
    for (const { id } of WAVE_STYLES)
      expect(cases.filter((c) => c.id === id).map((c) => c.what)).toEqual(
        expect.arrayContaining([
          `${id} light`,
          `${id} dark`,
          `${id} light 640`,
          `${id} dark 900 done 700`,
        ]),
      );
  });

  it.each(cases)("$what is drawn as recorded", ({ drawn, picture }) => {
    expect(written(drawn).split("; ")).toEqual(picture.split("; "));
  });
});

// The phone app draws 随声变色 on its own, on the page and on the floating bubble. Its tests
// (waveBars.test.ts and BubbleWaveTest.kt) check the same lines against those two.
it("the phone draws the same heights and colours as 随声变色 here", () => {
  const [levels = "", ...lines] = read(PHONE);
  const history = levelsOf(levels);
  // With less motion the phone stands at one height, whatever is heard.
  const moving = lines.filter((line) => !line.includes(" still "));
  expect(moving).toHaveLength(18);
  for (const line of moving) {
    const [ground, at, ...bars] = line.split(" ");
    const now = Number(at);
    const drawn = sampleWave("heat", {
      history: history.filter((point) => point.t <= now),
      now,
      theme: ground === "night" ? "dark" : "light",
    });
    expect(drawn.map((bar) => `${bar.h.toFixed(3)}${bar.color}`)).toEqual(bars);
  }
});
