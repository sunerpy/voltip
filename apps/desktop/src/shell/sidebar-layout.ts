import { useCallback, useState, useSyncExternalStore } from "react";

/** How the sidebar sits in the window (docs/frontend.md §3): expanded with labels, collapsed to an
 *  icon rail, or hidden, when a strip on the left edge brings it back as a floating preview.
 *  Two flags rather than one state, because they combine: a hidden sidebar remembers whether it
 *  comes back as the rail. Only `collapsed` survives a restart: a sidebar that opens hidden reads
 *  as a sidebar that is gone. */
export interface SidebarLayout {
  readonly collapsed: boolean;
  readonly hidden: boolean;
}

export const SIDEBAR_STORAGE_KEY = "voltip.sidebar";

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayout = { collapsed: false, hidden: false };

/** The layout stored in `storage`, `hidden` never restored. */
export function readSidebarLayout(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): SidebarLayout {
  try {
    const raw = storage?.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) return DEFAULT_SIDEBAR_LAYOUT;
    const parsed: unknown = JSON.parse(raw);
    const collapsed =
      typeof parsed === "object" &&
      parsed !== null &&
      "collapsed" in parsed &&
      parsed.collapsed === true;
    return { collapsed, hidden: false };
  } catch (_error) {
    return DEFAULT_SIDEBAR_LAYOUT;
  }
}

/** Store what may be restored: `collapsed` only. */
export function writeSidebarLayout(
  layout: SidebarLayout,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({ collapsed: layout.collapsed }));
  } catch (_error) {
    // A full or disabled storage keeps the layout for this session only.
  }
}

/** The window width, in px at the default 字号, below which an expanded sidebar would leave a page
 *  too narrow for its two columns (60 rem, `HOME_COLUMNS`), so it gives way first and shows as the
 *  rail: the columns, the page's margins and the expanded sidebar. */
export function narrowWindowWidth(fontSizePx: number): number {
  return Math.round(60 * fontSizePx) + 48 + 248;
}

/** The window height below which the home page with its full guide card runs past the window's lower
 *  edge, so the card has the smaller microphone and the cards stand closer. The page is the strip on
 *  top with the AI 润色 chip, the card, the statistics and the services with their gaps and margins:
 *  45 rem of the 字号 and 340 px that do not follow it. */
export function shortWindowHeight(fontSizePx: number): number {
  return Math.round(45 * fontSizePx) + 340;
}

function onResize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => {
    window.removeEventListener("resize", notify);
  };
}

/** Whether the window is narrower than `width` px, followed as it is resized. */
export function useNarrowWindow(width: number): boolean {
  return useSyncExternalStore(onResize, () => window.innerWidth < width);
}

/** Whether the window is lower than `height` px, followed as it is resized. */
export function useShortWindow(height: number): boolean {
  return useSyncExternalStore(onResize, () => window.innerHeight < height);
}

export interface SidebarLayoutControls {
  /** What is on screen: `collapsed` also in a narrow window, whatever the user chose for a wide
   *  one. */
  layout: SidebarLayout;
  toggleCollapsed: () => void;
  /** Hide the sidebar, or show it again. */
  toggleHidden: () => void;
  /** Show a hidden sidebar (the edge preview's pin, the title bar's button): never hides. */
  reveal: () => void;
}

/** The layout and its switches. In a `narrow` window the sidebar shows as the rail; opening it
 *  there holds until the window is wide again and is not stored, so the choice made for a wide
 *  window is still there when it comes back. */
export function useSidebarLayout(narrow = false, storage?: Storage): SidebarLayoutControls {
  const [layout, setLayout] = useState<SidebarLayout>(() => readSidebarLayout(storage));
  const [openedNarrow, setOpenedNarrow] = useState(false);
  if (!narrow && openedNarrow) setOpenedNarrow(false);
  const update = useCallback(
    (next: (prev: SidebarLayout) => SidebarLayout) => {
      setLayout((prev) => {
        const value = next(prev);
        writeSidebarLayout(value, storage);
        return value;
      });
    },
    [storage],
  );
  const toggleCollapsed = useCallback(() => {
    if (narrow) setOpenedNarrow((was) => !was);
    else update((prev) => ({ ...prev, collapsed: !prev.collapsed }));
  }, [narrow, update]);
  const toggleHidden = useCallback(() => {
    update((prev) => ({ ...prev, hidden: !prev.hidden }));
  }, [update]);
  const reveal = useCallback(() => {
    update((prev) => (prev.hidden ? { ...prev, hidden: false } : prev));
  }, [update]);
  const collapsed = narrow ? !openedNarrow : layout.collapsed;
  return { layout: { collapsed, hidden: layout.hidden }, toggleCollapsed, toggleHidden, reveal };
}
