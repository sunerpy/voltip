import { renderHook, waitFor } from "@testing-library/react";
import { type SeenWindow, currentSeenWindow, useWindowSeen } from "./window-seen";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

const core = await import("@tauri-apps/api/core");
const tauriWindow = await import("@tauri-apps/api/window");

/** A window as the system knows it; `changed` is the event it sends. */
function harness(
  shown: { visible: boolean; minimized: boolean; focused?: boolean },
  overrides?: Partial<SeenWindow>,
) {
  const handlers: (() => void)[] = [];
  const unlisten = vi.fn();
  const listen = vi.fn((handler: () => void) => {
    handlers.push(handler);
    return Promise.resolve(unlisten);
  });
  const seen: SeenWindow = {
    isVisible: vi.fn(() => Promise.resolve(shown.visible)),
    isMinimized: vi.fn(() => Promise.resolve(shown.minimized)),
    isFocused: vi.fn(() => Promise.resolve(shown.focused ?? true)),
    onChanged: listen,
    ...overrides,
  };
  return {
    factory: () => seen,
    unlisten,
    changed: () => {
      for (const handler of handlers) handler();
    },
  };
}

const unseen = () => document.documentElement.hasAttribute("data-unseen");

describe("useWindowSeen", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-unseen");
  });

  // WebView2 tells the page of a window closed to the tray that it is visible
  // (scripts/webview-probe.mjs), so the resting microphone would go on breathing there.
  it("regression: the page of a window closed to the tray knows that nobody sees it", async () => {
    const shown = { visible: true, minimized: false };
    const win = harness(shown);
    renderHook(() => {
      useWindowSeen(win.factory);
    });
    expect(document.visibilityState).toBe("visible");
    shown.visible = false;
    win.changed();
    await waitFor(() => {
      expect(unseen()).toBe(true);
    });
    shown.visible = true;
    win.changed();
    await waitFor(() => {
      expect(unseen()).toBe(false);
    });
  });

  it("a minimized window and one started in the tray are not seen either", async () => {
    const shown = { visible: false, minimized: false };
    const win = harness(shown);
    renderHook(() => {
      useWindowSeen(win.factory);
    });
    await waitFor(() => {
      expect(unseen()).toBe(true);
    });
    shown.visible = true;
    win.changed();
    await waitFor(() => {
      expect(unseen()).toBe(false);
    });
    shown.minimized = true;
    win.changed();
    await waitFor(() => {
      expect(unseen()).toBe(true);
    });
  });

  it("an answer that comes late does not overrule the newer one", async () => {
    const answers: ((visible: boolean) => void)[] = [];
    const win = harness(
      { visible: true, minimized: false },
      { isVisible: () => new Promise<boolean>((resolve) => answers.push(resolve)) },
    );
    renderHook(() => {
      useWindowSeen(win.factory);
    });
    win.changed();
    expect(answers).toHaveLength(2);
    answers[1]?.(false);
    await waitFor(() => {
      expect(unseen()).toBe(true);
    });
    answers[0]?.(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(unseen()).toBe(true);
  });

  it("a window that cannot be asked counts as seen, and nothing is left behind on unmount", async () => {
    document.documentElement.setAttribute("data-unseen", "");
    const win = harness(
      { visible: false, minimized: false },
      { isVisible: () => Promise.reject(new Error("no permission")) },
    );
    const { unmount } = renderHook(() => {
      useWindowSeen(win.factory);
    });
    await waitFor(() => {
      expect(unseen()).toBe(false);
    });
    document.documentElement.setAttribute("data-unseen", "");
    unmount();
    expect(unseen()).toBe(false);
    expect(win.unlisten).toHaveBeenCalledOnce();
  });

  it("does nothing in a browser", () => {
    const { result, unmount } = renderHook(() => useWindowSeen());
    expect(unseen()).toBe(false);
    expect(result.current).toBe(true);
    unmount();
  });

  // docs/dictation.md §40: what comes unasked waits for a window the user has in front of them.
  it("says whether the window is in front: shown, not minimized and focused", async () => {
    const shown = { visible: false, minimized: false, focused: true };
    const win = harness(shown);
    const { result } = renderHook(() => useWindowSeen(win.factory));
    // The attribute is set at once, the answer once React has drawn it: both are waited for.
    await waitFor(() => {
      expect(unseen()).toBe(true);
      expect(result.current).toBe(false);
    });
    shown.visible = true;
    win.changed();
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    shown.focused = false;
    win.changed();
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
    // Another window in front is no reason to stop drawing this one.
    expect(unseen()).toBe(false);
    shown.focused = true;
    shown.minimized = true;
    win.changed();
    await waitFor(() => {
      expect(unseen()).toBe(true);
      expect(result.current).toBe(false);
    });
  });

  it("a window that cannot say whether it has the focus counts as in front", async () => {
    const shown = { visible: false, minimized: false };
    const win = harness(shown, {
      isFocused: () => Promise.reject(new Error("no permission")),
    });
    const { result } = renderHook(() => useWindowSeen(win.factory));
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
    shown.visible = true;
    win.changed();
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });
});

describe("currentSeenWindow", () => {
  // Closed from the taskbar's preview, a window that was not in front loses no focus and keeps its
  // size: neither event came, and the page went on drawing in the tray.
  it("regression: hears of a window that is closed or opened, and of its focus and size", async () => {
    vi.mocked(core.isTauri).mockReturnValue(true);
    const off = [vi.fn(), vi.fn(), vi.fn()];
    const on: Record<string, () => void> = {};
    vi.mocked(tauriWindow.getCurrentWindow).mockReturnValue({
      isVisible: () => Promise.resolve(true),
      isMinimized: () => Promise.resolve(false),
      isFocused: () => Promise.resolve(false),
      onFocusChanged: (handler: () => void) => {
        on["focus"] = handler;
        return Promise.resolve(off[0]);
      },
      onResized: (handler: () => void) => {
        on["resize"] = handler;
        return Promise.resolve(off[1]);
      },
      listen: (event: string, handler: () => void) => {
        on[event] = handler;
        return Promise.resolve(off[2]);
      },
    } as never);
    const seen = currentSeenWindow();
    if (seen === null) throw new Error("expected a window");
    await expect(seen.isVisible()).resolves.toBe(true);
    await expect(seen.isMinimized()).resolves.toBe(false);
    await expect(seen.isFocused()).resolves.toBe(false);
    const changed = vi.fn();
    const unlisten = await seen.onChanged(changed);
    on["focus"]?.();
    on["resize"]?.();
    on["voltip://window-seen"]?.();
    expect(changed).toHaveBeenCalledTimes(3);
    unlisten();
    for (const fn of off) expect(fn).toHaveBeenCalledOnce();
  });

  it("there is none in a browser, nor where the host is only half there", () => {
    vi.mocked(core.isTauri).mockReturnValue(false);
    expect(currentSeenWindow()).toBeNull();
    vi.mocked(core.isTauri).mockReturnValue(true);
    vi.mocked(tauriWindow.getCurrentWindow).mockImplementation(() => {
      throw new TypeError("no metadata");
    });
    expect(currentSeenWindow()).toBeNull();
  });
});
