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
  it("are the preview's, then what was recognised, then what is written, in the colour of the text", async () => {
    const { take } = await home();
    for (const [stage, preview] of [
      ["transcribing", "你好 世界"],
      ["refining", "你好，世界"],
      ["inserting", "你好，世界。"],
    ] as const) {
      take({
        phase: { phase: "processing", stage, started_at: 1, stage_started_at: 2, preview },
      });
      const text = screen.getByTestId("home-live-text");
      expect(text.textContent).toBe(preview);
      expect(text.firstElementChild).toHaveClass("text-fg");
    }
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
