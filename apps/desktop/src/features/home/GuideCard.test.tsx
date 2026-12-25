import { defaultOverlayStyle, defaultRecordingSettings } from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_METER_INTERVAL_MS,
  MOCK_MIC_READY_MS,
  MOCK_REFINE_MS,
  MOCK_STREAMING_MODEL_ID,
  desktopIdentity,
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

/** Right Alt starts a take; the second key makes it a translation or one for the assistant. */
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
    // Theirs are set, and shown as such, beside the words that say they do not work now.
    expect(caps("home-mode-keys-translate")).toEqual(["右 Alt", "右 Shift"]);
    expect(screen.getByTestId("home-mode-keys-translate")).toHaveTextContent(/未能生效$/);
    expect(caps("home-mode-keys-ask")).toEqual(["右 Alt", "空格"]);
    expect(screen.getByTestId("home-mode-keys-ask")).toHaveTextContent(/未能生效$/);
  });

  // A Mac after an update, before the Accessibility permission was given again: the settings held
  // the new keys, and the page said 未设置按键 for the translation and the assistant, as if the
  // update had not given them any.
  it("regression: names the keys that wait for the Mac's permission instead of saying that none is set", async () => {
    const { backend } = renderApp({
      mock: {
        identity: { ...desktopIdentity(), platform: "macos" },
        settings: { ...LONE_KEY, translate_selection_combo: "period" },
        permissions: { platform: "macos", accessibility: "denied", microphone: "granted" },
      },
    });
    await screen.findByTestId("permission-notice");
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        solo_registered: undefined,
        solo_error: "右 Option 无法单独触发",
      });
    });
    await waitFor(() => {
      expect(caps("home-mode-keys-talk")).toEqual(["Ctrl", "Alt", "Space"]);
    });
    const waits: readonly (readonly [string, readonly string[]])[] = [
      ["home-other-keys", ["右 Option"]],
      ["home-mode-keys-translate", ["右 Option", "右 Shift"]],
      ["home-mode-keys-translate-selection", ["右 Option", "句号"]],
      ["home-mode-keys-ask", ["右 Option", "空格"]],
    ];
    for (const [id, set] of waits) {
      expect(caps(id)).toEqual(set);
      expect(screen.getByTestId(id)).toHaveTextContent(/待授权$/);
    }
    expect(screen.getByTestId("home-hero")).not.toHaveTextContent("未设置按键");
    // The notice says what the permission is for, the key included.
    expect(screen.getByTestId("permission-notice")).toHaveTextContent(
      /^Voltip 需要「辅助功能」权限，才能响应 右 Option 单键，并把识别结果写入其他应用。/,
    );
  });

  it("regression: the key of the sentence, the microphone and the three cards take the theme's colours", async () => {
    // 明亮 and 澄空 showed the same cards, and every theme a blue key: their colours stood in the
    // classes. Now each part names a role, and the theme says what it looks like (tokens.css).
    renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    const [key] = screen.getByTestId("home-hotkey").getElementsByTagName("kbd");
    expect(key).toHaveClass("text-accent-text");
    expect(key?.className).not.toContain("fn-talk");
    // `mic-talk` takes the accent while it rests.
    expect(screen.getByTestId("home-start")).toHaveClass("mic-talk");
    expect(screen.getByTestId("home-start")).toHaveAttribute("data-state", "idle");
    for (const mode of ["talk", "translate", "ask"]) {
      expect(screen.getByTestId(`home-mode-${mode}`)).toHaveClass("mode-card", `mode-${mode}`);
      const second = screen.getByTestId(`home-mode-more-${mode}`);
      expect(second).toHaveClass("mode-rule");
      expect(second.className).not.toMatch(/border-fn-/);
    }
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
    await user.click(screen.getByRole("button", { name: "更改「AI 助手」的按键 · 右 Alt + 空格" }));
    const settings = await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(settings.querySelector('[data-setting="ask_combo"]')).toContainElement(
        document.activeElement as HTMLElement | null,
      );
    });
  });

  it("regression: the key of a shortcut leads to the shortcut, not to a second key that cannot join", async () => {
    // Linux with X11: the lone key is heard, no second key joins it, and the two other functions
    // have shortcuts of their own. Their cards led to the second key's row, which is disabled there.
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: { settings: { solo_key: "right_alt", ask_hotkey: "Ctrl+Alt+Q" } },
    });
    await ready();
    act(() => {
      const { hotkey } = backend.peek();
      if (hotkey.capabilities === undefined) throw new Error("the desktop reports its keys");
      backend.publish({
        type: "hotkey",
        ...hotkey,
        capabilities: { ...hotkey.capabilities, solo_combos: [] },
      });
    });
    await user.click(
      screen.getByRole("button", { name: "更改「AI 助手」的按键 · Ctrl + Alt + Q" }),
    );
    const settings = await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(settings.querySelector('[data-setting="ask_hotkey"]')).toContainElement(
        document.activeElement as HTMLElement | null,
      );
    });
  });

  it("regression: the names, the notes and the second rows of the three cards stand on one line each, whatever a card has in them", async () => {
    // The language menu made the translation's line taller, which raised its name above its
    // neighbours'. The three cards share their rows now, so a line that wraps moves all of them.
    renderApp();
    await ready();
    const cards = ["talk", "translate", "ask"].map((mode) =>
      screen.getByTestId(`home-mode-${mode}`),
    );
    for (const card of cards) {
      expect(card).toHaveClass("grid", "row-span-3", "grid-rows-subgrid");
      // A size container would lay out its rows by itself.
      expect(card.className).not.toMatch(/(^|\s)@container/);
      const [tile, name, note, more, ...rest] = card.children;
      expect(rest).toEqual([]);
      expect(tile).toHaveClass("row-span-3", "self-center");
      expect(name?.querySelector("h3")).not.toBeNull();
      expect(note).toHaveClass("text-aux");
      expect(more).toBe(within(card).getByTestId(/^home-mode-more-/));
      for (const row of [name, note, more]) expect(row).toHaveClass("col-start-2");
    }
    expect(new Set(cards.map((card) => card.parentElement)).size).toBe(1);
    // The menu is in the note, and the keys of a second use in the second row: what every card says
    // there is as tall as they are.
    expect(cards[1]?.children[2]).toContainElement(screen.getByTestId("home-translate-target"));
    expect(screen.getByTestId("home-translate-target")).toHaveClass("h-[1.9em]");
    for (const card of cards) {
      const [, , note, more] = card.children;
      for (const row of [note, more])
        expect(row?.querySelector('[class~="min-h-[1.9em]"]')).not.toBeNull();
    }
  });

  it("each card has a second row: the shortcut beside the lone key, and the other use of a translation and of the assistant", async () => {
    renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    const more = (mode: string) => screen.getByTestId(`home-mode-more-${mode}`);
    expect(more("talk")).toHaveTextContent(/^组合键/);
    expect(caps("home-mode-more-talk")).toEqual(["Ctrl", "Alt", "Space"]);
    expect(more("translate")).toHaveTextContent(/^翻译选中文字未设置按键$/);
    expect(more("translate").querySelector("svg")).toHaveAttribute("data-icon", "text");
    expect(more("ask")).toHaveTextContent(/^语音编辑修改选中的文字$/);
    expect(more("ask").querySelector("svg")).toHaveAttribute("data-icon", "edit");
    // The line over each is in the function's own colour.
    for (const mode of ["talk", "translate", "ask"])
      expect(more(mode)).toHaveClass("border-t", "mode-rule");
  });

  it("the assistant's card names both of its uses, a question and a voice edit, under the one key they share", async () => {
    // Under one sentence for the two, that the same key edits selected text went unnoticed.
    renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    const card = screen.getByTestId("home-mode-ask");
    expect(card).toHaveAccessibleName("AI 助手");
    expect(card).toHaveTextContent(
      /^AI 助手右 Alt\+空格语音提问直接显示回答语音编辑修改选中的文字$/,
    );
    expect(
      [...card.querySelectorAll("[data-icon]")].map((icon) => icon.getAttribute("data-icon")),
    ).toEqual(["ask", "ask", "edit"]);
    // A voice edit with a key of its own is a setting; the card has one key.
    expect(within(card).getAllByRole("button")).toHaveLength(1);
  });

  it("the translation's card names both of its uses, each with its keys: words spoken, in a language chosen beside them, and the text selected", async () => {
    renderApp({ mock: { settings: { ...LONE_KEY, translate_selection_combo: "period" } } });
    await ready();
    const card = screen.getByTestId("home-mode-translate");
    expect(card).toHaveAccessibleName("翻译");
    expect(card).toHaveTextContent(
      /^翻译右 Alt\+右 Shift语音翻译译成English翻译选中文字右 Alt\+句号$/,
    );
    expect(caps("home-mode-keys-translate-selection")).toEqual(["右 Alt", "句号"]);
    expect(within(card).getByTestId("home-mode-keys-translate-selection")).toHaveAccessibleName(
      "更改「翻译选中文字」的按键 · 右 Alt + 句号",
    );
  });

  it.each([
    ["更改「说话」的按键 · 组合键 Ctrl + Alt + Space", "hotkey", LONE_KEY],
    ["单键触发 · 未设置", "solo_key", {}],
    [
      "更改「翻译选中文字」的按键 · 右 Alt + 句号",
      "translate_selection_combo",
      { ...LONE_KEY, translate_selection_combo: "period" as const },
    ],
    [
      "更改「翻译选中文字」的按键 · Ctrl + Alt + U",
      "translate_selection_hotkey",
      { translate_selection_hotkey: "Ctrl+Alt+U" },
    ],
  ])(
    "the key in a second row, 「%s」, leads to where it is set",
    async (name, setting, settings) => {
      const user = userEvent.setup();
      renderApp({ mock: { settings } });
      await ready();
      const key = screen.getByRole("button", { name });
      expect(key).toHaveAttribute("title", expect.stringMatching(/^更改/));
      await user.click(key);
      const dialog = await screen.findByRole("dialog", { name: "设置" });
      await waitFor(() => {
        expect(dialog.querySelector(`[data-setting="${setting}"]`)).toContainElement(
          document.activeElement as HTMLElement | null,
        );
      });
    },
  );

  it("where no lone key can be had, the talk card says so and leads nowhere", async () => {
    // A pure Wayland session: the setting is a disabled menu there.
    const { backend } = renderApp();
    await ready();
    const { capabilities, ...hotkey } = backend.peek().hotkey;
    if (capabilities === undefined) throw new Error("the mock reports capabilities");
    act(() => {
      backend.publish({
        type: "hotkey",
        ...hotkey,
        capabilities: { ...capabilities, solo_keys: [] },
      });
    });
    const row = screen.getByTestId("home-mode-more-talk");
    await waitFor(() => {
      expect(row).toHaveTextContent(/^单键触发当前会话不支持$/);
    });
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("a key in a second row that is set and does not work says so, and is never shown as one that does", async () => {
    const { backend } = renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    const hotkey = (change: object) => {
      act(() => {
        backend.publish({ type: "hotkey", ...backend.peek().hotkey, ...change });
      });
    };
    hotkey({ error: "已被其他程序占用" });
    expect(
      screen.getByRole("button", { name: "组合键 · Ctrl + Alt + Space · 未能生效" }),
    ).toHaveTextContent(/未能生效$/);
    hotkey({ error: undefined, solo_loss: "hook" });
    // The shortcut is what starts a take now, so the row is about the lone key.
    expect(caps("home-mode-keys-talk")).toEqual(["Ctrl", "Alt", "Space"]);
    expect(screen.getByRole("button", { name: "单键触发 · 右 Alt · 未能生效" })).toHaveTextContent(
      /未能生效$/,
    );
  });

  it("a voice edit lights the assistant's card in its colour, and goes by its own name", async () => {
    const { backend } = renderApp();
    await ready();
    backend.setSelection("大家好，会议改到周四十点哈");
    await act(async () => {
      await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey", purpose: "edit" });
    });
    expect(screen.getByTestId("home-mode-ask")).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("home-mode-talk")).not.toHaveAttribute("data-active");
    expect(screen.getByTestId("home-stop")).toHaveClass("mic-ask");
    const phase = screen.getByTestId("home-phase");
    expect(phase).toHaveClass("text-fn-ask-text");
    expect(phase).toHaveTextContent(/^正在听编辑指令/);
    expect(within(screen.getByTestId("home-live")).queryByText(/AI 助手/)).toBeNull();
    // The language of a translation does not change what an edit does; it waits for the take's end.
    expect(screen.getByTestId("home-translate-target")).toBeDisabled();
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
  });

  it("without an AI service the translation and the assistant say so and lead to one", async () => {
    const user = userEvent.setup();
    renderApp({ mock: { builtinRefine: false } });
    await ready();
    for (const mode of ["translate", "ask"]) {
      const card = within(screen.getByTestId(`home-mode-${mode}`));
      expect(card.getByText("需要 AI 服务")).toBeInTheDocument();
      expect(card.getByRole("button", { name: "去设置" })).toBeInTheDocument();
    }
    // The language is a setting, which can be changed without one.
    expect(screen.getByTestId("home-mode-more-translate")).toHaveTextContent(/^译成English$/);
    expect(screen.getByTestId("home-translate-target")).toBeEnabled();
    expect(screen.queryByTestId("home-mode-keys-translate-selection")).toBeNull();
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
      // Nothing left to finish; it can still be cancelled, and the text heard so far stays.
      expect(within(live).getByTestId("home-cancel")).toBeEnabled();
      expect(within(live).queryByTestId("home-finish")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
      });
      // Done: the guide is back, with how it ended until the core is idle again.
      expect(screen.queryByTestId("home-live")).toBeNull();
      expect(guide).not.toHaveAttribute("inert");
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/^已写入/);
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
      expect(screen.getByTestId("home-live-app")).toHaveTextContent("写入 VS Code");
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

  // The page kept the click to itself: after another page and back, a take started with the button
  // asked to let go of a key nobody held.
  it("regression: how a take ends stays the same after another page and back, and only a held key is let go", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await ready();
    expect(backend.peek().settings.activation).toBe("hold");
    const caption = () => screen.getByTestId("home-mic-caption");
    const awayAndBack = async () => {
      await user.click(screen.getByRole("button", { name: /^历史记录/ }));
      expect(screen.queryByTestId("home-mic-caption")).toBeNull();
      await user.click(screen.getByRole("button", { name: "首页" }));
    };
    await user.click(screen.getByTestId("home-start"));
    expect(caption()).toHaveTextContent("点一下结束");
    await awayAndBack();
    expect(caption()).toHaveTextContent("点一下结束");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    // From the tray or the command line: no key is held either.
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    expect(caption()).toHaveTextContent("点一下结束");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    await act(async () => {
      await backend.invoke("hotkey_edge", {
        pressed: true,
        source: "hotkey",
        purpose: "dictation",
      });
    });
    expect(caption()).toHaveTextContent("松开结束");
    await awayAndBack();
    expect(caption()).toHaveTextContent("松开结束");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
  });

  it("regression: Esc is named and cancels only what it can: the key cap shows while the system's Esc is taken, and the page handles its own", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await ready();
    const kept = backend.peek().history_total;
    const cancelCaps = () => screen.getByTestId("home-cancel").querySelector("kbd");
    const esc = (cancel_key_active: boolean) => {
      const hotkey = { type: "hotkey", ...backend.peek().hotkey, cancel_key_active } as const;
      act(() => {
        backend.publish(hotkey);
      });
    };
    esc(false);
    await user.click(screen.getByTestId("home-start"));
    // Pure Wayland: nothing takes Esc for the whole system, so the button does not promise it.
    expect(cancelCaps()).toBeNull();
    esc(true);
    expect(cancelCaps()).toHaveTextContent("Esc");
    esc(false);
    // A menu open over the page takes its own Esc; the take goes on.
    await user.click(screen.getByTestId("home-polish-open"));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("home-polish-open-panel")).toBeNull();
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    // With the window in front the page itself cancels.
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(backend.peek().dictation.phase.phase).not.toBe("listening");
    });
    expect(backend.peek().history_total).toBe(kept);
  });

  // 「正在录音… 01:14」 and the note about the preview shared one line that was cut from its end:
  // the time went first. The application and the note give way instead.
  it("regression: the time of a take is never what a narrow card cuts", async () => {
    const backend = new MockBackend({
      now: () => Date.now(),
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
      },
      foregroundApp: { id: "code", name: "VS Code" },
    });
    renderApp({ backend });
    await ready();
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    act(() => {
      backend.simulateLiveDegraded("the decoder fell behind");
    });
    const phase = screen.getByTestId("home-phase");
    expect(phase).not.toHaveClass("truncate");
    expect(phase).toHaveClass("shrink-0");
    expect(phase.parentElement).toHaveClass("shrink-0");
    expect(screen.getByTestId("home-live-app")).toHaveClass("truncate", "min-w-0");
    expect(await screen.findByTestId("home-live-degraded")).toHaveClass("truncate", "min-w-0");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
  });

  // The lamp in the running card's title pushed its keys onto a second line, and the line under the
  // button came and went with its height: everything below the card moved by up to 38 px. A lamp and
  // a caption that are not shown keep their room now (the pixels are measured in the browser).
  it("regression: what a take shows takes no room of its own, so the card keeps its height", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: { settings: { activation: "toggle", translate_hotkey: "Ctrl+Alt+T" } },
      systemLanguage: "en",
    });
    await waitFor(() => {
      expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^Ready to dictate/);
    });
    const lamps = () =>
      ["talk", "translate", "ask"].map((mode) => {
        const lamp = screen.getByTestId(`home-mode-${mode}`).querySelector("h3 [data-tone]");
        if (lamp === null) throw new Error(`${mode}: no room for the lamp`);
        return lamp.classList.contains("invisible") ? "" : mode;
      });
    const caption = () => screen.getByTestId("home-mic-caption");
    /** What holds the caption's height: the way to start a take, seen or not. */
    const room = () => caption().parentElement?.querySelector("[data-room]");
    const hint = () => screen.getByTestId("home-guide").querySelector("[data-room]");
    expect(lamps()).toEqual(["", "", ""]);
    const idle = room()?.textContent;
    const how = hint()?.textContent;
    expect(idle).toMatch(/Ctrl\+Alt\+Space/);
    expect(how).not.toBe("");
    await user.click(screen.getByTestId("home-start"));
    expect(lamps()).toEqual(["talk", "", ""]);
    expect(room()?.textContent).toBe(idle);
    expect(room()).toHaveClass("invisible");
    act(() => {
      backend.simulateDictationFailed("no speech");
    });
    // How it ended lies over the explanation, which keeps its lines.
    expect(screen.queryByTestId("home-live")).toBeNull();
    expect(hint()?.textContent).toBe(how);
    expect(hint()).toHaveClass("invisible");
    expect(screen.getByTestId("home-phase")).toBeVisible();
  });

  it.each([
    ["a high window", 1080, 108, 30],
    ["a low one, with a smaller microphone", 900, 88, 24],
  ])(
    "regression: at its loudest the microphone's rings stay inside the card and off the caption in %s",
    async (_, height, ball, under) => {
      const was = window.innerHeight;
      window.innerHeight = height;
      onTestFinished(() => {
        window.innerHeight = was;
      });
      renderApp();
      await ready();
      const button = screen.getByTestId("home-start");
      const column = button.parentElement;
      if (column === null) throw new Error("no column");
      const size = Number.parseFloat(button.style.width);
      // The outermost ring is 1.4 times as wide as the ball (`MicButton`), and the card has 16 px and
      // more of its own around the column (`--card-pad`).
      const reach = (size * 0.4) / 2;
      expect(size).toBe(ball);
      expect(Number.parseFloat(column.style.paddingTop) + 16).toBeGreaterThan(reach + 4);
      expect(Number.parseFloat(column.style.gap)).toBeGreaterThanOrEqual(under);
      expect(under).toBeGreaterThan(reach + 5);
    },
  );

  it("regression: the polish has one colour, is named once and can be cancelled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({
        backend: new MockBackend({ now: () => Date.now(), settings: { activation: "toggle" } }),
      });
      await ready();
      const kept = backend.peek().history_total;
      const hotkey = { type: "hotkey", ...backend.peek().hotkey, cancel_key_active: true } as const;
      act(() => {
        backend.publish(hotkey);
      });
      await user.click(screen.getByTestId("home-start"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 1000);
      });
      await user.click(screen.getByTestId("home-finish"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + 10);
      });
      expect(backend.peek().dictation.phase).toMatchObject({ stage: "refining" });
      expect(screen.getByTestId("home-start")).toHaveClass("mic-polish");
      expect(screen.getByTestId("home-phase")).toHaveClass("text-fn-polish-text");
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/^正在润色/);
      // What can be done is said once: the button read 「取消 Esc」 and the line under the microphone,
      // on the same row, 「Esc 取消」.
      expect(screen.getByTestId("home-cancel")).toHaveTextContent(/^取消 ?Esc$/);
      expect(screen.getByTestId("home-mic-caption")).toBeEmptyDOMElement();
      await user.click(screen.getByTestId("home-cancel"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS * 2);
      });
      expect(backend.peek().history_total).toBe(kept);
      expect(screen.queryByTestId("home-live")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the microphone takes the colour of a translation and of a question", async () => {
    const { backend } = renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    for (const purpose of ["translate", "ask"] as const) {
      await act(async () => {
        await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey", purpose });
      });
      expect(screen.getByTestId("home-stop")).toHaveClass(`mic-${purpose}`);
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
    }
  });

  it("the keys of a mode are written short in a narrow window, and in full for a screen reader and on hover", async () => {
    const width = window.innerWidth;
    window.innerWidth = 960;
    try {
      renderApp({ mock: { settings: LONE_KEY }, systemLanguage: "en" });
      await screen.findByTestId("home-hotkey");
      await waitFor(() => {
        expect(caps("home-mode-keys-translate")).toEqual(["R Alt", "R Shift"]);
      });
      const keys = screen.getByTestId("home-mode-keys-translate");
      expect(keys).toHaveAccessibleName(/Right Alt \+ Right Shift$/);
      expect(keys).toHaveAttribute("title", expect.stringMatching(/Right Alt \+ Right Shift$/));
      expect(screen.getByTestId("home-other-keys")).toHaveAccessibleName(/Ctrl \+ Alt \+ Space$/);
    } finally {
      window.innerWidth = width;
    }
  });

  // A take of the computer's sound alone drew a flat line here, as if nothing were heard: the page
  // did not read its levels, since a meter could open the microphone. The recorder reports them for
  // every source, and a meter of takes opens nothing.
  it("regression: a take of system audio alone shows how loud it is, and opens no microphone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { recording: { ...defaultRecordingSettings(), source: "system" } },
      });
      const microphone = vi.spyOn(backend, "meter");
      renderApp({ backend });
      await ready();
      await user.click(screen.getByTestId("home-start"));
      expect(backend.peek().dictation.source).toBe("system");
      const live = within(screen.getByTestId("home-live"));
      expect(live.getByTestId("home-live-text")).toHaveTextContent("正在准备系统音频…");
      await waitFor(() => {
        expect(live.getByTestId("level-wave")).toHaveAttribute("data-active");
      });
      const ring = () =>
        Number(
          /scale\(([\d.]+)\)/.exec(
            screen.getByTestId("home-stop").querySelector<HTMLElement>("[data-ring]")?.style
              .transform ?? "",
          )?.[1],
        );
      const resting = ring();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 3);
      });
      expect(ring()).toBeGreaterThan(resting);
      // Nobody is asked to talk: what is recorded is what the computer plays.
      expect(live.getByTestId("home-live-text")).toHaveTextContent(/^正在录制系统音频，/);
      expect(microphone).not.toHaveBeenCalled();
      await user.click(live.getByTestId("home-cancel"));
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(0);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the wave is drawn in the waveform and the colour chosen for the pill, and changes with them", async () => {
    const look = { ...defaultOverlayStyle(), wave: "echo" as const, color: "purple" };
    const { backend } = renderApp({ mock: { settings: { overlay_style: look } } });
    await ready();
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    const wave = within(screen.getByTestId("home-live")).getByTestId("level-wave");
    expect(wave).toHaveAttribute("data-wave", "echo");
    expect(wave).toHaveAttribute("data-color", "purple");
    await act(async () => {
      await backend.invoke("settings_set_overlay_style", {
        style: { ...look, wave: "aurora" as const, color: "#12ab34" },
      });
    });
    expect(wave).toHaveAttribute("data-wave", "aurora");
    expect(wave).toHaveAttribute("data-color", "#12ab34");
    // A colour this version does not know is the mode's own, as on the pill.
    await act(async () => {
      await backend.invoke("settings_set_overlay_style", {
        style: { ...look, color: "teal" },
      });
    });
    expect(wave).toHaveAttribute("data-color", "mode");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
  });
});

