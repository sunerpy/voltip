import { useEffect, useState } from "react";
import { useBackend } from "../backend/BackendProvider";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { LevelHistory } from "./history";
import { levelFraction } from "./loudness";
import { EXAMPLE_LOUD_MS, exampleLevel } from "./voice";

/** The recent loudness of the take that records while `active`, from the recorder (about 30 frames a
 *  second), for `LevelWave`. A frame renders nothing: it changes the history, which draws itself.
 *  It follows whatever the take records, the microphone or the computer's sound, and opens no
 *  microphone itself; when it cannot be had the wave stays quiet, and the take's own state says why. */
export function useLevels(active: boolean): LevelHistory {
  const { backend } = useBackend();
  const [history] = useState(() => new LevelHistory());
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    let stop: (() => void) | undefined;
    backend
      .takeLevels((frame) => {
        if (alive) history.push(levelFraction(frame.rms_dbfs));
      })
      .then(
        (unsubscribe) => {
          if (alive) stop = unsubscribe;
          else unsubscribe();
        },
        () => undefined,
      );
    return () => {
      alive = false;
      stop?.();
      history.clear();
    };
  }, [backend, history, active]);
  return history;
}

const EXAMPLE_FRAME_MS = 1000 / 30;
/** How often the one loudness of a voice that stands still is said again: often enough that it does
 *  not count as over. */
const HELD_FRAME_MS = 100;
/** What was said before a preview begins, so that it starts in the middle of the talk. */
const BEFORE_MS = 1500;

function before(history: LevelHistory, from: number, started: number): void {
  for (let t = -BEFORE_MS; t < 0; t += EXAMPLE_FRAME_MS)
    history.push(exampleLevel(from + t), started + t);
}

/** An example voice for a preview, at the meter's own rate while `active`; quiet otherwise.
 *  `from` is where in the example it begins, and where it stays with less motion asked for. */
export function useExampleLevels(active: boolean, from = EXAMPLE_LOUD_MS): LevelHistory {
  const still = useReducedMotion();
  const [history] = useState(() => new LevelHistory());
  useEffect(() => {
    if (!active) return undefined;
    const started = performance.now();
    before(history, from, started);
    const push = (): void => {
      const now = performance.now();
      history.push(exampleLevel(still ? from : from + now - started), now);
    };
    push();
    const timer = setInterval(push, still ? HELD_FRAME_MS : EXAMPLE_FRAME_MS);
    return () => {
      clearInterval(timer);
      history.clear();
    };
  }, [history, active, from, still]);
  return history;
}

/** One moment of the example voice, for a waveform that stands still: what `LevelWave` takes as
 *  `history` and `moment`. A preview that starts to move from it goes on where it stood. */
export function exampleMoment(from = EXAMPLE_LOUD_MS): { history: LevelHistory; moment: number } {
  const history = new LevelHistory();
  before(history, from, BEFORE_MS);
  history.push(exampleLevel(from), BEFORE_MS);
  return { history, moment: BEFORE_MS };
}
