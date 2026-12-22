// Whether the system asks for less motion (Android: 移除动画). What moves by itself stands still
// then: the talk button's rings and arc, the wave, a breathing lamp.
import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

const listeners = new Set<() => void>();
let reduced = false;
let system: { remove: () => void } | undefined;

function set(next: boolean) {
  if (next === reduced) return;
  reduced = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    system = AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    // Unknown reads as no wish; the event still says when that changes.
    void AccessibilityInfo.isReduceMotionEnabled().then(set, () => undefined);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) system?.remove();
  };
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => reduced);
}
