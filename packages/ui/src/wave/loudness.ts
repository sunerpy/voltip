/** One loudness sample: `level` is `levelFraction(rms_dbfs)`, `t` a millisecond clock. */
export interface LevelPoint {
  t: number;
  level: number;
}

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const ease = (t: number): number => t * t * (3 - 2 * t);

/** dBFS → 0…1 for everything that shows how loud the input is: −60 dBFS is silence, 0 dBFS full
 *  scale. */
export function levelFraction(dbfs: number): number {
  return clamp01((dbfs + 60) / 60);
}

/** How fast a bar follows the voice, in ms: up at once, down slowly. */
export const ATTACK_MS = 50;
export const RELEASE_MS = 180;

/** A level fraction as the waveform draws it. Below about −52 dBFS counts as quiet, −12 dBFS is
 *  the top, and ordinary speech (−35 to −18) takes 0.37 to 0.83 of the height. */
export function loudness(level: number): number {
  return clamp01((level - 0.14) / 0.66) ** 1.15;
}

/** The history as a smooth strength that can be read at any moment: each step between two samples
 *  is followed exactly along its curve, so the result does not depend on the frame rate. */
export function follower(
  history: readonly LevelPoint[],
  attack: number = ATTACK_MS,
  release: number = RELEASE_MS,
): (time: number) => number {
  const step = (from: number, to: number, ms: number): number =>
    to + (from - to) * Math.exp(-ms / (to > from ? attack : release));
  const knots: { t: number; at: number; goal: number }[] = [];
  let last: { t: number; at: number; goal: number } | undefined;
  for (const point of history) {
    const goal = loudness(point.level);
    last = {
      t: point.t,
      at: last === undefined ? goal : step(last.at, last.goal, point.t - last.t),
      goal,
    };
    knots.push(last);
  }
  const first = knots[0];
  if (first === undefined) return () => 0;
  return (time) => {
    let lo = 0;
    let hi = knots.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((knots[mid] ?? first).t <= time) lo = mid;
      else hi = mid - 1;
    }
    const knot = knots[lo] ?? first;
    return time <= knot.t ? knot.at : step(knot.at, knot.goal, time - knot.t);
  };
}

/** The drawn strength at `now`, 0–1, for other displays of the same voice. */
export function intensity(history: readonly LevelPoint[], now: number): number {
  return follower(history)(now);
}
