import { MESSAGES } from "@voltip/shared";
import { MockBackend } from "../test/mock";
import { startPreparedSettings } from "./settings-window";

// Windows WebView2, 2026-12-28: 3 font files still loaded after opening. The first two
// synchronous layout reads took 262 ms together (median of 8 prepared settings windows).
describe("preparing the settings window's text", () => {
  const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
  const home = window.location.href;

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (fonts) Object.defineProperty(document, "fonts", fonts);
    else Reflect.deleteProperty(document, "fonts");
    window.history.replaceState(null, "", home);
    delete document.documentElement.dataset.settingsPlatform;
  });

  function prepare(agent = "Windows NT 10.0") {
    const backend = new MockBackend();
    vi.useFakeTimers();
    vi.stubGlobal("isTauri", true);
    vi.stubGlobal("__TAURI_INTERNALS__", {
      metadata: { currentWindow: { label: "settings" } },
      invoke: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    window.history.replaceState(null, "", "/#/settings-start/12");
    let answer!: (place: string) => void;
    const pending = new Promise<string>((resolve) => {
      answer = resolve;
    });
    vi.spyOn(backend, "settingsWindowStart").mockReturnValue(pending);
    const load = vi.fn().mockResolvedValue([]);
    Object.defineProperty(document, "fonts", { configurable: true, value: { load } });
    const reads = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const started = startPreparedSettings(backend);
    return { backend, load, reads, started, answer };
  }

  it("regression: prepares the general section's font ranges and common text sizes before opening", async () => {
    const { backend, load, reads, started, answer } = prepare();
    try {
      await vi.runAllTimersAsync();
      const { appearance, windowTitle } = MESSAGES["zh-CN"].settings;
      const text = load.mock.calls[0]?.[1];
      expect(text).toContain(appearance.compact);
      expect(text).toContain(appearance.overlayStyle.layoutHelp.split);
      expect(reads.mock.calls.length).toBeGreaterThan(1);
      for (const node of reads.mock.contexts) {
        expect(node).toMatchObject({
          textContent: windowTitle,
          style: { visibility: "hidden" },
          isConnected: false,
        });
      }
      expect(document.body).toBeEmptyDOMElement();
    } finally {
      answer("general");
      await started;
      backend.destroy();
    }
  });

  it.each(["general", "invalid/place"])(
    "regression: yields between text sizes and stops as soon as the shell answers (%s)",
    async (place) => {
      const { backend, reads, started, answer } = prepare();
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(reads).toHaveBeenCalledTimes(1);
        answer(place);
        expect(await started).toBe(place === "general");
        await vi.runAllTimersAsync();
        expect(reads).toHaveBeenCalledTimes(1);
        expect(document.body).toBeEmptyDOMElement();
      } finally {
        answer("general");
        await started;
        backend.destroy();
      }
    },
  );

  it.each(["Windows", "Linux"])(
    "an immediate open never waits for text layout on %s",
    async (agent) => {
      const { backend, reads, started, answer } = prepare(agent);
      try {
        answer("general");
        expect(await started).toBe(true);
        await vi.runAllTimersAsync();
        expect(reads).not.toHaveBeenCalled();
      } finally {
        backend.destroy();
      }
    },
  );

  it("keeps the requested page when WebView2 cannot measure a sample", async () => {
    const { backend, reads, started, answer } = prepare();
    try {
      reads.mockImplementationOnce(() => {
        throw new Error("layout unavailable");
      });
      await vi.runAllTimersAsync();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(document.body).toBeEmptyDOMElement();
      answer("general?focus=locale");
      expect(await started).toBe(true);
      expect(location.hash).toBe("#/settings-window/general?focus=locale");
    } finally {
      answer("general");
      await started;
      backend.destroy();
    }
  });
});
