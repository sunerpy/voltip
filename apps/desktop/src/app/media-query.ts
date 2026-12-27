import { useCallback, useMemo, useSyncExternalStore } from "react";

/** Read a preference synchronously and follow changes without waiting for another
 * core event. A webview with no media listener still supplies its initial value. */
export function useMediaQuery(query: string) {
  const media = useMemo(() => window.matchMedia?.(query), [query]);
  const subscribe = useCallback(
    (change: () => void) => {
      media?.addEventListener?.("change", change);
      return () => media?.removeEventListener?.("change", change);
    },
    [media],
  );
  return useSyncExternalStore(subscribe, () => media?.matches ?? false);
}
