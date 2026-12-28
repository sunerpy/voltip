// docs/dictation.md §39: translating and asking with the dictation key — the mock backend's side of
// it, and what the entries and the states of both are called.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countsForStats, historyPageOf } from "./history-queries";
import { LOCALES, type Locale } from "./i18n";
import {
  errorEventText,
  historyKindLabel,
  historyTextLabels,
  outcomeLabel,
  phoneHistoryText,
  replacedSelection,
  switchRefusedText,
  takeFailureText,
  takePhaseLabel,
  takeKindLabel,
} from "./labels";
import {
  MOCK_ASK_ANSWER,
  MOCK_ASK_QUESTION,
  MOCK_ASK_UNAVAILABLE,
  MOCK_ASR_MS,
  MOCK_COPY_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_DICTATION_FAILED_DWELL_MS,
  MOCK_DICTATION_RAW,
  MOCK_FINALIZE_MS,
  MOCK_MIC_READY_MS,
  MOCK_REFINE_FAILED,
  MOCK_REFINE_MS,
  MOCK_SELECTED_TEXT,
  MOCK_SELECTED_TRANSLATION,
  MOCK_SHORTCUT_MS,
  MOCK_SWITCH_REFUSALS,
  MOCK_TRANSLATE_UNAVAILABLE,
  MockBackend,
  type MockBackendOptions,
  mockTranslation,
  sampleHistory,
} from "./mock-backend";
import { addableTargets, modeKeysOf, withoutTarget } from "./mode-keys";
import { fixScope } from "./quick-fix";
import {
  type DictationPhase,
  type HistoryEntry,
  type HotkeyEdgeArgs,
  MAX_TRANSLATE_TARGETS,
  SWITCH_REFUSALS,
  type Settings,
  type SoloCombo,
  type SoloKey,
  TAKE_KINDS,
  type TakeKind,
  type UiEvent,
  defaultEngineSettings,
  defaultOverlayStyle,
} from "./schema";

const T0 = 1_758_700_000_000;
let clock = T0;
beforeEach(() => {
  clock = T0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const tick = (ms: number) => {
  clock += ms;
  vi.advanceTimersByTime(ms);
};

function backendWith(settings: Partial<Settings> = {}, options: Partial<MockBackendOptions> = {}) {
  const backend = new MockBackend({
    now: () => clock,
    history: [],
    // The microphone closes at the press or the release that ends a take.
    settings: { extra_recording_ms: 0, ...settings },
    ...options,
  });
  const events: UiEvent[] = [];
  backend.on((e) => events.push(e));
  const edge = (args: HotkeyEdgeArgs) =>
    backend.invoke("hotkey_edge", { source: "hotkey", ...args });
  const errors = () => events.flatMap((e) => (e.type === "error" ? [e.message] : []));
  const refusals = () =>
    events.flatMap((e) =>
      e.type === "error" && e.switch_refused !== undefined ? [e.switch_refused] : [],
    );
  return { backend, events, edge, errors, refusals };
}
const keyless = { engines: { ...defaultEngineSettings(), llm_provider: "groq" as const } };
const listen = () => {
  tick(MOCK_COPY_MS + MOCK_MIC_READY_MS + 500);
};
const process = () => {
  tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_FINALIZE_MS);
};

describe("a translation (docs/dictation.md §39.2)", () => {
  it("is written in the target language with the AI polish off, and its history row says so", async () => {
    const { backend, edge } = backendWith({
      engines: { ...defaultEngineSettings(), refine_enabled: false },
      activation: "hold",
    });
    await edge({ pressed: true, purpose: "translate" });
    listen();
    await edge({ pressed: false, purpose: "translate" });
    process();
    expect(backend.peek().dictation).toMatchObject({
      kind: "translate",
      phase: { phase: "done", text: mockTranslation("en"), refined: true },
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      kind: "translate",
      text: mockTranslation("en"),
      output_language: "en",
      mode: "whole_take",
    });
    backend.destroy();
  });

  it("follows the target chosen while it records, and leaves the output language of dictations alone", async () => {
    const { backend, edge } = backendWith();
    const before = backend.peek().settings.engines;
    await edge({ pressed: true, purpose: "translate", source: "cli" });
    listen();
    await backend.invoke("settings_set_translate_targets", {
      targets: ["en", "ja"],
      current: "en",
    });
    await backend.invoke("translate_target_set", { target: "ja" });
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    await edge({ pressed: true, purpose: "translate", source: "cli" });
    process();
    expect(backend.peek().dictation.phase).toMatchObject({ text: mockTranslation("ja") });
    expect(backend.peek().settings.engines).toEqual(before);
    backend.destroy();
  });

  it("without an AI service is refused at the press; the microphone never opens", async () => {
    const { backend, edge, events } = backendWith(keyless);
    await edge({ pressed: true, purpose: "translate" });
    expect(events.flatMap((e) => (e.type === "dictation" ? [e.phase.phase] : []))).toEqual([
      "failed",
    ]);
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      code: "translate_unavailable",
      message: MOCK_TRANSLATE_UNAVAILABLE,
    });
    backend.destroy();
  });

  it("that fails keeps what was said on the card and inserts nothing", async () => {
    const { backend, edge } = backendWith();
    backend.simulateRefineFailure("rate_limited");
    await edge({ pressed: true, purpose: "translate", source: "cli" });
    listen();
    await edge({ pressed: true, purpose: "translate", source: "cli" });
    process();
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      code: "translate",
      message: `translate: ${MOCK_REFINE_FAILED}`,
      text: MOCK_DICTATION_RAW,
    });
    const [row] = backend.peek().history_recent;
    expect(row).toMatchObject({ kind: "translate", refined: false, outcome: { kind: "failed" } });
    expect(row).not.toHaveProperty("output_language");
    backend.destroy();
  });

  it("has 1 to 8 target languages, one of them in use; a refusal changes nothing", async () => {
    const { backend, errors } = backendWith();
    const { translate_targets, translate_target } = backend.peek().settings;
    const set = (targets: string[], current: string) =>
      backend.invoke("settings_set_translate_targets", { targets, current });
    await set([], "en");
    await set(["en", "zh", "ja", "ko", "fr", "de", "es", "pt", "ru"], "en");
    await set(["en", "source"], "en");
    await set(["en"], "zh");
    await backend.invoke("translate_target_set", { target: "eo" });
    expect(errors()).toEqual([
      "translate_targets: 至少保留一种翻译的目标语言",
      `translate_targets: 翻译的目标语言最多 ${MAX_TRANSLATE_TARGETS} 种`,
      "translate_targets: 翻译的目标语言不能是「跟随原文」",
      "translate_targets: 「zh」不在翻译的目标语言中",
      "translate_target: 「eo」不在翻译的目标语言中",
    ]);
    expect(backend.peek().settings).toMatchObject({ translate_targets, translate_target });
    await set(["ja", "en", "ja"], "ja");
    expect(backend.peek().settings).toMatchObject({
      translate_targets: ["ja", "en"],
      translate_target: "ja",
    });
    backend.destroy();
  });
});

