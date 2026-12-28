import type { DictationStatus, HomeAnswer, Settings } from "@voltip/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { filledColours, hueOf } from "../../test/canvas";
import { MockBackend } from "../../test/mock";
import { renderApp } from "../../test/render";

const ready = () =>
  waitFor(() => {
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^可以开始听写/);
  });

async function home(settings: Partial<Settings> = {}) {
  const backend = new MockBackend({ now: () => Date.now(), settings });
  renderApp({ backend });
  await ready();
  const take = (status: Partial<DictationStatus>) => {
    act(() => {
      backend.publish({
        type: "dictation",
        session: 7,
        kind: "dictation",
        source: "microphone",
        phase: {
          phase: "listening",
          started_at: Date.now(),
          ready: true,
          locked: false,
        },
        ...status,
      });
    });
  };
  return { backend, take };
}

const CODE = { id: "code", name: "Visual Studio Code" };

describe("where the home page says a take goes", () => {
  it("names the application in front, by its identifier when it has no name", async () => {
    const { take } = await home();
    take({ context: { app: CODE } });
    expect(screen.getByTestId("home-live-app")).toHaveTextContent(/^写入 Visual Studio Code$/);
    take({ context: { app: { id: "code.exe", name: "" } } });
    expect(screen.getByTestId("home-live-app")).toHaveTextContent(/^写入 code\.exe$/);
  });

  // The page said that the question goes into the application in front, where nothing is written.
  it("regression: a question is about the selected text, or about nothing, and names no application", async () => {
    const { take } = await home();
    take({ kind: "ask", has_selection: true, context: { app: CODE } });
    expect(screen.getByTestId("home-live-app")).toHaveTextContent(/^可修改或询问选中的文字$/);
    take({ kind: "ask", context: { app: CODE } });
    expect(screen.queryByTestId("home-live-app")).toBeNull();
  });

  it("says the clipboard where nothing is pasted", async () => {
    const { backend, take } = await home();
    act(() => {
      backend.publish({ type: "engines", ...backend.peek().engines, inject: "clipboard_only" });
    });
    take({ context: { app: CODE } });
    expect(screen.getByTestId("home-live-app")).toHaveTextContent(/^复制到剪贴板$/);
  });
});

describe("the words of a take on the home page", () => {
  const text = () => screen.getByTestId("home-live-text");
  const live = (streaming: boolean) => ({
    committed: [{ text: "你好", start_ms: 0, end_ms: 500 }],
    current: "世界",
    injected: 0,
    switched: false,
    streaming,
    source: "cloud" as const,
  });
  const listening = (streaming: boolean): Partial<DictationStatus> => ({
    phase: { phase: "listening", started_at: 1, ready: true, locked: false, live: live(streaming) },
  });
  const done = {
    phase: "done",
    text: "你好，世界。",
    raw_text: "你好，世界",
    chars: 6,
    via: "paste",
    refined: true,
    duration_ms: 1200,
    asr_ms: 300,
    mode: "whole_take",
  } as const;

  // They had the final text's colour from the release on, while the speech was still recognised.
  it("regression: are grey while they are the preview's, then the take's own in the colour of the text", async () => {
    const { take } = await home();
    take(listening(false));
    expect(text().textContent).toBe("你好世界");
    expect(text().firstElementChild).toHaveClass("text-fg-muted");
    for (const [stage, preview, colour] of [
      ["transcribing", "你好 世界", "text-fg-muted"],
      ["refining", "你好，世界", "text-fg"],
      ["inserting", "你好，世界。", "text-fg"],
    ] as const) {
      take({
        phase: { phase: "processing", stage, started_at: 1, stage_started_at: 2, preview },
      });
      expect(text().textContent).toBe(preview);
      expect(text().firstElementChild).toHaveClass(colour);
    }
    // A closed sentence of a streaming take is its text already.
    take({ session: 8, ...listening(true) });
    expect(text().firstElementChild).toHaveClass("text-fg");
  });

  // The final text was there for 0.16 s: the card went back to its title as the take ended.
  it("regression: the text that went in stays until the take is dismissed", async () => {
    const { take } = await home();
    take(listening(false));
    take({ phase: done });
    expect(text().textContent).toBe("你好，世界。");
    expect(text().firstElementChild).toHaveClass("text-fg");
    expect(screen.getByTestId("home-phase")).toHaveTextContent(/^已写入 6 字/);
    expect(screen.queryByTestId("home-cancel")).toBeNull();
    expect(screen.queryByTestId("home-finish")).toBeNull();
    take({ phase: { phase: "idle" } });
    expect(screen.queryByTestId("home-live")).toBeNull();
    // Not without words of its own on the card, and not where the text did not arrive.
    take({ session: 8, phase: done });
    expect(screen.queryByTestId("home-live")).toBeNull();
    take({ session: 9, ...listening(false) });
    take({ session: 9, phase: { ...done, check: "not_written" } });
    expect(screen.queryByTestId("home-live")).toBeNull();
    // Copied because another window had come to the front: it stays until it is dismissed, and
    // the card with its switches is not held back as long.
    take({ session: 10, ...listening(false) });
    take({ session: 10, phase: { ...done, via: "clipboard", clipboard_code: "target_changed" } });
    expect(screen.queryByTestId("home-live")).toBeNull();
    expect(screen.getByTestId("home-guide")).not.toHaveAttribute("inert");
  });
});

describe("the waveform on the home page", () => {
  it.each([
    ["dawn", "#e8653a"],
    ["mint", "#0a8fb8"],
    ["dusk", "#ff9a7e"],
    ["light", "#2583ff"],
  ] as const)("in %s has the colour talking has there", async (theme, talk) => {
    const { take } = await home({ theme, follow_system_theme: false });
    const colours = filledColours();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(680);
    take({});
    await waitFor(() => {
      expect(colours.size).toBeGreaterThan(0);
    });
    for (const colour of colours)
      expect(Math.abs(hueOf(colour) - hueOf(talk)), `${colour} beside ${talk}`).toBeLessThan(15);
  });
});

describe("how a command to Home Assistant ends on the home page", () => {
  const answered = (answer: Partial<HomeAnswer>): Partial<DictationStatus> => ({
    kind: "home",
    phase: {
      phase: "answered",
      text: "打开所有的灯",
      raw_text: "打开所有的灯",
      duration_ms: 1200,
      asr_ms: 300,
      answer: {
        kind: { type: "action_done" },
        speech: "已打开部分灯",
        success: [{ name: "客厅灯", kind: "entity" }],
        failed: [],
        continue_conversation: false,
        ...answer,
      },
    },
  });

  // Both had the green check of a command carried out in full.
  it("regression: done in part is an alert, and a question back is no check mark", async () => {
    const { take } = await home();
    take(answered({}));
    expect(screen.getByTestId("home-start")).toHaveAttribute("data-state", "done");
    take(answered({ failed: [{ name: "卧室灯", kind: "entity" }] }));
    expect(screen.getByTestId("home-start")).toHaveAttribute("data-state", "error");
    expect(screen.getByTestId("home-phase")).toHaveClass("text-fn-warn-text");
    expect(screen.getByTestId("home-phase")).toHaveTextContent("未成功：卧室灯");
    take(answered({ speech: "要调到多少度？", success: [], continue_conversation: true }));
    expect(screen.getByTestId("home-start")).toHaveAttribute("data-state", "idle");
    expect(screen.getByTestId("home-phase")).toHaveTextContent("要调到多少度？");
  });
});
