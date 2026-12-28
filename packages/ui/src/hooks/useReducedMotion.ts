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

/** How much may move: everything; nothing, though light may come and go (the system asks for less
 *  motion, as Windows Server does for speed); or nothing at all (减少动效 is on in the app). */
export type Motion = "full" | "fades" | "none";

function motion(): Motion {
  const own = document.documentElement.dataset.reduceMotion;
  if (own === "true") return "none";
  return own === "system" || systemPrefersReducedMotion(window) ? "fades" : "full";
}

export function useMotion(): Motion {
  return useSyncExternalStore(subscribe, motion, () => "full");
}

/** Whether to stand still: the system asks for less motion, or 减少动效 is on. tokens.css stops the
 *  animations by itself; this is for motion a component draws from live values. */
export function useReducedMotion(): boolean {
  return useMotion() !== "full";
}