describe("a question (docs/dictation.md §39.3)", () => {
  it("is answered on the pill with nothing selected; the answer stays until it is closed", async () => {
    const { backend, edge } = backendWith();
    await edge({ pressed: true, purpose: "ask", source: "cli" });
    listen();
    expect(backend.peek().dictation).not.toHaveProperty("has_selection");
    await edge({ pressed: true, purpose: "ask", source: "cli" });
    process();
    const { session, phase } = backend.peek().dictation;
    expect(phase).toEqual({
      phase: "replied",
      question: MOCK_ASK_QUESTION,
      text: MOCK_ASK_ANSWER,
      truncated: false,
      replacement: false,
    });
    const [row] = backend.peek().history_recent;
    expect(row).toMatchObject({
      kind: "ask",
      raw_text: MOCK_ASK_QUESTION,
      text: MOCK_ASK_ANSWER,
      outcome: { kind: "answered" },
    });
    expect(row).not.toHaveProperty("edit");
    tick(10 * 60_000);
    expect(backend.peek().dictation.phase.phase).toBe("replied");
    await backend.invoke("dictation_dismiss", { session });
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    backend.destroy();
  });

  it("puts the answer into the window in front when asked, and has nothing to insert otherwise", async () => {
    const { backend, edge } = backendWith();
    expect(await backend.askInsert()).toEqual({ kind: "failed", reason: "invalid" });
    await edge({ pressed: true, purpose: "ask", source: "cli" });
    listen();
    await edge({ pressed: true, purpose: "ask", source: "cli" });
    process();
    expect(await backend.askInsert()).toEqual({ kind: "pasted" });
    expect(backend.overlayPastes).toEqual([MOCK_ASK_ANSWER]);
    backend.destroy();
    const phone = new MockBackend({ role: "phone" });
    expect(await phone.askInsert()).toEqual({ kind: "failed", reason: "unsupported" });
    phone.destroy();
  });

  it("regression: about a selection replaces it only when the answer is meant to, and is whole", async () => {
    const { backend, edge } = backendWith();
    const ask = async () => {
      await edge({ pressed: true, purpose: "ask", source: "cli" });
      listen();
      expect(backend.peek().dictation.has_selection).toBe(true);
      await edge({ pressed: true, purpose: "ask", source: "cli" });
      process();
    };
    backend.setSelection("会议改到周四");
    backend.setAskReply({ text: "The meeting moves to Thursday.", replace: true });
    await ask();
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      text: "The meeting moves to Thursday.",
      via: "paste",
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      kind: "ask",
      outcome: { kind: "inserted" },
      edit: { instruction: MOCK_ASK_QUESTION, selection: "会议改到周四" },
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // Meant to replace, but only its beginning came: the selection stays and the take failed, with
    // nothing to show or keep (docs/dictation.md §39.3).
    const kept = backend.peek().history_recent.length;
    backend.setSelection("会议改到周四");
    backend.setAskReply({ text: "The meeting", replace: true, truncated: true });
    await ask();
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      message: "refine: refine answer was cut off at the output limit",
      code: "refine",
    });
    expect(backend.peek().history_recent).toHaveLength(kept);
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    // An answer that is only shown may be cut: it says so.
    backend.setSelection("会议改到周四");
    backend.setAskReply({ text: "The meeting", replace: false, truncated: true });
    await ask();
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "replied",
      truncated: true,
      replacement: false,
    });
    backend.destroy();
  });

  it("in a terminal copies nothing and is answered all the same", async () => {
    const { backend, edge } = backendWith(
      {},
      { foregroundApp: { id: "WindowsTerminal.exe", name: "Terminal" } },
    );
    backend.setSelection("$ cargo test");
    await edge({ pressed: true, purpose: "ask", source: "cli" });
    listen();
    expect(backend.peek().dictation).toMatchObject({ kind: "ask", phase: { phase: "listening" } });
    expect(backend.peek().dictation).not.toHaveProperty("has_selection");
    backend.destroy();
  });

  it("without an AI service is refused at the press", async () => {
    const { backend, edge } = backendWith(keyless);
    await edge({ pressed: true, purpose: "ask" });
    expect(backend.peek().dictation.phase).toMatchObject({
      code: "ask_unavailable",
      message: MOCK_ASK_UNAVAILABLE,
    });
    backend.destroy();
  });
});

