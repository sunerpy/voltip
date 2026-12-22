import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OVERLAY_WAVES, type OverlayStyle, defaultOverlayStyle } from "@voltip/shared";
import { LevelHistory } from "../wave/history";
import { SETTLE } from "../wave/settle";
import { WAVE_BLEED } from "../wave/surface";
import { Pill, type PillProps } from "./Pill";

/** One picture of a canvas: how many bars it has, and its lines, in px of the window. */
interface Picture {
  bars: number;
  highest: number;
  lines: { x: number; y: number }[][];
  shown: number;
}
let pictures = new Map<HTMLCanvasElement, Picture[]>();

function context(canvas: HTMLCanvasElement) {
  let origin = { x: 0, y: 0 };
  let points: { x: number; y: number }[] = [];
  const last = () => pictures.get(canvas)?.at(-1);
  const ctx = {
    globalAlpha: 1,
    shadowBlur: 0,
    setTransform: (...m: number[]) => {
      const box = canvas.parentElement?.getBoundingClientRect();
      origin = {
        x: (box?.left ?? 0) - WAVE_BLEED + (m[4] ?? 0),
        y: (box?.top ?? 0) - WAVE_BLEED + (m[5] ?? 0),
      };
    },
    getTransform: () => ({ a: 1 }),
    clearRect: () => {
      pictures.set(canvas, [
        ...(pictures.get(canvas) ?? []),
        { bars: 0, highest: 0, lines: [], shown: 0 },
      ]);
    },
    beginPath: () => {
      points = [];
    },
    moveTo: (x: number, y: number) => points.push({ x: origin.x + x, y: origin.y + y }),
    lineTo: (x: number, y: number) => points.push({ x: origin.x + x, y: origin.y + y }),
    roundRect: (_x: number, _y: number, _w: number, h: number) => {
      const picture = last();
      if (picture === undefined) return;
      picture.bars += 1;
      picture.highest = Math.max(picture.highest, h);
    },
    fill: () => {
      const picture = last();
      if (picture !== undefined) picture.shown = Math.max(picture.shown, ctx.globalAlpha);
    },
    stroke: () => {
      const picture = last();
      picture?.lines.push(points);
      if (picture !== undefined) picture.shown = Math.max(picture.shown, ctx.globalAlpha);
    },
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  return ctx;
}

/** Where things are in the window: the capsule 208 px wide from 100, as the window lays it out. */
const PLACES: Readonly<Record<string, readonly [number, number, number, number]>> = {
  "settled-wave": [100, 40, 208, 44],
  "level-wave": [142, 47, 102, 30],
  "pill-flow": [138, 40, 130, 44],
  "pill-check": [118, 53, 18, 18],
};

const now = (testId = "settled-wave"): Picture => {
  const canvas = screen.getByTestId(testId).querySelector("canvas");
  const picture = canvas && pictures.get(canvas)?.at(-1);
  if (!picture) throw new Error(`nothing drawn on ${testId}`);
  return picture;
};
const count = (): number => [...pictures.values()].reduce((sum, drawn) => sum + drawn.length, 0);
const middle = (line: readonly { x: number }[] | undefined): number =>
  ((line?.[0]?.x ?? 0) + (line?.at(-1)?.x ?? 0)) / 2;

function pass(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function spoken(): LevelHistory {
  const history = new LevelHistory();
  for (let i = 0; i < 30; i++) history.push(0.7, performance.now() - 1000 + i * 33);
  return history;
}

const look = (more: Partial<OverlayStyle> = {}): OverlayStyle => ({
  ...defaultOverlayStyle(),
  layout: "minimal",
  ...more,
});

/** A take: it is recording, and each later step is `next`. */
function take(more: Partial<PillProps> = {}) {
  const history = spoken();
  const props = { look: look(), history, onCancel: () => undefined, onStop: () => undefined };
  const view = render(<Pill state="listening" {...props} {...more} />);
  pass(40);
  return {
    ...view,
    next: (step: PillProps) => {
      view.rerender(<Pill {...props} {...more} {...step} />);
    },
  };
}

let visibility: DocumentVisibilityState = "visible";
beforeEach(() => {
  pictures = new Map();
  visibility = "visible";
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "setTimeout",
      "clearTimeout",
    ],
  });
  vi.advanceTimersByTime(5000);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return context(this) as unknown as null;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const [x, y, width, height] = PLACES[this.dataset.testid ?? ""] ?? [0, 0, 0, 0];
    return new DOMRect(x, y, width, height);
  });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset.reduceMotion;
});

