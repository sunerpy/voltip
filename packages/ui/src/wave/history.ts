import type { LevelPoint } from "./loudness";

/** How far back the waveform looks. */
export const HISTORY_MS = 3000;

/** The voice's recent loudness, each sample with the time it arrived. It lives outside React: a
 *  frame of the level meter changes it without rendering anything, and `LevelWave` draws from it. */
export class LevelHistory {
  readonly #points: LevelPoint[] = [];
  readonly #listeners = new Set<() => void>();

  /** Oldest first. The array stays the same object and changes in place. */
  get points(): readonly LevelPoint[] {
    return this.#points;
  }

  /** Adds one `levelFraction` value, on `performance.now()`'s clock unless `t` says otherwise. */
  push(level: number, t: number = performance.now()): void {
    this.#points.push({ t, level });
    // The last sample before the window stays: the curve starts from it.
    while (this.#points.length > 2 && (this.#points[1]?.t ?? t) < t - HISTORY_MS)
      this.#points.shift();
    this.#notify();
  }

  /** Forgets everything, as when the recorder closes. */
  clear(): void {
    if (this.#points.length === 0) return;
    this.#points.length = 0;
    this.#notify();
  }

  /** Calls `listener` after every change until the returned function is called. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }
}
