import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MIC_BUTTON_STATES, MicButton } from "./MicButton";

const rings = () => [...document.querySelectorAll<HTMLElement>("[data-ring]")];
const ringSizes = () => rings().map((ring) => ring.style.transform);
const breathing = () => [...document.querySelectorAll<HTMLElement>('[class*="vt-ripple"]')];
const turning = () => document.querySelectorAll('[class*="vt-spin"]');

describe("MicButton", () => {
  afterEach(() => {
    delete document.documentElement.dataset["reduceMotion"];
  });

  it("names what pressing it does in each state, with a glyph for each outcome", () => {
    const names: string[] = [];
    const glyphs: (string | undefined)[] = [];
    for (const state of MIC_BUTTON_STATES) {
      const { unmount } = render(<MicButton state={state} />);
      const button = screen.getByRole("button");
      expect(button).toHaveAttribute("data-state", state);
      expect(button.getAttribute("aria-busy")).toBe(
        state === "transcribing" || state === "polishing" ? "true" : null,
      );
      names.push(button.getAttribute("aria-label") ?? "");
      glyphs.push(button.querySelector<SVGElement>("svg[data-icon]")?.dataset["icon"]);
      unmount();
    }
    expect(names).toEqual([
      "开始录音",
      "结束录音",
      "正在识别",
      "正在润色",
      "已完成，再次录音",
      "出错，重新录音",
    ]);
    expect(glyphs).toEqual(["mic", "mic", "mic", "sparkles", "check", "alert"]);
  });

  it("is a button for the mouse and the keyboard, in the size it is given", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(
      <MicButton state="idle" size={72} label="开始说话" className="extra" onClick={onClick} />,
    );
    const button = screen.getByRole("button", { name: "开始说话" });
    expect(button).toHaveStyle({ width: "72px", height: "72px" });
    expect(button.style.getPropertyValue("--mic")).toBe("72px");
    // The focus mark is the app's own outline, clear of the halo around the ball.
    expect(button).toHaveClass("extra", "focus-visible:outline-offset-[calc(var(--mic)*0.13)]");
    expect(button).not.toHaveClass("outline-none");
    await user.click(button);
    await user.tab({ shift: true });
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard("{Enter} ");
    expect(onClick).toHaveBeenCalledTimes(3);
    rerender(<MicButton state="idle" disabled onClick={onClick} />);
    await user.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(3);
  });

  /** How far out each ring is, as a part of the ball's diameter. */
  const scales = () => ringSizes().map((size) => Number(/scale\(([\d.]+)\)/.exec(size)?.[1]));

  // At full loudness the outermost ring was nearly twice as wide as the ball: on the home page it
  // left the card at the top and ran through the caption below.
  it("regression: the loudest rings stay close to the ball", () => {
    render(<MicButton state="recording" level={1} />);
    expect(Math.max(...scales())).toBeCloseTo(1.4);
    // They are still told apart.
    expect(new Set(scales()).size).toBe(3);
  });

  it("is drawn in the colour of what the take is for", () => {
    const { rerender } = render(<MicButton state="recording" />);
    const button = screen.getByRole("button");
    expect(button).toHaveClass("mic-talk");
    for (const mode of ["translate", "ask"] as const) {
      for (const state of ["recording", "transcribing", "polishing"] as const) {
        rerender(<MicButton state={state} mode={mode} />);
        expect(button, `${mode} ${state}`).toHaveClass(`mic-${mode}`);
      }
      // How it ended has a colour of its own.
      rerender(<MicButton state="done" mode={mode} />);
      expect(button).toHaveClass("mic-ok");
    }
    rerender(<MicButton state="polishing" />);
    expect(button).toHaveClass("mic-polish");
  });

  it("its rings follow the loudness while recording, and stay apart from the ball in a pause", () => {
    const { rerender } = render(<MicButton state="idle" level={0.8} />);
    expect(rings()).toHaveLength(0);
    rerender(<MicButton state="recording" level={0} />);
    const quiet = ringSizes();
    expect(quiet).toHaveLength(3);
    // The nearest one leaves a gap of a few pixels, the others more.
    const [near = 0, , far = 0] = scales();
    expect(near).toBeGreaterThan(1.05);
    expect(far).toBeGreaterThan(1.15);
    rerender(<MicButton state="recording" level={0.9} />);
    const loud = ringSizes();
    expect(loud).not.toEqual(quiet);
    // A level out of range is held to it.
    rerender(<MicButton state="recording" level={7} />);
    const clipped = ringSizes();
    rerender(<MicButton state="recording" level={1} />);
    expect(ringSizes()).toEqual(clipped);
  });

  // At rest nothing on the page said that the microphone waits for a click.
  it("breathes at rest: rings leave the ball one after the other, and nowhere else", () => {
    const { rerender } = render(<MicButton state="idle" />);
    expect(breathing()).toHaveLength(2);
    expect(new Set(breathing().map((ring) => ring.style.animationDelay)).size).toBe(2);
    for (const ring of breathing()) {
      // Behind the ball, for the eye only, and out of the way of the pointer.
      expect(ring).toHaveAttribute("aria-hidden");
      expect(ring).toHaveClass("mic-ripple", "pointer-events-none");
    }
    expect(document.querySelector(".mic-halo")?.className).toContain("vt-halo");
    for (const state of MIC_BUTTON_STATES.filter((id) => id !== "idle")) {
      rerender(<MicButton state={state} />);
      expect(breathing(), `breathing while ${state}`).toHaveLength(0);
      expect(document.querySelector('[class*="vt-halo"]'), `halo while ${state}`).toBeNull();
    }
    // One that cannot be pressed invites nobody.
    rerender(<MicButton state="idle" disabled />);
    expect(breathing()).toHaveLength(0);
    expect(document.querySelector('[class*="vt-halo"]')).toBeNull();
  });

  it("a ring of the resting ball goes no further than the room it is given, and only fades and grows", () => {
    const css = readFileSync(resolve(__dirname, "../tokens.css"), "utf8");
    for (const name of ["vt-ripple", "vt-halo"]) {
      const start = css.indexOf(`@keyframes ${name} {`);
      const frames = css.slice(start, css.indexOf("\n}", start));
      const sizes = [...frames.matchAll(/scale\(([\d.]+)\)/g)].map((m) => Number(m[1]));
      expect(sizes.length, `sizes of ${name}`).toBeGreaterThan(1);
      // As far as the loudest ring of a recording (`RINGS`).
      expect(Math.max(...sizes), `${name} at its widest`).toBeLessThanOrEqual(1.4);
      // The compositor's own work: nothing is laid out or painted for it.
      expect(
        new Set([...frames.matchAll(/([\w-]+):/g)].map((m) => m[1])),
        `what ${name} moves`,
      ).toEqual(new Set(["transform", "opacity"]));
    }
  });

  it("an arc turns while recognising and a band of colour while polishing", () => {
    const { rerender } = render(<MicButton state="transcribing" />);
    expect(turning()).toHaveLength(1);
    expect(document.querySelector("svg.mic-orbit circle")).not.toBeNull();
    rerender(<MicButton state="polishing" />);
    expect(turning()).toHaveLength(1);
    expect(document.querySelector(".mic-flow")).not.toBeNull();
    for (const state of ["idle", "recording", "done", "error"] as const) {
      rerender(<MicButton state={state} />);
      expect(turning(), `turning while ${state}`).toHaveLength(0);
    }
  });

  it("stands still with 减少动态效果, also when it is turned on while recording", async () => {
    const { rerender } = render(<MicButton state="recording" level={0.1} />);
    await act(async () => {
      document.documentElement.dataset["reduceMotion"] = "true";
      await Promise.resolve();
    });
    const still = ringSizes();
    expect(still).toHaveLength(3);
    rerender(<MicButton state="recording" level={1} />);
    expect(ringSizes()).toEqual(still);
    for (const ring of rings()) expect(ring).not.toHaveClass("transition-transform");
    rerender(<MicButton state="transcribing" />);
    expect(document.querySelector("svg.mic-orbit")).not.toBeNull();
    expect(turning()).toHaveLength(0);
    rerender(<MicButton state="polishing" />);
    expect(turning()).toHaveLength(0);
    rerender(<MicButton state="idle" />);
    expect(breathing()).toHaveLength(0);
    expect(document.querySelector(".mic-halo")).not.toBeNull();
    expect(document.querySelector('[class*="vt-halo"]')).toBeNull();
  });

  it("stands still when the system asks for less motion, and follows a change of it", () => {
    const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
    let matches = true;
    const listeners = new Set<() => void>();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        get matches() {
          return matches && query === "(prefers-reduced-motion: reduce)";
        },
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }),
    });
    try {
      const { unmount } = render(<MicButton state="transcribing" />);
      expect(turning()).toHaveLength(0);
      act(() => {
        matches = false;
        for (const listener of listeners) listener();
      });
      expect(turning()).toHaveLength(1);
      unmount();
      expect(listeners.size).toBe(0);
    } finally {
      if (original === undefined) delete (window as { matchMedia?: unknown }).matchMedia;
      else Object.defineProperty(window, "matchMedia", original);
    }
  });
});
