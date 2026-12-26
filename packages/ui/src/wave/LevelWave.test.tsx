import { MockBackend } from "@voltip/shared/mock";
import { act, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { BackendProvider } from "../backend/BackendProvider";
import { I18nProvider } from "../i18n/I18nProvider";
import { LevelHistory } from "./history";
import { LevelWave } from "./LevelWave";
import { lab, lch } from "./colour";
import { exampleMoment, useExampleLevels, useLevels } from "./useLevels";
import { EXAMPLE_LOUD_MS } from "./voice";

/** What the canvases drew: one entry for each time a canvas was cleared, with its bars. */
let frames: { width: number; bars: number }[] = [];
/** The colours it was drawn in. */
let colours = new Set<string>();

function fakeContext(canvas: HTMLCanvasElement) {
  return {
    fillStyle: "",
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: "",
    setTransform: () => undefined,
    getTransform: () => ({ a: 1 }),
    clearRect: () => {
      frames.push({ width: canvas.width, bars: 0 });
    },
    beginPath: () => undefined,
    rect: () => undefined,
    fill(this: { fillStyle: unknown }) {
      if (typeof this.fillStyle === "string") colours.add(this.fillStyle);
    },
    roundRect: () => {
      const last = frames.at(-1);
      if (last !== undefined) last.bars += 1;
    },
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
}

/** The next screen frame. */
function tick(ms = 16): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  frames = [];
  colours = new Set();
  visibility = "visible";
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return fakeContext(this) as unknown as null;
  });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.reduceMotion;
});

describe("LevelWave", () => {
  it("draws while the voice moves it, renders nothing for that, and stops once it is quiet", () => {
    const history = new LevelHistory();
    let renders = 0;
    function Probe({ children }: { children: ReactNode }) {
      renders += 1;
      return <>{children}</>;
    }
    render(
      <Probe>
        <LevelWave history={history} width={102} />
      </Probe>,
    );
    // The bars at rest, once.
    expect(frames).toEqual([{ width: 126, bars: 15 }]);
    expect(screen.getByRole("img", { name: "波形" })).toHaveStyle({ width: "102px" });
    tick(200);
    expect(frames).toHaveLength(1);
    history.push(0.7);
    tick(160);
    const moving = frames.length;
    expect(moving).toBeGreaterThan(8);
    // It goes on between two samples, and comes to rest after the voice.
    history.push(0);
    tick(4000);
    expect(frames.length).toBeGreaterThan(moving + 20);
    // The last of the colour fades below what a screen shows.
    history.push(0);
    tick(500);
    const rested = frames.length;
    history.push(0);
    tick(500);
    expect(frames).toHaveLength(rested);
    expect(renders).toBe(1);
  });

  // The card, the microphone and the waveform of a take have one colour in every theme.
  it("is drawn in the colour the theme gives what the take is for, also after another theme", () => {
    for (const [theme, mode, own] of [
      ["dawn", "talk", "#e8653a"],
      ["dawn", "ask", "#6876e0"],
      ["mint", "ask", "#4b9840"],
      ["warm", "translate", "#8e4882"],
      ["dusk", "talk", "#ff9a7e"],
      ["deepsea", "talk", "#3fc6de"],
      ["light", "ask", "#0dab92"],
    ] as const) {
      const history = new LevelHistory();
      // The theme changes while it is on screen.
      const { rerender, unmount } = render(
        <LevelWave history={history} width={102} theme="graphite" mode={mode} />,
      );
      colours = new Set();
      rerender(<LevelWave history={history} width={102} theme={theme} mode={mode} />);
      expect(colours.size, `${theme} ${mode}`).toBeGreaterThan(0);
      for (const colour of colours) {
        const turned = lch(lab(colour))[2] - lch(lab(own))[2];
        expect(
          Math.abs(((turned + 540) % 360) - 180),
          `${theme} ${mode}: ${colour} beside ${own}`,
        ).toBeLessThan(12);
      }
      unmount();
    }
  });

  it("draws nothing outside a recording, in a hidden window or out of sight", () => {
    const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(onChange: (entries: { isIntersecting: boolean }[]) => void) {
          seen.push(onChange);
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    const history = new LevelHistory();
    const view = render(<LevelWave history={history} width={102} active={false} />);
    history.push(0.7);
    tick(300);
    expect(frames).toHaveLength(1);

    view.rerender(<LevelWave history={history} width={102} />);
    tick(50);
    const recording = frames.length;
    expect(recording).toBeGreaterThan(2);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    history.push(0.6);
    tick(300);
    expect(frames.length).toBeLessThanOrEqual(recording + 1);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    history.push(0.8);
    tick(50);
    const back = frames.length;
    expect(back).toBeGreaterThan(recording + 2);

    seen.at(-1)?.([{ isIntersecting: false }]);
    history.push(0.3);
    tick(300);
    expect(frames.length).toBeLessThanOrEqual(back + 1);

    view.unmount();
    const gone = frames.length;
    history.push(0.8);
    tick(300);
    expect(frames).toHaveLength(gone);
  });

  it("shows the current height a few times a second with less motion, and never runs", () => {
    document.documentElement.dataset.reduceMotion = "true";
    const history = new LevelHistory();
    render(<LevelWave history={history} width={102} />);
    expect(frames).toHaveLength(1);
    for (let i = 0; i < 30; i++) {
      history.push(0.4 + (i % 7) / 14);
      tick(33);
    }
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.length).toBeLessThanOrEqual(6);
    tick(300);
    const settled = frames.length;
    tick(2000);
    expect(frames).toHaveLength(settled);
  });

  it("draws one moment of a voice as a picture, and nothing runs", () => {
    const { history, moment } = exampleMoment();
    expect(Math.max(...history.points.map((p) => p.level))).toBeGreaterThan(0.6);
    render(<LevelWave history={history} moment={moment} width={102} />);
    expect(frames).toEqual([{ width: 126, bars: 15 }]);
    history.push(0.2, moment + 40);
    tick(2000);
    expect(frames).toHaveLength(1);
  });

  it("fills its parent when it has no width, follows its size, and can go without a name", () => {
    let resized: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(onChange: () => void) {
          resized = onChange;
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    let wide = 0;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => wide);
    const history = new LevelHistory();
    render(<LevelWave history={history} height={48} wave="mode" label={null} />);
    expect(screen.queryByRole("img")).toBeNull();
    // No width yet: nothing to draw.
    expect(frames).toHaveLength(0);
    wide = 580;
    resized?.();
    expect(frames).toEqual([{ width: 604, bars: 73 }]);
    window.dispatchEvent(new Event("resize"));
    expect(frames).toHaveLength(2);
  });

  // Resizing 设置 at one density used to repaint every fixed-size waveform, even off screen:
  // 45 resize events produced 630 extra tile draws in the 2026-12-26 browser trace.
  it("regression: a fixed picture only repaints on resize if the screen density changed", () => {
    vi.stubGlobal("devicePixelRatio", 1);
    render(<LevelWave history={new LevelHistory()} moment={0} width={92} />);
    window.dispatchEvent(new Event("resize"));
    expect(frames.map((frame) => frame.width)).toEqual([116]);
    vi.stubGlobal("devicePixelRatio", 2);
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    expect(frames.map((frame) => frame.width)).toEqual([116, 232]);
  });

  it("draws at the screen's density, and stands still without a canvas to draw on", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    render(<LevelWave history={new LevelHistory()} width={102} />);
    expect(frames[0]?.width).toBe(252);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    render(<LevelWave history={new LevelHistory()} width={102} />);
    expect(frames).toHaveLength(1);
  });
});

