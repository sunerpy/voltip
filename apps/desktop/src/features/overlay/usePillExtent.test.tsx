import type { OverlayArea, OverlayExtent, OverlayPlacement, OverlayPosition } from "@voltip/shared";
import { act, render, screen } from "@testing-library/react";
import { MockBackend } from "../../test/mock";
import { BOXED_HEIGHT, type ExtentSource, usePillExtent } from "./usePillExtent";

/** What jsdom does not lay out: the pill's height, its text's, and where its surfaces are. */
const layout = { pill: 0, text: 0, shown: 0, rects: [] as DOMRect[] };

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return new DOMRect(x, y, width, height);
}

function Page({
  backend,
  source,
  placement = "bottom",
  position,
  boxed = true,
  pill,
}: {
  backend: MockBackend;
  source: ExtentSource;
  placement?: OverlayPlacement;
  position?: OverlayPosition;
  boxed?: boolean;
  /** Nothing, the capsule alone, a box with it, or a box whose text scrolls. */
  pill?: "capsule" | "box" | "text";
}) {
  const extent = usePillExtent(backend, { placement, position, size: "medium", boxed }, source);
  return (
    <div
      ref={extent.frame}
      data-testid="frame"
      data-grows={extent.grows}
      data-short={extent.short ? "" : undefined}
      data-edge={extent.edge}>
      {pill !== undefined && (
        <div role="status">
          {pill !== "capsule" && (
            <div data-testid="pill-box" data-pill-surface="">
              {pill === "text" && <p data-pill-scroll="">text</p>}
            </div>
          )}
          <div data-pill-surface="">capsule</div>
        </div>
      )}
    </div>
  );
}

/** The shell's event, as the page hears it. */
function fakeSource() {
  let send: ((payload: unknown) => void) | undefined;
  const stop = vi.fn();
  const source: ExtentSource = {
    available: () => true,
    listen: (handler) => {
      send = handler;
      return Promise.resolve(stop);
    },
  };
  return {
    source,
    stop,
    tell: (extent: unknown) => {
      act(() => {
        send?.(extent);
      });
    },
  };
}

const settled = () => act(async () => Promise.resolve());

