import { useSyncExternalStore } from "react";
import { systemPrefersReducedMotion } from "../theme";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  const media = typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : undefined;
  media?.addEventListener?.("change", onChange);
  const root = new MutationObserver(onChange);
  root.observe(document.documentElement, { attributeFilter: ["data-reduce-motion"] });
  return () => {
    media?.removeEventListener?.("change", onChange);
    root.disconnect();
  };
}

function reduced(): boolean {
  return (
    document.documentElement.dataset.reduceMotion === "true" || systemPrefersReducedMotion(window)
  );
}

/** Whether to stand still: the system asks for less motion, or 减少动态效果 is on. tokens.css stops
 *  the animations by itself; this is for motion a component draws from live values. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, reduced, () => false);
}