describe("one recording, another purpose (docs/dictation.md §39.4)", () => {
  it("the second key turns the held dictation into a translation; the session and the start stay", async () => {
    const { backend, edge, events } = backendWith({ activation: "hold" });
    await edge({ pressed: true });
    listen();
    const before = backend.peek().dictation;
    await edge({ pressed: true, joined: "translate" });
    const after = backend.peek().dictation;
    expect(after.kind).toBe("translate");
    expect(after.session).toBe(before.session);
    expect(after.phase).toMatchObject({
      started_at: before.phase.phase === "listening" ? before.phase.started_at : -1,
    });
    await edge({ pressed: false });
    process();
    expect(backend.peek().dictation.phase).toMatchObject({ text: mockTranslation("en") });
    expect(
      events.some((e) => e.type === "dictation" && e.phase.phase === "cancelled"),
      "the recording was never dropped",
    ).toBe(false);
    backend.destroy();
  });

  it("switches back and forth from the page; what cannot switch says why and records on", async () => {
    const { backend, edge, errors, refusals } = backendWith();
    const to = (kind: TakeKind) => backend.invoke("take_switch_kind", { kind });
    await to("translate");
    await edge({ pressed: true, source: "cli" });
    listen();
    await to("ask");
    await to("translate");
    await to("dictation");
    expect(backend.peek().dictation).toMatchObject({
      session: 1,
      kind: "dictation",
      phase: { phase: "listening" },
    });
    await to("edit");
    tick(121_000);
    await to("ask");
    expect(refusals()).toEqual(["not_listening", "other_kind", "long"]);
    expect(errors()).toEqual([
      MOCK_SWITCH_REFUSALS.not_listening,
      MOCK_SWITCH_REFUSALS.other_kind,
      MOCK_SWITCH_REFUSALS.long,
    ]);
    expect(backend.peek().dictation).toMatchObject({ kind: "dictation", session: 1 });
    backend.destroy();
  });

  it("regression: without an AI service a second key keeps the recording, and says why like the page's switch", async () => {
    // The key used to end the recording as `ask_unavailable`, and what had been said was gone.
    const { backend, edge, errors, refusals } = backendWith({ ...keyless, activation: "hold" });
    await edge({ pressed: true });
    listen();
    await backend.invoke("take_switch_kind", { kind: "translate" });
    expect(errors()).toEqual([MOCK_TRANSLATE_UNAVAILABLE]);
    const { session } = backend.peek().dictation;
    for (const joined of ["translate", "ask"] as const) {
      await edge({ pressed: true, joined });
      expect(backend.peek().dictation).toMatchObject({
        session,
        kind: "dictation",
        phase: { phase: "listening" },
      });
    }
    expect(errors().slice(1)).toEqual([MOCK_TRANSLATE_UNAVAILABLE, MOCK_ASK_UNAVAILABLE]);
    expect(refusals().slice(1)).toEqual(["translate_unavailable", "ask_unavailable"]);
    await edge({ pressed: false });
    process();
    expect(backend.peek().dictation).toMatchObject({ session, phase: { phase: "done" } });
    backend.destroy();
  });

  it("regression: a second key the take cannot follow says why with its code, and the take records on", async () => {
    // It was ignored without a word (`crates/voltip-core/tests/long.rs`, `tests/e2e.rs`).
    const long = backendWith({ activation: "hold" });
    await long.edge({ pressed: true });
    listen();
    tick(121_000);
    await long.edge({ pressed: true, joined: "translate" });
    expect(long.refusals()).toEqual(["long"]);
    expect(long.backend.peek().dictation).toMatchObject({
      kind: "dictation",
      phase: { phase: "listening" },
    });
    long.backend.destroy();
    // Under `hold` the main key says nothing about a phone's take; its second key is told why.
    const phone = backendWith({ activation: "hold" });
    phone.backend.simulatePhoneTake();
    listen();
    await phone.edge({ pressed: true });
    await phone.edge({ pressed: true, joined: "ask" });
    expect(phone.refusals()).toEqual(["phone"]);
    expect(phone.backend.peek().dictation).toMatchObject({
      kind: "dictation",
      phase: { phase: "listening" },
    });
    phone.backend.destroy();
  });

  it("the interface says each reason in its language; what the AI services page fixes names the page in the main window", () => {
    const words = (locale: Locale) =>
      SWITCH_REFUSALS.map((reason) => switchRefusedText(reason, locale));
    expect(LOCALES.map((locale) => new Set(words(locale)).size)).toEqual(
      LOCALES.map(() => SWITCH_REFUSALS.length),
    );
    expect(words("en").join("")).not.toMatch(/[\u4e00-\u9fff]/);
    expect(
      errorEventText({
        message: MOCK_TRANSLATE_UNAVAILABLE,
        switch_refused: "translate_unavailable",
      }),
    ).toBe("翻译需要 AI 服务，请在「AI 与模型」的「润色与问答模型」页配置");
    expect(errorEventText({ message: "x", switch_refused: "long" }, "en")).toBe(
      "This recording is past 2 minutes and can no longer be switched",
    );
    expect(errorEventText({ message: "hotkey: 已被占用" }, "en")).toBe("已被占用");
  });

  it("the main key ends a question under toggle; another function's key does not", async () => {
    const { backend, edge } = backendWith({ activation: "toggle" });
    await edge({ pressed: true, purpose: "ask" });
    await edge({ pressed: false, purpose: "ask" });
    listen();
    await edge({ pressed: true, purpose: "home" });
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    await edge({ pressed: true });
    expect(backend.peek().dictation).toMatchObject({ kind: "ask", phase: { phase: "processing" } });
    backend.destroy();
  });

  it("regression: under hold the main key ends a take that no key holds, whatever it is for", async () => {
    for (const start of ["button", "ask"] as const) {
      const { backend, edge } = backendWith({ activation: "hold" });
      if (start === "button") await backend.invoke("dictation_start");
      else await edge({ pressed: true, purpose: "ask", source: "cli" });
      listen();
      await edge({ pressed: true });
      expect(backend.peek().dictation.phase.phase).toBe("processing");
      await edge({ pressed: false });
      expect(backend.peek().dictation.phase.phase).toBe("processing");
      backend.destroy();
    }
  });
});