describe("the levels a waveform draws", () => {
  const wrapper = (backend: MockBackend) =>
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <I18nProvider locale="zh-CN">
          <BackendProvider backend={backend}>{children}</BackendProvider>
        </I18nProvider>
      );
    };

  it("useLevels follows the take that records while active and forgets it afterwards", async () => {
    vi.useRealTimers();
    const backend = new MockBackend();
    const microphone = vi.spyOn(backend, "meter");
    await backend.invoke("dictation_start");
    const view = renderHook(({ active }) => useLevels(active), {
      wrapper: wrapper(backend),
      initialProps: { active: false },
    });
    const history = view.result.current;
    expect(backend.activeMeters()).toBe(0);
    view.rerender({ active: true });
    await vi.waitFor(() => {
      expect(history.points.length).toBeGreaterThan(1);
    });
    expect(view.result.current).toBe(history);
    view.rerender({ active: false });
    await vi.waitFor(() => {
      expect(backend.activeMeters()).toBe(0);
    });
    expect(history.points).toHaveLength(0);
    // It listens to the recorder; a meter of its own could open the microphone.
    expect(microphone).not.toHaveBeenCalled();
    await backend.invoke("dictation_cancel");
  });

  it("useLevels stays quiet when the levels cannot be had", async () => {
    vi.useRealTimers();
    const backend = new MockBackend();
    vi.spyOn(backend, "takeLevels").mockRejectedValue(new Error("no input"));
    const view = renderHook(() => useLevels(true), { wrapper: wrapper(backend) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.result.current.points).toHaveLength(0);
  });

  it("useExampleLevels talks while active and is quiet otherwise", () => {
    const view = renderHook(({ active }) => useExampleLevels(active, 6000), {
      initialProps: { active: true },
    });
    const history = view.result.current;
    const before = history.points.length;
    // It begins in the middle of a phrase.
    expect(before).toBeGreaterThan(30);
    expect(Math.max(...history.points.map((p) => p.level))).toBeGreaterThan(0.6);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(history.points.at(-1)?.t ?? 0).toBeGreaterThan((history.points[0]?.t ?? 0) + 2000);
    view.rerender({ active: false });
    expect(history.points).toHaveLength(0);
  });

  it("useExampleLevels holds one loudness with less motion", () => {
    document.documentElement.dataset.reduceMotion = "true";
    const { result } = renderHook(() => useExampleLevels(true));
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    const { points } = result.current;
    expect(new Set(points.slice(-20).map((p) => p.level)).size).toBe(1);
    expect(points.at(-1)?.level).toBe(exampleMoment(EXAMPLE_LOUD_MS).history.points.at(-1)?.level);
    // Said again often enough that the voice does not read as over.
    expect(performance.now() - (points.at(-1)?.t ?? 0)).toBeLessThanOrEqual(100);
  });
});
