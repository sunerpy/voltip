import { act, screen, waitFor } from "@testing-library/react";
import { MockBackend } from "./test/mock";

/** What the window starts with: no stored answers, its address, the element Vite mounts on. The
 *  browser preview's `?start=new` is a new install's first start. */
async function start(address: string) {
  window.localStorage.clear();
  window.history.replaceState(null, "", address);
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  const { root } = await import("./main");
  return root;
}

/** The guide's title and its list of steps, in the language of the test's browser or in Chinese. */
const GUIDE = /设置向导|Setup guide/;
const STEPS = /^(步骤|Steps)$/;

function stubSettingsWindow(invoke: (command: string) => Promise<unknown>) {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {
    metadata: { currentWindow: { label: "settings" } },
    transformCallback: () => 1,
    invoke,
  });
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", { unregisterListener: vi.fn() });
}

describe("the entry point", () => {
  // Windows 2026-12-28: creating a new WebView on every click took 661–677 ms
  // to ready. A prepared document must do no work on the user's data until asked.
  it.each(["pending", "throws", "rejects"])(
    "regression: a prepared settings document waits for its own request before subscribing or taking state (font load %s)",
    async (fontLoad) => {
      const backend = new MockBackend({ settingsWindow: true });
      // Even a slow import that outlives waitFor can receive the release in finally.
      let open: (place: string) => void = () => undefined;
      const waiting = new Promise<string>((resolve) => {
        open = resolve;
      });
      const request = vi.fn((_ticket: number) => waiting);
      const invoke = vi.fn(async (name: string, args?: { ticket: number }) => {
        switch (name) {
          case "settings_window_start":
            return request(args?.ticket ?? -1);
          case "core_state":
            return backend.peek();
          case "plugin:event|listen":
            return 1;
          case "desktop_startup":
            return backend.desktopStartup();
          case "overlay_movable":
            return true;
          default:
            return null;
        }
      });
      stubSettingsWindow(invoke);
      // WebKitGTK spent 200+ ms on the first text layout. Start local font loading
      // while waiting. A pending font must not hold up an actual request.
      const load = vi.fn(() => {
        if (fontLoad === "throws") throw new Error("unavailable");
        if (fontLoad === "rejects") return Promise.reject(new Error("unavailable"));
        return new Promise<FontFace[]>(() => undefined);
      });
      const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
      Object.defineProperty(document, "fonts", { configurable: true, value: { load } });
      const started = start("/#/settings-start/7");
      try {
        await waitFor(() => expect(request).toHaveBeenCalledWith(7), { timeout: 10_000 });
        expect(load).toHaveBeenCalledWith(
          expect.stringContaining("Noto Sans SC Variable"),
          expect.stringContaining("通用与外观"),
        );
        expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["settings_window_start"]);
        expect(document.getElementById("root")).toBeEmptyDOMElement();
        await act(async () => {
          open("general?focus=locale");
          await started;
        });
        expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain("plugin:window|close");
        await screen.findByTestId("general-pane");
        expect(document.querySelector('[data-setting="locale"]')).toHaveAttribute(
          "data-setting-shown",
        );
        expect(location.hash).toBe("#/settings-window/general");
        const calls = invoke.mock.calls.map(([cmd]) => cmd);
        expect(calls).toContain("plugin:event|listen");
        expect(calls).toContain("core_state");
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith("settings_window_ready", {}, undefined),
        );
      } finally {
        open("general");
        try {
          const root = await started;
          await act(async () => root.unmount());
        } finally {
          backend.destroy();
          if (fonts) Object.defineProperty(document, "fonts", fonts);
          else Reflect.deleteProperty(document, "fonts");
          vi.unstubAllGlobals();
        }
      }
    },
  );

  // The preload has no useful page until it receives the exact destination.
  it.each(["expired", "invalid subpage", "invalid ticket"])(
    "regression: a prepared settings document closes without showing a guessed page (%s)",
    async (failure) => {
      const invoke = vi.fn((name: string) => {
        if (name !== "settings_window_start") return Promise.resolve(null);
        if (failure === "expired") return Promise.reject(new Error("settings_window_stale"));
        return Promise.resolve("connect/missing?focus=service_port");
      });
      stubSettingsWindow(invoke);
      try {
        const invalid = failure === "invalid ticket";
        const root = await start(invalid ? "/#/settings-start/bad" : "/#/settings-start/7");
        try {
          expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
            ...(invalid ? [] : ["settings_window_start"]),
            "plugin:window|close",
          ]);
          expect(document.getElementById("root")).toBeEmptyDOMElement();
        } finally {
          await act(async () => root.unmount());
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("regression: an install that was used before opens the home page, not the setup guide", async () => {
    // Every interval the app starts, to check below that none outlives it.
    const started = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    const root = await start("/");
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByRole("list", { name: STEPS })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GUIDE })).not.toBeInTheDocument();
    // Regression (main CI, 2026-09-30): the app stayed mounted after the test, the home page's
    // level meter kept ticking, and a tick after the test environment was gone made React render
    // without a `window`. Unmounted here, the app leaves no interval running.
    act(() => root.unmount());
    const handles = started.mock.results.map((r) => r.value as unknown);
    const stopped = new Set(cleared.mock.calls.map(([handle]) => handle as unknown));
    expect(handles.length).toBeGreaterThan(0);
    expect(handles.filter((h) => !stopped.has(h))).toEqual([]);
    started.mockRestore();
    cleared.mockRestore();
  });

  it("a new install's first start opens the setup guide in the home page's place", async () => {
    const entries = window.history.length;
    const root = await start("/?start=new");
    expect(await screen.findByRole("heading", { name: GUIDE })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: STEPS })).toBeInTheDocument();
    expect(screen.queryByTestId("page-home")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/onboarding");
    // Going back from it leads nowhere: the home page left no entry behind it.
    expect(window.history.length).toBe(entries);
    act(() => root.unmount());
  });
});