describe("the translation of the selected text (docs/dictation.md §39.11)", () => {
  const translated = () => {
    tick(MOCK_COPY_MS + MOCK_REFINE_MS);
  };
  const kinds = (events: readonly UiEvent[]) =>
    events.flatMap((e) => (e.type === "dictation" ? [`${e.kind} ${e.phase.phase}`] : []));

  it("is shown without the microphone, and the same key once more puts it in the text's place", async () => {
    const { backend, edge, events } = backendWith();
    backend.setSelection(MOCK_SELECTED_TEXT);
    await backend.invoke("translate_target_set", { target: "zh" });
    await edge({ pressed: true, purpose: "translate_selection" });
    await edge({ pressed: false, purpose: "translate_selection" });
    translated();
    expect(kinds(events)).toEqual([
      "translate_selection processing",
      "translate_selection replied",
    ]);
    expect(backend.peek().dictation.phase).toEqual({
      phase: "replied",
      question: MOCK_SELECTED_TEXT,
      text: MOCK_SELECTED_TRANSLATION,
      truncated: false,
      replacement: true,
      language: "zh",
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      kind: "translate_selection",
      raw_text: MOCK_SELECTED_TEXT,
      text: MOCK_SELECTED_TRANSLATION,
      asr_model: "",
      duration_ms: 0,
      output_language: "zh",
      outcome: { kind: "answered" },
    });
    // It waits on the pill, however long the user reads it.
    tick(60_000);
    expect(backend.peek().dictation.phase.phase).toBe("replied");
    await edge({ pressed: true, purpose: "translate_selection" });
    tick(MOCK_COPY_MS + MOCK_FINALIZE_MS);
    expect(backend.peek().dictation).toMatchObject({
      kind: "translate_selection",
      phase: { phase: "done", text: MOCK_SELECTED_TRANSLATION, via: "paste" },
    });
    expect(backend.peek().history_recent).toHaveLength(1);
    tick(MOCK_DICTATION_DWELL_MS * 10);
    // Closed, the next press translates again.
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    await edge({ pressed: true, purpose: "translate_selection" });
    translated();
    expect(backend.peek().dictation.phase.phase).toBe("replied");
    backend.destroy();
  });

  it("another text is translated; one in the target language goes into the next of the list", async () => {
    const { backend, edge } = backendWith();
    const press = async (selection: string) => {
      backend.setSelection(selection);
      await edge({ pressed: true, purpose: "translate_selection" });
      translated();
      const { phase } = backend.peek().dictation;
      return phase.phase === "replied" ? phase.language : phase.phase;
    };
    expect(backend.peek().settings.translate_target).toBe("en");
    expect(await press("会议改到周四")).toBe("en");
    expect(await press("See you on Thursday")).toBe("zh");
    backend.destroy();
  });

  it("the second key drops the dictation its press started, and leaves one with words alone", async () => {
    const { backend, edge, events } = backendWith({ solo_key: "right_alt" });
    backend.setSelection("会议改到周四");
    await edge({ pressed: true });
    tick(100);
    await edge({ pressed: true, joined: "translate_selection" });
    await edge({ pressed: false });
    translated();
    expect(kinds(events).filter((kind) => !kind.endsWith("listening"))).toEqual([
      "translate_selection processing",
      "translate_selection replied",
    ]);
    await edge({ pressed: true });
    listen();
    tick(MOCK_SHORTCUT_MS);
    await edge({ pressed: true, joined: "translate_selection" });
    expect(backend.peek().dictation).toMatchObject({
      kind: "dictation",
      phase: { phase: "listening" },
    });
    backend.destroy();
  });

  it("without a selection, in a terminal, over the limit or without an AI service it says why", async () => {
    const failed = async (
      backend: MockBackend,
      edge: (args: HotkeyEdgeArgs) => Promise<unknown>,
      selection: string | null,
    ) => {
      backend.setSelection(selection);
      await edge({ pressed: true, purpose: "translate_selection" });
      tick(MOCK_COPY_MS);
      const { phase } = backend.peek().dictation;
      return phase.phase === "failed"
        ? [phase.code, takeFailureText({ phase, kind: "translate_selection" })]
        : [phase.phase];
    };
    const { backend, edge } = backendWith();
    expect(await failed(backend, edge, null)).toEqual(["no_selection", "没有选中文本"]);
    expect(await failed(backend, edge, "长".repeat(2_001))).toEqual([
      "selection_too_long",
      "选中的文字超过 2000 字，内置服务无法翻译，可切换到自己的 AI 服务",
    ]);
    backend.setForegroundApp({ id: "windowsterminal", name: "Windows Terminal" });
    expect(await failed(backend, edge, "ls -la")).toEqual([
      "edit_in_terminal",
      "终端里不支持翻译选中文字",
    ]);
    expect(backend.peek().history_recent).toEqual([]);
    backend.destroy();
    const without = backendWith(keyless);
    expect((await failed(without.backend, without.edge, "十点"))[0]).toBe("translate_unavailable");
    without.backend.destroy();
  });

  it("its keys are its own: no other function's, and the second key follows the lone key", async () => {
    const { backend, errors } = backendWith({ solo_key: "right_alt" });
    const keys = {
      translateCombo: "right_shift",
      askCombo: "slash",
      translateSelectionCombo: "period",
      translateHotkey: null,
      askHotkey: null,
      translateSelectionHotkey: "Ctrl+Alt+U",
    } as const;
    await backend.invoke("settings_set_mode_keys", keys);
    expect(backend.peek().hotkey.translate_selection_registered).toBe("Ctrl+Alt+U");
    expect(modeKeysOf(backend.peek().settings)).toEqual(keys);
    await backend.invoke("settings_set_mode_keys", { ...keys, translateSelectionCombo: "slash" });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "Ctrl+Alt+U" });
    expect(errors()).toEqual([
      "ask_combo: 「AI 助手」和「翻译选中文字」不能使用同一个第二键",
      "edit_hotkey: Ctrl+Alt+U 已用作「翻译选中文字」的快捷键",
    ]);
    const after = async (key: SoloKey) => {
      await backend.invoke("settings_set_solo_key", { key });
      const { ask_combo, translate_selection_combo } = backend.peek().settings;
      return [ask_combo, translate_selection_combo];
    };
    expect(await after("right_ctrl")).toEqual(["space", "left_shift"]);
    expect(await after("mouse_back")).toEqual(["slash", "period"]);
    backend.destroy();
  });
});