describe("the waveform after a recording", () => {
  it.each(OVERLAY_WAVES)(
    "%s falls into a line where it was, runs its light there, and ends as a check mark in the mark's place",
    (wave) => {
      const { next } = take({ look: look({ wave }) });
      const before = now("level-wave");
      next({ state: "processing", label: "正在识别…" });
      // It begins with the bars that were on screen, not with the line.
      pass(48);
      expect(now().highest).toBeGreaterThan(before.highest * 0.7);
      expect(now().lines).toHaveLength(0);
      pass(SETTLE.fall);
      expect(now().bars).toBe(0);
      const [line] = now().lines;
      expect(line).toHaveLength(2);
      expect(middle(line)).toBeCloseTo(203, 5);
      expect(line?.[0]?.y).toBe(62);
      const spots = Array.from({ length: 12 }, () => {
        pass(SETTLE.sweep / 12);
        return middle(now().lines.at(-1));
      });
      expect(Math.max(...spots) - Math.min(...spots)).toBeGreaterThan(40);

      next({ state: "inserted", label: "已插入 128 字" });
      // Said at once: the mark takes its shape while the words are there.
      expect(screen.getByRole("status")).toHaveTextContent("已插入 128 字");
      pass(SETTLE.check + 40);
      const { lines } = now();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toHaveLength(3);
      expect(middle(lines[0])).toBeCloseTo(127, 5);
      // At rest nothing is drawn any more.
      const rested = count();
      pass(3000);
      expect(count()).toBe(rested);
    },
  );

  it("changes neither the capsule nor what stands in it, and lies behind both", async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const cancel = vi.fn();
    const { rerender } = render(<Pill state="listening" look={look()} onCancel={cancel} />);
    const capsule = screen.getByTestId("pill-capsule");
    const box = capsule.getAttribute("style");
    rerender(<Pill state="processing" look={look()} onCancel={cancel} />);
    expect(screen.getByTestId("pill-capsule")).toBe(capsule);
    expect(capsule.getAttribute("style")).toBe(box);
    const drawn = screen.getByTestId("settled-wave");
    expect(drawn).toHaveAttribute("aria-hidden", "true");
    expect(drawn).toHaveClass("absolute", "pointer-events-none", "-z-10");
    expect(capsule).toHaveClass("isolate");
    await user.click(screen.getByRole("button", { name: "按 Esc 取消这次录音" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("fades where it is when the take is given up or fails, and is gone then", () => {
    for (const state of ["cancel-armed", "error"] as const) {
      const { next, unmount } = take();
      next({ state: "processing" });
      pass(600);
      next({ state });
      expect(now().shown).toBe(1);
      pass(SETTLE.fade / 2);
      expect(now().shown).toBeLessThan(0.8);
      expect(now().shown).toBeGreaterThan(0.1);
      expect(middle(now().lines[0])).toBeCloseTo(203, 5);
      pass(SETTLE.fade);
      expect(now()).toMatchObject({ bars: 0, lines: [] });
      const gone = count();
      pass(1000);
      expect(count()).toBe(gone);
      unmount();
    }
    // Given up while recording: the bars themselves fade.
    const { next } = take();
    next({ state: "cancel-armed" });
    pass(SETTLE.fade / 2);
    expect(now().bars).toBeGreaterThan(10);
    pass(SETTLE.fade);
    expect(now().bars).toBe(0);
  });

  it("goes from the bars to the line and to the check mark at once with less motion", () => {
    document.documentElement.dataset.reduceMotion = "true";
    const { next } = take();
    next({ state: "processing" });
    expect(now()).toMatchObject({ bars: 0, lines: [expect.objectContaining({ length: 2 })] });
    const line = count();
    pass(2000);
    expect(count()).toBe(line);
    next({ state: "inserted" });
    expect(now().lines).toEqual([expect.objectContaining({ length: 3 })]);
    const mark = count();
    pass(2000);
    expect(count()).toBe(mark);
  });

  it("has the line there already in a window that comes up while the speech is recognised", () => {
    render(<Pill state="processing" look={look()} />);
    expect(now().bars).toBe(0);
    expect(middle(now().lines[0])).toBeCloseTo(203, 5);
  });

  it("draws the plain check mark for a result whose take was not seen", () => {
    render(<Pill state="inserted" look={look()} />);
    expect(screen.queryByTestId("settled-wave")).toBeNull();
    expect(screen.queryByTestId("pill-check")).toBeNull();
    expect(screen.getByTestId("pill-capsule").querySelector("svg")).not.toBeNull();
  });

  it("starts anew with the next take, and with a take that is worked on again", () => {
    const { next } = take();
    next({ state: "processing" });
    pass(900);
    next({ state: "error" });
    pass(900);
    expect(now().lines).toEqual([]);
    // Recognised again after it failed: the line is back, without a voice before it.
    next({ state: "processing" });
    pass(16);
    expect(now().lines[0]).toHaveLength(2);
    next({ state: "inserted" });
    pass(900);
    expect(now().lines[0]).toHaveLength(3);
    next({ state: "listening" });
    expect(screen.queryByTestId("settled-wave")).toBeNull();
    pass(40);
    next({ state: "processing" });
    pass(48);
    expect(now().bars).toBeGreaterThan(10);
    expect(now().lines).toEqual([]);
    // The capsule at rest has nothing of it left.
    next({ state: "armed" });
    expect(screen.queryByTestId("settled-wave")).toBeNull();
  });

  it("follows its place when the words beside it change, and stops with its window", () => {
    const { next, unmount } = take({ look: look({ layout: "panel" }) });
    next({ state: "processing", preview: "你好" });
    pass(600);
    expect(middle(now().lines[0])).toBeCloseTo(203, 5);
    visibility = "hidden";
    pass(16);
    const hidden = count();
    pass(1000);
    expect(count()).toBe(hidden);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("resize"));
    pass(100);
    expect(count()).toBeGreaterThan(hidden + 3);
    unmount();
    const gone = count();
    pass(1000);
    expect(count()).toBe(gone);
  });
});