describe("usePillExtent (docs/dictation.md §39.10)", () => {
  beforeEach(() => {
    Object.assign(layout, { pill: 0, text: 0, shown: 0, rects: [] });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => layout.pill);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => layout.shown);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => layout.text);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const surfaces = [...document.querySelectorAll("[data-pill-surface]")];
      return layout.rects[surfaces.indexOf(this)] ?? rect(0, 0, 0, 0);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a hidden window already has the height the next take needs, and none to spare for a capsule alone", async () => {
    const backend = new MockBackend();
    const { source } = fakeSource();
    const view = render(<Page backend={backend} source={source} />);
    await settled();
    expect(backend.overlayResizes).toEqual([BOXED_HEIGHT]);
    expect(backend.overlayAreas).toBeUndefined();
    view.unmount();
    const bare = new MockBackend();
    render(<Page backend={bare} source={source} boxed={false} />);
    await settled();
    expect(bare.overlayResizes).toEqual([64]);
  });

  it("tells the shell where the pill is, once for every change of it", async () => {
    const backend = new MockBackend();
    const resize = vi.spyOn(backend, "overlayResize");
    const { source } = fakeSource();
    layout.pill = 160;
    layout.rects = [rect(20.4, 100.2, 440, 106.3), rect(136, 226, 208, 44)];
    const view = render(<Page backend={backend} source={source} pill="box" />);
    await settled();
    const areas: OverlayArea[] = [
      { x: 20, y: 100, width: 441, height: 107 },
      { x: 136, y: 226, width: 208, height: 44 },
    ];
    expect(resize.mock.calls).toEqual([[BOXED_HEIGHT, areas]]);
    // Rendered again as it was, as the clock does several times a second: nothing to tell.
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    await settled();
    expect(resize).toHaveBeenCalledTimes(1);
    // Another line of text: the box is another one, the window's height is not.
    layout.rects[0] = rect(20, 76, 440, 131);
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    await settled();
    expect(resize).toHaveBeenCalledTimes(2);
    expect(resize).toHaveBeenLastCalledWith(BOXED_HEIGHT, [
      { x: 20, y: 76, width: 440, height: 131 },
      areas[1],
    ]);
    // The window got its new height: everything in it is somewhere else.
    layout.rects = [rect(20, 96, 440, 131), rect(136, 236, 208, 44)];
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await settled();
    expect(resize).toHaveBeenCalledTimes(3);
  });

  it("grows for a long answer up to the window's limit, gives its text the room there is, and never shrinks while it shows", async () => {
    const backend = new MockBackend();
    const { source } = fakeSource();
    // 134 px around a text of 200: 134 + 200 + the edge and the shadow.
    Object.assign(layout, { pill: 334, shown: 200, text: 200 });
    const view = render(<Page backend={backend} source={source} pill="text" />);
    await settled();
    expect(backend.overlayResizes).toEqual([134 + 200 + 10 + 12]);
    layout.text = 900;
    view.rerender(<Page backend={backend} source={source} pill="text" />);
    await settled();
    expect(backend.overlayResizes.at(-1)).toBe(460);
    const frame = screen.getByTestId("frame");
    expect(frame.style.getPropertyValue("--pill-body")).toBe(`${460 - 134 - 10 - 12}px`);
    // The next take starts in the same window: it stays as tall as it is.
    Object.assign(layout, { pill: 90, shown: 0, text: 0 });
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    await settled();
    expect(backend.overlayResizes.at(-1)).toBe(460);
  });

  it("a larger text size in the system makes the page's pixels larger than the window's: the height and the places are the window's", async () => {
    vi.stubGlobal("innerWidth", 320);
    vi.stubGlobal("devicePixelRatio", 3);
    const backend = new MockBackend();
    const { source } = fakeSource();
    Object.assign(layout, { pill: 234, shown: 200, text: 200 });
    layout.rects = [rect(10, 20.5, 300, 170), rect(56, 200, 208, 44)];
    render(<Page backend={backend} source={source} pill="text" />);
    await settled();
    // 480 window pixels are 320 of the page's: 34 + 200 + 12 of them are half as many again.
    expect(backend.overlayResizes).toEqual([BOXED_HEIGHT * 1.5]);
    layout.text = 280;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await settled();
    expect(backend.overlayResizes.at(-1)).toBe(460);
    const frame = screen.getByTestId("frame");
    expect(frame.style.getPropertyValue("--pill-body")).toBe(
      `${Math.floor(460 / 1.5 - 34 - 12)}px`,
    );
    // The capsule is taller than what is left beside it in the window's edge.
    expect(frame).toHaveAttribute("data-edge", "0");
    expect(backend.overlayAreas).toEqual([
      { x: 30, y: 61, width: 900, height: 511 },
      { x: 168, y: 600, width: 624, height: 132 },
    ]);
  });

  it("follows the shell: the other side of the capsule, less room than asked for, and the height it goes back to when hidden", async () => {
    const backend = new MockBackend();
    const answers: OverlayExtent[] = [];
    vi.spyOn(backend, "overlayResize").mockImplementation((height) => {
      backend.overlayResizes.push(height);
      return Promise.resolve(answers.shift() ?? { height, grows: "up" });
    });
    const { source, tell, stop } = fakeSource();
    Object.assign(layout, { pill: 334, shown: 200, text: 200 });
    answers.push({ height: 300, grows: "down" });
    const view = render(<Page backend={backend} source={source} pill="text" />);
    const frame = screen.getByTestId("frame");
    expect(frame).toHaveAttribute("data-grows", "up");
    expect(frame).toHaveAttribute("data-short");
    expect(frame).toHaveAttribute("data-edge", "10");
    await settled();
    expect(frame).toHaveAttribute("data-grows", "down");
    expect(frame).not.toHaveAttribute("data-short");
    // 300 px of the 356 it needs: the text scrolls in what is left.
    expect(frame.style.getPropertyValue("--pill-body")).toBe(`${300 - 134 - 10 - 12}px`);
    expect(backend.overlayResizes).toEqual([356]);
    // Dropped where there is room again.
    tell({ height: 356, grows: "up" });
    expect(frame).toHaveAttribute("data-grows", "up");
    expect(backend.overlayResizes).toEqual([356]);
    // Not an extent: nothing changes.
    tell({ height: "tall" });
    tell(null);
    expect(frame).toHaveAttribute("data-grows", "up");
    // Gone and hidden: the shell takes the window back to the capsule, and the page asks for what
    // the next take needs.
    view.rerender(<Page backend={backend} source={source} />);
    await settled();
    expect(backend.overlayResizes).toEqual([356]);
    tell({ height: 64, grows: "up" });
    await settled();
    expect(backend.overlayResizes).toEqual([356, BOXED_HEIGHT]);
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  /** A shell whose window takes a while to reach the page: what it answers, and the viewport. */
  function slowWindow(viewport: number) {
    vi.stubGlobal("innerWidth", 480);
    vi.stubGlobal("innerHeight", viewport);
    const backend = new MockBackend();
    const answers: ((extent: OverlayExtent) => void)[] = [];
    vi.spyOn(backend, "overlayResize").mockImplementation((height) => {
      backend.overlayResizes.push(height);
      return new Promise((resolve) => {
        answers.push(resolve);
      });
    });
    return {
      backend,
      /** The shell answers the oldest request. */
      answer: (extent: OverlayExtent) =>
        act(async () => {
          answers.shift()?.(extent);
          await Promise.resolve();
        }),
      /** The page gets the window's new size. */
      resized: (height: number) => {
        vi.stubGlobal("innerHeight", height);
        act(() => {
          window.dispatchEvent(new Event("resize"));
        });
      },
    };
  }

  // The window comes up before the page has laid itself out for its height: the capsule was drawn
  // where a window of 64 px has it, seen at the top of one of 280 px, and then dropped to its end.
  it("regression: a take is not painted before its window has the height the shell promised", async () => {
    const { backend, answer, resized } = slowWindow(64);
    const { source, tell } = fakeSource();
    const view = render(<Page backend={backend} source={source} />);
    const frame = screen.getByTestId("frame");
    await answer({ height: 280, grows: "up" });
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    expect(frame).not.toBeVisible();
    resized(160);
    expect(frame).not.toBeVisible();
    // A pixel goes in the rounding of a scale.
    resized(279);
    expect(frame).toBeVisible();
    // Hidden again, and the next take comes before the page's request was answered: the window is
    // about to grow.
    view.rerender(<Page backend={backend} source={source} />);
    resized(64);
    tell({ height: 64, grows: "up" });
    expect(backend.overlayResizes.at(-1)).toBe(BOXED_HEIGHT);
    view.rerender(<Page backend={backend} source={source} pill="capsule" />);
    expect(frame).not.toBeVisible();
    // Everything the shell still owes an answer to.
    for (let n = 0; n < 4; n += 1) await answer({ height: 280, grows: "up" });
    expect(frame).not.toBeVisible();
    resized(280);
    expect(frame).toBeVisible();
  });

  it("regression: a take that starts as the window is being hidden waits for its height too", async () => {
    const { backend, answer, resized } = slowWindow(280);
    const { source, tell } = fakeSource();
    const view = render(<Page backend={backend} source={source} pill="box" />);
    const frame = screen.getByTestId("frame");
    await answer({ height: 280, grows: "up" });
    view.rerender(<Page backend={backend} source={source} />);
    // The page hears of the next take before it hears that the window went back to the capsule's
    // height with the last one.
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    expect(frame).toBeVisible();
    resized(64);
    tell({ height: 64, grows: "up" });
    expect(frame).not.toBeVisible();
    for (let n = 0; n < 4; n += 1) await answer({ height: 280, grows: "up" });
    expect(frame).not.toBeVisible();
    resized(280);
    expect(frame).toBeVisible();
    // Less room than asked for is no hide: what is on screen stays.
    resized(200);
    tell({ height: 200, grows: "up" });
    expect(frame).toBeVisible();
  });

  it("regression: a pill whose window has its height already is painted at once, and so is one that needs no more than the capsule's", async () => {
    const { backend, answer } = slowWindow(280);
    const { source } = fakeSource();
    const view = render(<Page backend={backend} source={source} />);
    await answer({ height: 280, grows: "up" });
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    expect(screen.getByTestId("frame")).toBeVisible();
    view.unmount();
    const bare = slowWindow(64);
    const alone = render(<Page backend={bare.backend} source={source} boxed={false} />);
    await bare.answer({ height: 64, grows: "up" });
    alone.rerender(<Page backend={bare.backend} source={source} boxed={false} pill="capsule" />);
    expect(screen.getByTestId("frame")).toBeVisible();
  });

  it("a window that never gets its height keeps the pill waiting for a moment only", async () => {
    vi.useFakeTimers();
    try {
      const { backend, answer } = slowWindow(64);
      const { source } = fakeSource();
      const view = render(<Page backend={backend} source={source} pill="box" />);
      const frame = screen.getByTestId("frame");
      expect(frame).not.toBeVisible();
      await answer({ height: 280, grows: "up" });
      act(() => {
        vi.advanceTimersByTime(290);
      });
      expect(frame).not.toBeVisible();
      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(frame).toBeVisible();
      // It has shown: nothing in this take hides it again.
      view.rerender(<Page backend={backend} source={source} pill="text" />);
      expect(frame).toBeVisible();
      // One that went before its time was up leaves nothing behind for the next.
      view.rerender(<Page backend={backend} source={source} />);
      view.rerender(<Page backend={backend} source={source} pill="box" />);
      expect(frame).not.toBeVisible();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      view.rerender(<Page backend={backend} source={source} />);
      expect(frame).toBeVisible();
      view.rerender(<Page backend={backend} source={source} pill="box" />);
      act(() => {
        vi.advanceTimersByTime(290);
      });
      expect(frame).not.toBeVisible();
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a window that grows while the pill is on screen, and the next take over the last one's notice, never hide it", async () => {
    const { backend, answer } = slowWindow(280);
    const { source } = fakeSource();
    const view = render(<Page backend={backend} source={source} />);
    await answer({ height: 280, grows: "up" });
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    await answer({ height: 280, grows: "up" });
    const frame = screen.getByTestId("frame");
    Object.assign(layout, { pill: 334, shown: 200, text: 900 });
    view.rerender(<Page backend={backend} source={source} pill="text" />);
    expect(backend.overlayResizes.at(-1)).toBe(460);
    expect(frame).toBeVisible();
    await answer({ height: 460, grows: "up" });
    expect(frame).toBeVisible();
    // The next take, in the same window.
    Object.assign(layout, { pill: 90, shown: 0, text: 0 });
    view.rerender(<Page backend={backend} source={source} pill="box" />);
    expect(frame).toBeVisible();
    expect(backend.overlayResizes.at(-1)).toBe(460);
  });

  // The side the capsule is on came with the first take after the choice: the page drew it at the
  // old side of its window, then at the new one.
  it("regression: another place chosen while nothing shows is asked for before the next take", async () => {
    const backend = new MockBackend();
    const { source } = fakeSource();
    const view = render(<Page backend={backend} source={source} />);
    await settled();
    expect(backend.overlayResizes).toEqual([BOXED_HEIGHT]);
    vi.spyOn(backend, "overlayResize").mockImplementation((height) => {
      backend.overlayResizes.push(height);
      return Promise.resolve({ height, grows: "down" });
    });
    view.rerender(<Page backend={backend} source={source} placement="top" />);
    await settled();
    expect(backend.overlayResizes).toEqual([BOXED_HEIGHT, BOXED_HEIGHT]);
    expect(screen.getByTestId("frame")).toHaveAttribute("data-grows", "down");
    // Dragged there before, and back to the setting's own place.
    const position = { x: 5_000, y: 0 };
    view.rerender(<Page backend={backend} source={source} placement="top" position={position} />);
    view.rerender(
      <Page backend={backend} source={source} placement="top" position={{ ...position }} />,
    );
    await settled();
    expect(backend.overlayResizes).toHaveLength(3);
  });

  it("starts on the side the setting says, and shows its box where no shell answers", async () => {
    const backend = new MockBackend();
    vi.spyOn(backend, "overlayResize").mockRejectedValue(new Error("no window"));
    const { source } = fakeSource();
    render(<Page backend={backend} source={source} placement="top" pill="box" />);
    const frame = screen.getByTestId("frame");
    expect(frame).toHaveAttribute("data-grows", "down");
    await settled();
    expect(frame).not.toHaveAttribute("data-short");
  });

  it("outside the app there is no event, and one that cannot be heard leaves the answers", async () => {
    const backend = new MockBackend();
    const listen = vi.fn(() => Promise.reject(new Error("no listener")));
    const off = render(
      <Page backend={backend} source={{ available: () => false, listen }} pill="box" />,
    );
    await settled();
    expect(listen).not.toHaveBeenCalled();
    off.unmount();
    render(<Page backend={backend} source={{ available: () => true, listen }} pill="box" />);
    await settled();
    expect(listen).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("frame")).not.toHaveAttribute("data-short");
  });
});