describe("the keys and the pill's look (docs/dictation.md §39.4 to 39.6)", () => {
  it("the keys are saved together or not at all", async () => {
    const { backend, errors } = backendWith({ solo_key: "right_alt" });
    const none = {
      translateCombo: null,
      askCombo: null,
      translateSelectionCombo: null,
      translateHotkey: null,
      askHotkey: null,
      translateSelectionHotkey: null,
    };
    await backend.invoke("settings_set_mode_keys", {
      ...none,
      translateCombo: "right_shift",
      askHotkey: "Ctrl+Alt+Q",
    });
    const saved = backend.peek().settings;
    expect([saved.translate_combo, saved.ask_combo, saved.ask_hotkey]).toEqual([
      "right_shift",
      undefined,
      "Ctrl+Alt+Q",
    ]);
    expect(backend.peek().hotkey.ask_registered).toBe("Ctrl+Alt+Q");
    await backend.invoke("settings_set_mode_keys", {
      ...none,
      translateCombo: "space",
      askCombo: "space",
    });
    await backend.invoke("settings_set_mode_keys", {
      ...none,
      askCombo: "comma",
      translateHotkey: saved.hotkey,
    });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "Alt+Ctrl+Q" });
    expect(errors()).toEqual([
      "ask_combo: 「翻译」和「AI 助手」不能使用同一个第二键",
      `translate_hotkey: ${saved.hotkey} 已用作听写快捷键`,
      "edit_hotkey: Alt+Ctrl+Q 已用作「AI 助手」的快捷键",
    ]);
    expect(backend.peek().settings).toEqual(saved);
    // The lone key cannot be the key that joins it.
    await backend.invoke("settings_set_mode_keys", { ...none, askCombo: "right_ctrl" });
    await backend.invoke("settings_set_solo_key", { key: "right_ctrl" });
    expect(errors().at(-1)).toBe("solo_key: 「AI 助手」的第二键与主键相同");
    backend.destroy();
  });

  it("the assistant's key follows the lone key until the user chose one", async () => {
    const { backend } = backendWith({});
    const after = async (key: SoloKey, askCombo: SoloCombo, translateCombo: SoloCombo) => {
      await backend.invoke("settings_set_mode_keys", {
        translateCombo,
        askCombo,
        translateSelectionCombo: null,
        translateHotkey: null,
        askHotkey: null,
        translateSelectionHotkey: null,
      });
      await backend.invoke("settings_set_solo_key", { key });
      return backend.peek().settings.ask_combo;
    };
    await backend.invoke("settings_set_solo_key", { key: "right_alt" });
    expect(await after("right_ctrl", "slash", "right_shift")).toBe("space");
    expect(await after("right_alt", "space", "right_shift")).toBe("slash");
    expect(await after("right_ctrl", "space", "right_shift")).toBe("space");
    expect(await after("right_alt", "comma", "right_shift")).toBe("comma");
    expect(await after("right_ctrl", "slash", "space")).toBe("slash");
    backend.destroy();
  });

  it("the recommended keys change nothing else, and the state says when they are in force", async () => {
    const { backend, events } = backendWith({ theme: "graphite" });
    expect(backend.peek().recommended_keys).toBe(false);
    const before = backend.peek().settings;
    await backend.invoke("settings_apply_recommended_keys");
    expect(backend.peek().recommended_keys).toBe(true);
    expect(backend.peek().settings).toEqual({
      ...before,
      activation: "toggle",
      solo_key: "right_alt",
      translate_combo: "right_shift",
      ask_combo: "slash",
      translate_selection_combo: "period",
    });
    await backend.invoke("settings_set_solo_key", { key: "mouse_back" });
    expect(backend.peek().recommended_keys).toBe(false);
    expect(events.flatMap((e) => (e.type === "recommended_keys" ? [e.in_force] : []))).toEqual([
      true,
      false,
    ]);
    backend.destroy();
    const phone = new MockBackend({ role: "phone" });
    expect(phone.peek().recommended_keys).toBe(true);
    await phone.invoke("settings_apply_recommended_keys");
    expect(phone.peek().settings.solo_key ?? null).toBeNull();
    phone.destroy();
  });

  it("the page changes one key, or one language, and sends the rest as it is", () => {
    expect(modeKeysOf({ translate_combo: "space", ask_hotkey: "Ctrl+Alt+Q" })).toEqual({
      translateCombo: "space",
      askCombo: null,
      translateSelectionCombo: null,
      translateHotkey: null,
      askHotkey: "Ctrl+Alt+Q",
      translateSelectionHotkey: null,
    });
    expect(addableTargets(["en", "zh", "it"])).toEqual(["ja", "ko", "fr", "de", "es"]);
    const full = Array.from({ length: MAX_TRANSLATE_TARGETS }, (_, i) => `x${String(i)}`);
    expect(addableTargets(full)).toEqual([]);
    expect(withoutTarget(["en", "zh"], "zh", "en")).toEqual({ targets: ["zh"], current: "zh" });
    expect(withoutTarget(["en", "zh"], "en", "en")).toEqual({ targets: ["zh"], current: "zh" });
    expect(withoutTarget(["en"], "en", "en")).toEqual({ targets: ["en"], current: "en" });
  });

  it("the pill's look is saved whole", async () => {
    const { backend } = backendWith();
    const style = { ...defaultOverlayStyle(), layout: "minimal", color: "#0a84ff" } as const;
    await backend.invoke("settings_set_overlay_style", { style });
    expect(backend.peek().settings.overlay_style).toEqual(style);
    backend.destroy();
  });
});

