import { HISTORY_MS, LevelHistory } from "./history";
import { follower, intensity, levelFraction, loudness } from "./loudness";
import { EXAMPLE_VOICE_MS, exampleLevel } from "./voice";

describe("LevelHistory", () => {
  it("keeps about three seconds, each sample with its time, and tells its listeners", () => {
    const history = new LevelHistory();
    const heard = vi.fn();
    const stop = history.subscribe(heard);
    for (let i = 0; i <= 150; i++) history.push(0.5, i * 40);
    const { points } = history;
    // The last sample before the window stays, so that the curve has a start.
    expect(points.at(-1)).toEqual({ t: 6000, level: 0.5 });
    expect((points[0]?.t ?? 0) + HISTORY_MS).toBeLessThanOrEqual(6000);
    expect((points[1]?.t ?? 0) + HISTORY_MS).toBeGreaterThanOrEqual(6000);
    expect(heard).toHaveBeenCalledTimes(151);
    history.clear();
    history.clear();
    expect(history.points).toHaveLength(0);
    expect(heard).toHaveBeenCalledTimes(152);
    stop();
    history.push(0.2);
    expect(heard).toHaveBeenCalledTimes(152);
    // Without a time it is now, on the drawing's own clock.
    expect(Math.abs((history.points[0]?.t ?? 0) - performance.now())).toBeLessThan(1000);
  });
});

describe("loudness", () => {
  it("levelFraction maps −60…0 dBFS onto 0…1 and clamps", () => {
    expect([-90, -60, -30, 0, 3].map(levelFraction)).toEqual([0, 0, 0.5, 1, 1]);
  });

  it("takes a room for quiet, ordinary speech for most of the height, −12 dBFS for the top", () => {
    const at = (dbfs: number): number => loudness(levelFraction(dbfs));
    expect(at(-60)).toBe(0);
    expect(at(-52)).toBe(0);
    expect(at(-35)).toBeCloseTo(0.37, 1);
    expect(at(-18)).toBeCloseTo(0.83, 1);
    expect(at(-12)).toBe(1);
  });

  it("rises at once, falls slowly, and does not depend on how often it is read", () => {
    const history = [
      { t: 0, level: 0 },
      { t: 100, level: 0.8 },
      { t: 500, level: 0 },
    ];
    const at = follower(history);
    expect(at(-50)).toBe(0);
    expect(at(100)).toBeCloseTo(0);
    expect(at(150)).toBeGreaterThan(0.6);
    expect(at(500)).toBeGreaterThan(0.99);
    expect(at(550)).toBeGreaterThan(0.7);
    expect(at(1500)).toBeLessThan(0.01);
    expect(intensity(history, 300)).toBe(at(300));
    expect(intensity([], 300)).toBe(0);
  });
});

describe("the example voice", () => {
  it("has pauses, ordinary and loud phrases, and starts over without a jump", () => {
    const levels = Array.from({ length: 360 }, (_, i) => exampleLevel((i * 1000) / 30));
    expect(Math.min(...levels)).toBe(0);
    expect(Math.max(...levels)).toBeGreaterThan(0.8);
    expect(levels.filter((v) => v < 0.14).length).toBeGreaterThan(40);
    expect(levels.filter((v) => v > 0.42).length).toBeGreaterThan(100);
    expect(exampleLevel(EXAMPLE_VOICE_MS + 777)).toBe(exampleLevel(777));
    expect(exampleLevel(777 - EXAMPLE_VOICE_MS)).toBe(exampleLevel(777));
  });
});
