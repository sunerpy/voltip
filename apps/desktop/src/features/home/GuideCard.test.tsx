import {
  MOCK_ASR_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_MIC_READY_MS,
  MOCK_REFINE_MS,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";
import { MockBackend } from "../../test/mock";

const caps = (id: string) =>
  [...screen.getByTestId(id).querySelectorAll("kbd")].map((cap) => cap.textContent);
const ready = () =>
  waitFor(() => {
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^可以开始听写/);
  });

/** Right Alt starts a take; the second key makes it a translation or a question. */
const LONE_KEY = {
  solo_key: "right_alt",
  translate_combo: "right_shift",
  ask_combo: "space",
} as const;

describe("the guide card", () => {
  it("shows the keys that work now in the title, under the microphone and on the three cards", async () => {
    const { backend } = renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    expect(caps("home-hotkey")).toEqual(["右 Alt"]);
    expect(caps("home-mic-caption")).toEqual(["右 Alt"]);
    expect(caps("home-mode-keys-talk")).toEqual(["右 Alt"]);
    expect(caps("home-mode-keys-translate")).toEqual(["右 Alt", "右 Shift"]);
    expect(caps("home-mode-keys-ask")).toEqual(["右 Alt", "空格"]);
    // The lone key stopped being heard: the chord is what starts a take, and the two others have
    // no key left.
    act(() => {
      backend.simulateSoloHook("hook");
    });
    await waitFor(() => {
      expect(caps("home-hotkey")).toEqual(["Ctrl", "Alt", "Space"]);
    });
    expect(screen.getByTestId("home-mode-keys-translate")).toHaveTextContent("未设置按键");
    expect(screen.getByTestId("home-mode-keys-ask")).toHaveTextContent("未设置按键");
  });

  it("without a key that works it says to click, and leads to the keys", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await ready();
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        error: "already registered by another application",
      });
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "点击麦克风开始说话" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("home-hotkey")).toBeNull();
    expect(screen.getByTestId("home-mic-caption")).toHaveTextContent("点击开始");
    // The shortcut is not among what is ready.
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^可以开始听写$/);
    await user.click(screen.getByRole("button", { name: "设置快捷键" }));
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeInTheDocument();
  });

  it("a card's key leads to where it is set, and the translation's language is switched in place", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: { settings: { ...LONE_KEY, translate_targets: ["en", "ja"], translate_target: "en" } },
    });
    await ready();
    await user.click(screen.getByTestId("home-translate-target"));
    await user.click(screen.getByRole("menuitemradio", { name: /日本語/ }));
    await waitFor(() => {
      expect(backend.peek().settings.translate_target).toBe("ja");
    });
    expect(screen.getByTestId("home-translate-target")).toHaveTextContent("日本語");
    await user.click(screen.getByRole("button", { name: "更改「提问」的按键 · 右 Alt + 空格" }));
    const settings = await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(settings.querySelector('[data-setting="ask_combo"]')).toContainElement(
        document.activeElement as HTMLElement | null,
      );
    });
  });

  it("without an AI service the translation and the question say so and lead to one", async () => {
    const user = userEvent.setup();
    renderApp({ mock: { builtinRefine: false } });
    await ready();
    for (const mode of ["translate", "ask"]) {
      const card = within(screen.getByTestId(`home-mode-${mode}`));
      expect(card.getByText("需要 AI 服务")).toBeInTheDocument();
      expect(card.getByRole("button", { name: "去设置" })).toBeInTheDocument();
    }
    expect(screen.queryByTestId("home-translate-target")).toBeNull();
    expect(screen.queryByTestId("home-mode-setup-talk")).toBeNull();
    await user.click(screen.getByTestId("home-mode-setup-ask"));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
  });

  it("a take stands in the title's place, which keeps its room, and lights its own card", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({
        backend: new MockBackend({ now: () => Date.now(), settings: { activation: "toggle" } }),
      });
      await ready();
      await user.click(screen.getByTestId("home-start"));
      const live = screen.getByTestId("home-live");
      const guide = screen.getByTestId("home-guide");
      // The take covers the title, which stays in the page, unseen and out of reach.
      expect(live).toHaveClass("absolute", "inset-0");
      expect(guide).toHaveClass("invisible");
      expect(guide).toHaveAttribute("inert");
      expect(within(live).getByTestId("home-live-source")).toHaveTextContent("麦克风");
      expect(screen.getByTestId("home-mode-talk")).toHaveAttribute("data-active", "true");
      expect(screen.getByTestId("home-mode-translate")).not.toHaveAttribute("data-active");
      // The button started it, so the button ends it.
      expect(screen.getByTestId("home-mic-caption")).toHaveTextContent("点一下结束");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 3000);
      });
      expect(within(live).getByTestId("home-phase")).toHaveTextContent(/00:0[23]$/);
      // 完成 names the key whose press does the same.
      const finish = within(live).getByTestId("home-finish");
      expect([...finish.querySelectorAll("kbd")].map((cap) => cap.textContent)).toEqual([
        "Ctrl",
        "Alt",
        "Space",
      ]);
      await user.click(finish);
      expect(backend.peek().dictation.phase.phase).toBe("processing");
      // Nothing left to cancel or to finish; the text heard so far stays.
      expect(within(live).queryByTestId("home-cancel")).toBeNull();
      expect(within(live).queryByTestId("home-finish")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
      });
      // Done: the guide is back, with how it ended until the core is idle again.
      expect(screen.queryByTestId("home-live")).toBeNull();
      expect(guide).not.toHaveAttribute("inert");
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/^已插入/);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/^再按一下结束/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the words as they come where the engine previews them, and says how the held key ends the take", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        builtIn: { asr: { model: "Qwen3-ASR-1.7B", key: true, preview: true } },
        foregroundApp: { id: "code", name: "VS Code" },
      });
      renderApp({ backend });
      await ready();
      await act(async () => {
        await backend.invoke("hotkey_edge", {
          pressed: true,
          source: "hotkey",
          purpose: "dictation",
        });
      });
      const text = screen.getByTestId("home-live-text");
      expect(text).toHaveTextContent("正在打开麦克风…");
      expect(screen.getByTestId("home-live-app")).toHaveTextContent("写到 VS Code");
      expect(screen.getByTestId("home-mic-caption")).toHaveTextContent("松开结束");
      // Held, a press finishes nothing: 完成 names no key.
      expect(screen.getByTestId("home-finish").querySelector("kbd")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 100);
      });
      expect(text).toHaveTextContent("请说话，文字会实时显示在这里。");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      const live = backend.peek().dictation.phase;
      if (live.phase !== "listening" || live.live === undefined) throw new Error("no live words");
      expect(text).toHaveTextContent(live.live.committed[0]?.text ?? live.live.current);
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