describe("what the takes and their entries are called", () => {
  const sample = sampleHistory(T0).find((e) => e.kind === "dictation");
  if (sample === undefined) throw new Error("the samples have a dictation");
  const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({ ...sample, ...over });
  const question = entry({
    id: "q",
    kind: "ask",
    raw_text: "几点开会",
    text: "十点。",
    refined: true,
    outcome: { kind: "answered" },
  });
  const translation = entry({
    id: "t",
    kind: "translate",
    raw_text: "十点开会",
    text: "The meeting is at ten.",
    refined: true,
    output_language: "en",
  });

  it("every kind has a name in every language", () => {
    for (const locale of LOCALES) {
      const names = TAKE_KINDS.map((kind) => takeKindLabel(kind, locale));
      expect(new Set(names).size).toBe(TAKE_KINDS.length);
    }
    expect(TAKE_KINDS.map((kind) => takeKindLabel(kind))).toEqual([
      "听写",
      "语音编辑",
      "家居指令",
      "翻译",
      "AI 助手",
      "翻译选中文字",
    ]);
  });

  it("the phase line says what the take is for", () => {
    const listening = { phase: "listening", started_at: 0, ready: true, locked: false } as const;
    const refining = { phase: "processing", stage: "refining", started_at: 0 } as const;
    const line = (phase: DictationPhase, kind: TakeKind) =>
      takePhaseLabel({ phase, kind }, 5_000).text;
    expect(line(listening, "translate")).toBe("正在听要翻译的内容… 00:05");
    expect(line(listening, "ask")).toBe("正在听问题或要求… 00:05");
    expect(line(refining, "translate")).toBe("正在翻译…");
    expect(line(refining, "ask")).toBe("正在生成结果…");
    expect(
      line(
        { phase: "replied", question: "q", text: "a", truncated: false, replacement: false },
        "ask",
      ),
    ).toBe("已回答");
    expect(line(refining, "translate_selection")).toBe("正在翻译…");
    const shown = { phase: "replied", question: "十点", text: "Ten o'clock" } as const;
    expect(
      line(
        { ...shown, truncated: false, replacement: true, language: "en" },
        "translate_selection",
      ),
    ).toBe("已翻译，未替换原文");
  });

  it("a failure says what went wrong in the interface's language", () => {
    const text = (kind: TakeKind, code: string, message: string, locale?: "en") =>
      takeFailureText(
        { kind, phase: { phase: "failed", code, message } } as Parameters<
          typeof takeFailureText
        >[0],
        locale,
      );
    expect(text("translate", "translate", "translate: 没有得到译文")).toBe(
      "翻译失败：没有得到译文",
    );
    expect(text("translate", "translate", "translate: 文字过长，内置服务无法翻译", "en")).toBe(
      "Translation failed: the text is too long for the built-in service",
    );
    expect(text("translate", "translate_unavailable", MOCK_TRANSLATE_UNAVAILABLE)).toBe(
      "翻译需要 AI 服务，请在「AI 与模型」的「润色与问答模型」页配置",
    );
    expect(text("ask", "ask_unavailable", MOCK_ASK_UNAVAILABLE)).toBe(
      "AI 助手需要 AI 服务，请在「AI 与模型」的「润色与问答模型」页配置",
    );
    expect(text("ask", "refine", "refine: 没有得到回答")).toBe("未能完成：没有得到结果");
    expect(text("ask", "refine", "refine: 没有得到回答", "en")).toBe(
      "Could not finish: the service returned nothing",
    );
    expect(text("ask", "selection_too_long", "edit: 2001")).toContain("选中的文字超过 2000 字");
  });

  it("a question's entry shows the question and the answer, a translation's both languages", () => {
    expect(outcomeLabel(question.outcome)).toEqual({ text: "已显示结果", tone: "ok" });
    expect(historyTextLabels(question)).toEqual({ raw: "问题", text: "回答" });
    // A question that changed the selection is still a question: what was asked, what came of it.
    expect(
      historyTextLabels(
        entry({ ...question, edit: { instruction: "译成英文", selection: "十点" } }),
      ),
    ).toEqual({ raw: "问题", text: "回答" });
    expect(historyTextLabels(translation)).toEqual({
      raw: "识别的原文",
      text: "译文（English）",
    });
    expect(historyTextLabels({ ...translation, kind: "translate_selection" })).toEqual({
      raw: "选中的原文",
      text: "译文（English）",
    });
    // An entry without its target, and a language this build has no name for.
    expect(historyTextLabels({ ...translation, output_language: undefined }).text).toBe("译文");
    expect(historyTextLabels({ ...translation, output_language: "eo" }, "en").text).toBe(
      "Translation (eo)",
    );
    // A translation that came to nothing has only what was recognised.
    expect(historyTextLabels({ ...translation, refined: false, text: "十点，开会" })).toEqual({
      raw: "识别的原文",
      text: "识别的原文",
    });
    expect(historyTextLabels(entry({ refined: false, raw_text: "一", text: "一" }))).toEqual({
      raw: "原文",
      text: "原文",
    });
    const shown = phoneHistoryText(question, undefined, "raw");
    expect([shown.text, shown.views.map((v) => v.label)]).toEqual(["几点开会", ["回答", "问题"]]);
  });

  it("regression: a translation and a question are named in the history, a dictation is not", () => {
    expect(TAKE_KINDS.map((kind) => historyKindLabel(kind))).toEqual([
      undefined,
      "编辑",
      "家居指令",
      "翻译",
      "AI 助手",
      "翻译选中文字",
    ]);
    expect(historyKindLabel("ask", "en")).toBe("Assistant");
  });

  it("an answer replaced the selection only when it was written over it", () => {
    const edit = { instruction: "译成英文", selection: "十点" };
    const pasted = { kind: "inserted", via: "paste" } as const;
    expect(replacedSelection({ ...question, edit, outcome: pasted })).toBe(true);
    expect(
      replacedSelection({ ...question, edit, outcome: { ...pasted, check: "unconfirmed" } }),
    ).toBe(true);
    // Not written into the field, copied for another window, only shown, and a voice edit.
    expect(
      [
        { ...question, edit, outcome: { ...pasted, check: "not_written" as const } },
        { ...question, edit, outcome: { kind: "clipboard" as const, reason: "x" } },
        question,
        { ...question, kind: "edit" as const, edit, outcome: pasted },
      ].map(replacedSelection),
    ).toEqual([false, false, false, false]);
  });

  it("a translation counts as a dictation, a question does not; neither is 未写入 for being shown", () => {
    expect([translation, question].map(countsForStats)).toEqual([true, false]);
    // Nothing was said for the translation of a selection; it is listed with the other translations.
    const selected = entry({
      id: "s",
      kind: "translate_selection",
      outcome: { kind: "answered" },
    });
    expect([countsForStats(selected), fixScope(selected, "desktop").kind]).toEqual([false, "none"]);
    const listed = historyPageOf([selected, question, translation], {
      limit: 10,
      kind: "translate",
    });
    expect(listed.entries.map((e) => e.id)).toEqual(["s", translation.id]);
    const failed = entry({ id: "f", kind: "translate", outcome: { kind: "failed", reason: "x" } });
    const page = historyPageOf([question, translation, failed], { limit: 10, failed: true });
    expect(page.entries.map((e) => e.id)).toEqual(["f"]);
    expect([fixScope(question, "desktop").kind, fixScope(translation, "desktop").kind]).toEqual([
      "none",
      fixScope(entry({ output_language: "en" }), "desktop").kind,
    ]);
  });
});
