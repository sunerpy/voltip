import { useEffect, useState } from "react";
import { useBackend } from "../backend/BackendProvider";
import { LevelHistory } from "./history";
import { levelFraction } from "./loudness";
import { exampleLevel } from "./voice";

/** The input's recent loudness while `active`, from the native level meter (about 30 frames a
 *  second), for `LevelWave`. A frame renders nothing: it changes the history, which draws itself.
 *  Without `deviceId` it follows the default input; a meter that cannot start leaves it quiet, and
 *  the screen that owns the microphone says why. */
export function useLevels(active: boolean, deviceId?: string): LevelHistory {
  const { backend } = useBackend();
  const [history] = useState(() => new LevelHistory());
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    let stop: (() => void) | undefined;
    backend
      .meter(deviceId, (frame) => {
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
  }, [backend, history, active, deviceId]);
  return history;
}

const EXAMPLE_FRAME_MS = 1000 / 30;

/** An example voice for a preview, at the meter's own rate while `active`; quiet otherwise.
 *  `from` is where in the example it begins. */
export function useExampleLevels(active: boolean, from = 0): LevelHistory {
  const [history] = useState(() => new LevelHistory());
  useEffect(() => {
    if (!active) return undefined;
    const started = performance.now();
    // It begins in the middle of the talk, with what was said just before.
    for (let t = -1500; t < 0; t += EXAMPLE_FRAME_MS)
      history.push(exampleLevel(from + t), started + t);
    const push = (): void => {
      const now = performance.now();
      history.push(exampleLevel(from + now - started), now);
    };
    push();
    const timer = setInterval(push, EXAMPLE_FRAME_MS);
    return () => {
      clearInterval(timer);
      history.clear();
    };
  }, [history, active, from]);
  return history;
}
