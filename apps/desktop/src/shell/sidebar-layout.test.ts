import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIDEBAR_LAYOUT,
  SIDEBAR_STORAGE_KEY,
  narrowWindowWidth,
  shortWindowHeight,
  readSidebarLayout,
  useNarrowWindow,
  useShortWindow,
  useSidebarLayout,
  writeSidebarLayout,
} from "./sidebar-layout";

function memory(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (key) => map.get(key) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("sidebar layout", () => {
  it("regression: a hidden sidebar never comes back hidden after a restart; collapsed does", () => {
    const storage = memory();
    writeSidebarLayout({ collapsed: true, hidden: true }, storage);
    expect(JSON.parse(storage.getItem(SIDEBAR_STORAGE_KEY) ?? "")).toEqual({ collapsed: true });
    expect(readSidebarLayout(storage)).toEqual({ collapsed: true, hidden: false });
    // Even a stored `hidden` from elsewhere is not read back.
    storage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({ collapsed: false, hidden: true }));
    expect(readSidebarLayout(storage)).toEqual(DEFAULT_SIDEBAR_LAYOUT);
  });

  it("falls back to the default on anything it cannot read", () => {
    expect(readSidebarLayout(memory())).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(readSidebarLayout(memory({ [SIDEBAR_STORAGE_KEY]: "{not json" }))).toEqual(
      DEFAULT_SIDEBAR_LAYOUT,
    );
    expect(readSidebarLayout(memory({ [SIDEBAR_STORAGE_KEY]: '"collapsed"' }))).toEqual(
      DEFAULT_SIDEBAR_LAYOUT,
    );
    expect(readSidebarLayout(memory({ [SIDEBAR_STORAGE_KEY]: '{"collapsed":"yes"}' }))).toEqual(
      DEFAULT_SIDEBAR_LAYOUT,
    );
    expect(readSidebarLayout(undefined)).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    const full: Pick<Storage, "setItem"> = {
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => {
      writeSidebarLayout({ collapsed: true, hidden: false }, full);
    }).not.toThrow();
  });

  it("collapse and hide are independent; reveal only ever shows", () => {
    const storage = memory();
    const { result } = renderHook(() => useSidebarLayout(false, storage));
    act(() => {
      result.current.toggleCollapsed();
    });
    act(() => {
      result.current.toggleHidden();
    });
    expect(result.current.layout).toEqual({ collapsed: true, hidden: true });
    act(() => {
      result.current.reveal();
    });
    expect(result.current.layout).toEqual({ collapsed: true, hidden: false });
    act(() => {
      result.current.reveal();
    });
    expect(result.current.layout).toEqual({ collapsed: true, hidden: false });
    act(() => {
      result.current.toggleCollapsed();
    });
    expect(result.current.layout).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(JSON.parse(storage.getItem(SIDEBAR_STORAGE_KEY) ?? "")).toEqual({ collapsed: false });
  });

  it("a narrow window shows the rail whatever was chosen; opening it there holds until the window is wide again and is not stored", () => {
    const storage = memory();
    const { result, rerender } = renderHook(
      ({ narrow }: { narrow: boolean }) => useSidebarLayout(narrow, storage),
      { initialProps: { narrow: false } },
    );
    expect(result.current.layout.collapsed).toBe(false);
    rerender({ narrow: true });
    expect(result.current.layout.collapsed).toBe(true);
    act(() => {
      result.current.toggleCollapsed();
    });
    expect(result.current.layout.collapsed).toBe(false);
    act(() => {
      result.current.toggleCollapsed();
    });
    expect(result.current.layout.collapsed).toBe(true);
    act(() => {
      result.current.toggleCollapsed();
    });
    // Nothing of this is the choice for a wide window.
    expect(storage.getItem(SIDEBAR_STORAGE_KEY)).toBeNull();
    rerender({ narrow: false });
    expect(result.current.layout.collapsed).toBe(false);
    rerender({ narrow: true });
    expect(result.current.layout.collapsed).toBe(true);
    // A rail chosen in a wide window is still one there.
    rerender({ narrow: false });
    act(() => {
      result.current.toggleCollapsed();
    });
    rerender({ narrow: true });
    act(() => {
      result.current.toggleCollapsed();
    });
    rerender({ narrow: false });
    expect(result.current.layout.collapsed).toBe(true);
    expect(JSON.parse(storage.getItem(SIDEBAR_STORAGE_KEY) ?? "")).toEqual({ collapsed: true });
  });

  it("the width it gives way at follows the 字号: the default window keeps the labels, 18 px needs more room", () => {
    expect(narrowWindowWidth(14)).toBeLessThanOrEqual(1152);
    expect(narrowWindowWidth(14)).toBeGreaterThan(1100);
    expect(narrowWindowWidth(18)).toBeGreaterThan(1152);
    expect(narrowWindowWidth(18)).toBeLessThanOrEqual(1440);
  });
});

describe("a low window", () => {
  it("is told by the window's own height, at one that follows the 字号", () => {
    // 1440 × 900 holds the whole home page with its lower guide card, 1920 × 1080 with the full one.
    expect(shortWindowHeight(14)).toBeGreaterThan(900);
    expect(shortWindowHeight(14)).toBeLessThanOrEqual(1000);
    expect(shortWindowHeight(18)).toBeGreaterThan(shortWindowHeight(14));
    // What the whole page takes with the full guide card, measured in the window at each 字号.
    for (const [fontSizePx, whole] of [
      [12, 873.1],
      [14, 958.6],
      [16, 1050],
    ] as const) {
      expect(shortWindowHeight(fontSizePx)).toBeGreaterThanOrEqual(whole);
      expect(shortWindowHeight(fontSizePx)).toBeLessThan(whole + 14);
    }
    const height = window.innerHeight;
    window.innerHeight = 924;
    const { result, unmount } = renderHook(() => useShortWindow(924));
    expect(result.current).toBe(false);
    act(() => {
      window.innerHeight = 923;
      window.dispatchEvent(new Event("resize"));
    });
    expect(result.current).toBe(true);
    unmount();
    window.innerHeight = height;
  });
});

describe("a narrow window", () => {
  it("is told by the window's own width, followed as it is resized", () => {
    window.innerWidth = 1136;
    const { result, unmount } = renderHook(() => useNarrowWindow(1136));
    expect(result.current).toBe(false);
    act(() => {
      window.innerWidth = 1135;
      window.dispatchEvent(new Event("resize"));
    });
    expect(result.current).toBe(true);
    unmount();
  });
});