describe("the notice of the keys an update gave (docs/dictation.md §39.5)", () => {
  const notice = () => screen.queryByTestId("keys-notice");

  it("names the keys that work now until it is closed, for good", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: { settings: { ...LONE_KEY, activation: "hold_or_toggle", keys_notice: true } },
    });
    await ready();
    expect(notice()).toHaveTextContent(
      /^右 Alt 说话，右 Alt \+ 右 Shift 翻译，右 Alt \+ 空格 使用 AI 助手。原有快捷键和录音方式保持不变。$/,
    );
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(notice()).toBeNull();
    });
    expect(backend.peek().settings.keys_notice).toBeUndefined();
  });

  // Whoever held the key to talk now presses it once to start and once to end, and letting go ends
  // nothing: the notice said that the way of recording had stayed the same.
  it("regression: says that a press starts and a press ends, and where to go back to holding", async () => {
    renderApp({ mock: { settings: { ...LONE_KEY, activation: "toggle", keys_notice: true } } });
    await ready();
    expect(notice()).toHaveTextContent(
      /使用 AI 助手。按一下开始，无论哪种用途，再按一下 右 Alt 就结束；需要按住说话时，可在设置中更改。原有快捷键保持不变。$/,
    );
    expect(screen.getByTestId("home-guide")).toHaveTextContent("按一下 右 Alt 开始说话");
  });

  it("更改按键 leads to the keys and closes it", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: { settings: { ...LONE_KEY, keys_notice: true } } });
    await ready();
    await user.click(screen.getByRole("button", { name: "更改按键" }));
    const settings = await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(settings.querySelector('[data-setting="solo_key"]')).toContainElement(
        document.activeElement as HTMLElement | null,
      );
    });
    expect(backend.peek().settings.keys_notice).toBeUndefined();
  });

  it("regression: waits while none of the keys it is about works, instead of naming the old shortcut as new", async () => {
    // macOS before the permission is granted: the lone key is refused, and only the shortcut the
    // user always had is left, which starts and ends a take the way it did.
    const { backend } = renderApp({
      mock: { settings: { ...LONE_KEY, activation: "hold_or_toggle", keys_notice: true } },
    });
    await ready();
    expect(notice()).not.toBeNull();
    act(() => {
      backend.simulateSoloHook("hook");
    });
    await waitFor(() => {
      expect(notice()).toBeNull();
    });
    expect(backend.peek().settings.keys_notice).toBe(true);
  });

  it("regression: says that letting go no longer ends a take when only the old shortcut works", async () => {
    // The update changed what the old shortcut does too: held as before, it kept recording after it
    // was let go, and nothing on the page said so.
    const { backend } = renderApp({
      mock: { settings: { ...LONE_KEY, activation: "toggle", keys_notice: true } },
    });
    await ready();
    act(() => {
      backend.simulateSoloHook("hook");
    });
    await waitFor(() => {
      expect(notice()).toHaveTextContent(
        /^Ctrl \+ Alt \+ Space 说话。按一下开始，无论哪种用途，再按一下 Ctrl \+ Alt \+ Space 就结束；/,
      );
    });
  });

  it("waits while no key at all starts or ends a take", async () => {
    const { backend } = renderApp({
      mock: { settings: { ...LONE_KEY, activation: "toggle", keys_notice: true } },
    });
    await ready();
    expect(notice()).not.toBeNull();
    const { hotkey } = backend.peek();
    act(() => {
      backend.publish({
        type: "hotkey",
        ...hotkey,
        error: "taken",
        solo_error: "refused",
      });
    });
    await waitFor(() => {
      expect(notice()).toBeNull();
    });
  });

  it("leaves out a key that is not there, and says nothing to anyone else", async () => {
    // X11: chords for the two, one of them taken by another function of the app.
    const { unmount } = renderApp({
      mock: { settings: { solo_key: "right_alt", ask_hotkey: "Ctrl+Alt+Q", keys_notice: true } },
      systemLanguage: "en",
    });
    expect(await screen.findByTestId("keys-notice")).toHaveTextContent(
      /^Right Alt to dictate, Ctrl \+ Alt \+ Q for the assistant\. Your shortcuts/,
    );
    unmount();
    renderApp({ mock: { settings: LONE_KEY } });
    await ready();
    expect(notice()).toBeNull();
  });
});
