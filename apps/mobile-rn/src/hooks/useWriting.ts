// Writing to the core one thing at a time (docs/dictation.md §3.19): a button that saves waits for
// the core's answer, and a second press meanwhile, on it or on the button beside it, does nothing.
import { useCallback, useRef, useState } from "react";

/** `busy` names what is being written; `write` runs one write and gives back its result, or
 *  `undefined` when another one was still running and it did not start. */
export function useWriting<W extends string>() {
  const [busy, setBusy] = useState<W | undefined>(undefined);
  // Two presses may come before the first one is drawn: the state alone would let both through.
  const running = useRef(false);
  const write = useCallback(async <R>(what: W, run: () => Promise<R>): Promise<R | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(what);
    try {
      return await run();
    } finally {
      running.current = false;
      setBusy(undefined);
    }
  }, []);
  return { busy, write };
}
