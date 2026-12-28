// What a sheet that comes by itself must not cover (docs/mobile-rn.md §5): another sheet, a
// full-screen editor, a confirmation, a finger that holds the talk button. Each says so while it
// lasts; a sheet the user asked for never has to wait.
import { useEffect, useSyncExternalStore } from "react";

let holders = 0;
const listeners = new Set<() => void>();

function change(by: 1 | -1) {
  holders += by;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isOccupied = () => holders > 0;

/** The page is taken while `active`. */
export function useOccupies(active: boolean) {
  useEffect(() => {
    if (!active) return;
    change(1);
    return () => {
      change(-1);
    };
  }, [active]);
}

/** Whether anything has the page now. */
export function useOccupied(): boolean {
  return useSyncExternalStore(subscribe, isOccupied);
}
