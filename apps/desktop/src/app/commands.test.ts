import { THEME_IDS, createTranslator, zhT } from "@voltip/shared";
import { MockBackend, phoneIdentity } from "@voltip/shared/mock";
import { filterCommands } from "@voltip/ui";
import { buildCommands, historyCommands, settingCommands } from "./commands";
import { AI_ROUTE, SETTINGS_ROUTE, SPEECH_ROUTE } from "./router";

function deps(overrides: Partial<Parameters<typeof buildCommands>[0]> = {}) {
  const backend = new MockBackend();
  return {
    state: backend.peek(),
    resolvedTheme: "light" as const,
    systemDark: false,
    navigate: vi.fn(),
    setTheme: vi.fn(),
    toast: vi.fn(),
    dictate: vi.fn(),
    copyLast: vi.fn(),
    clearHistory: vi.fn(),
    checkUpdate: vi.fn(),
    toggleSidebar: vi.fn(),
    sidebarHidden: false,
    openGuide: vi.fn(),
    i18n: zhT,
    ...overrides,
  };
}

describe("buildCommands", () => {
  it("regression: lists actions, then pages, then settings, and the themes behind one entry", () => {
    // Eleven themes came first, so nothing else was on the first screen.
    const toast = vi.fn<(message: string) => void>();
    const d = deps({ toast });
    const items = buildCommands(d);
    expect([...new Set(items.map((i) => i.group))]).toEqual(["动作", "前往", "设置"]);
    expect(items[0]?.id).toBe("dictate");
    expect(items.filter((i) => i.id.startsWith("theme-"))).toEqual([]);
    const themes = items.find((i) => i.id === "themes");
    expect(themes).toMatchObject({ label: "更换主题…", hint: "澄空", group: "设置" });
    const inside = themes?.children ?? [];
    expect(inside.map((i) => i.swatch)).toEqual([undefined, ...THEME_IDS]);
    expect(inside.find((i) => i.id === "theme-glass")?.hint).toBe("当前");
    expect(inside.find((i) => i.id === "theme-light")?.hint).toBeUndefined();
    expect(inside.find((i) => i.id === "theme-dark")?.hint).toBeUndefined();
    expect(inside.find((i) => i.id === "theme-system")?.hint).toBe("系统：澄空");
    for (const item of [...items, ...inside]) item.run();
    expect(d.dictate).toHaveBeenCalledTimes(1);
    expect(d.copyLast).toHaveBeenCalledTimes(1);
    expect(d.clearHistory).toHaveBeenCalledTimes(1);
    expect(d.setTheme).toHaveBeenCalledWith("graphite", false);
    expect(d.setTheme).toHaveBeenCalledWith("glass", true);
    expect(d.navigate).toHaveBeenCalledWith({ name: "rules", compose: true });
    expect(d.navigate).toHaveBeenCalledWith({ name: "history" });
    expect(d.navigate).toHaveBeenCalledWith({ name: "devices" });
    // The same group as `Ctrl ,`, the sidebar and the tray.
    expect(d.navigate).toHaveBeenCalledWith(SETTINGS_ROUTE);
    expect(items.find((i) => i.id === "nav-settings")).toMatchObject({
      label: "设置",
      keys: "Ctrl ,",
    });
    // regression (2026-09-28): 语音模型, 润色与问答模型 and 反馈 are pages, each with its own entry.
    expect(d.navigate).toHaveBeenCalledWith(SPEECH_ROUTE);
    expect(d.navigate).toHaveBeenCalledWith(AI_ROUTE);
    expect(d.navigate).toHaveBeenCalledWith({ name: "feedback" });
    expect(items.find((i) => i.id === "nav-engines")).toMatchObject({
      label: "语音模型",
      icon: "wave",
    });
    expect(items.find((i) => i.id === "nav-ai")).toMatchObject({
      label: "润色与问答模型",
      icon: "sparkles",
    });
    expect(items.find((i) => i.id === "nav-feedback")).toMatchObject({
      label: "反馈",
      icon: "chat",
    });
    // Every page of the sidebar is here, under the sidebar's own name and glyph; the group's name
    // says 前往 once, and a search for it still finds them all.
    const pages = items.filter((i) => i.id.startsWith("nav-"));
    expect(new Set(pages.map((i) => i.group))).toEqual(new Set(["前往"]));
    for (const { label } of pages) expect(label).not.toContain("前往");
    expect(filterCommands(items, "前往").map((i) => i.id)).toEqual(pages.map((i) => i.id));
    expect(filterCommands(items, "前往 规则").map((i) => i.id)).toEqual(["nav-rules"]);
    for (const [id, label, icon] of [
      ["nav-home", "首页", "home"],
      ["nav-history", "历史记录", "history"],
      ["nav-dictionary", "词典", "book"],
      ["nav-rules", "规则", "sliders"],
      ["nav-devices", "手机", "phone"],
    ])
      expect(items.find((i) => i.id === id)).toMatchObject({ label, icon });
    expect(d.navigate).toHaveBeenCalledWith({ name: "home" });
    expect(d.navigate).toHaveBeenCalledWith({ name: "dictionary" });
    expect(d.navigate).toHaveBeenCalledWith({ name: "rules" });
    expect(d.navigate).toHaveBeenCalledWith({ name: "onboarding", step: 1 });
    expect(items.find((i) => i.id === "onboarding")).toMatchObject({ label: "设置向导" });
    // What the title bar and 关于 do, and the guide.
    expect(d.checkUpdate).toHaveBeenCalledTimes(1);
    expect(d.toggleSidebar).toHaveBeenCalledTimes(1);
    expect(d.openGuide).toHaveBeenCalledTimes(1);
    expect(items.find((i) => i.id === "sidebar")).toMatchObject({
      label: "隐藏侧栏",
      keys: "Ctrl B",
    });
    expect(
      buildCommands(deps({ sidebarHidden: true })).find((i) => i.id === "sidebar")?.label,
    ).toBe("显示侧栏");
    // Deleting everything is the last of the actions.
    expect(items.filter((i) => i.group === "动作").at(-1)?.id).toBe("clear-history");
    expect(items[items.findIndex((i) => i.id === "nav-home") - 1]?.id).toBe("clear-history");
    expect(toast).toHaveBeenCalledTimes(THEME_IDS.length + 1);
    for (const [message] of toast.mock.calls) expect(message).toMatch(/^主题已切换/);
    expect(items.map((i) => i.group)).not.toContain("BRIDGE");
  });

  it("regression: the palette has no Bridge & MCP entries", () => {
    const items = buildCommands(deps());
    // Windows test 2026-09-25: the feature is being removed, so no command may name or control it.
    expect(items.find((i) => i.id === "bridge-pause")).toBeUndefined();
    for (const item of items) {
      expect(
        `${item.group} ${item.label} ${item.hint ?? ""} ${item.disabledHint ?? ""}`,
      ).not.toMatch(/Bridge|MCP|Hook|Claude Code|OpenCode/i);
    }
  });

  it("regression: 开始听写 names the key the home page names, and the chord second", () => {
    // The palette wrote 「Ctrl Alt Space」 while the home page said 「按住 右 Alt 说话」.
    const backend = new MockBackend({
      settings: { hotkey: "Ctrl+Alt+Space", solo_key: "right_alt" },
    });
    const state = backend.peek();
    const dictate = (over: Partial<typeof state> = {}) =>
      buildCommands(deps({ state: { ...state, ...over } })).find((i) => i.id === "dictate");
    expect(dictate()).toMatchObject({
      keys: ["右 Alt"],
      otherKeys: ["Ctrl", "Alt", "Space"],
    });
    // The lone key is not watched: the chord alone, as on the home page.
    expect(dictate({ hotkey: { ...state.hotkey, solo_error: "被占用" } })).toMatchObject({
      keys: ["Ctrl", "Alt", "Space"],
    });
    expect(dictate({ hotkey: { ...state.hotkey, solo_error: "被占用" } })?.otherKeys).toBe(
      undefined,
    );
    // Neither works: no key is named.
    expect(
      dictate({ hotkey: { ...state.hotkey, solo_error: "被占用", error: "被占用" } })?.keys,
    ).toBeUndefined();
    // A take that goes on after the key was let go: the key that ends it.
    expect(
      dictate({
        dictation: {
          session: 1,
          phase: { phase: "listening", started_at: 0, ready: true, locked: true },
          kind: "dictation",
        },
      }),
    ).toMatchObject({ label: "停止听写", keys: ["右 Alt"], otherKeys: ["Ctrl", "Alt", "Space"] });
  });

  it("regression: dictation, copy-last and clear-history are real actions that follow the core's state", () => {
    const backend = new MockBackend({
      identity: phoneIdentity(),
      settings: { follow_system_theme: true, hotkey: "Ctrl+Shift+D" },
    });
    const d = deps({ state: backend.peek(), systemDark: true });
    const items = buildCommands(d);
    const dictate = items.find((i) => i.id === "dictate");
    expect(dictate).toMatchObject({
      label: "开始听写",
      icon: "mic",
      keys: ["Ctrl", "Shift", "D"],
    });
    expect(dictate?.otherKeys).toBeUndefined();
    expect(dictate?.disabled).toBeFalsy();
    const copy = items.find((i) => i.id === "copy-last");
    expect(copy?.disabled).toBe(false);
    expect(copy?.hint).toMatch(/^\d+ 字$/);
    const clear = items.find((i) => i.id === "clear-history");
    expect(clear?.hint).toBe(`${backend.peek().history_recent.length} 条`);
    for (const item of items)
      expect(`${item.hint ?? ""} ${item.disabledHint ?? ""}`).not.toMatch(/第二阶段|尚未接入/);
    expect(d.toast).not.toHaveBeenCalled();
    const themes = items.find((i) => i.id === "themes");
    expect(themes?.hint).toBe("跟随系统");
    expect(themes?.children?.find((i) => i.id === "theme-system")?.hint).toBe("系统：夜空 · 当前");
    expect(themes?.children?.find((i) => i.id === "theme-light")?.hint).toBeUndefined();
    // While listening the entry becomes 停止听写; while processing it is disabled with a reason.
    const listening = buildCommands(
      deps({
        state: {
          ...backend.peek(),
          dictation: {
            session: 1,
            phase: { phase: "listening", started_at: 0, ready: true, locked: false },
            kind: "dictation",
          },
        },
      }),
    ).find((i) => i.id === "dictate");
    expect(listening).toMatchObject({ label: "停止听写", icon: "stop" });
    const processing = buildCommands(
      deps({
        state: {
          ...backend.peek(),
          dictation: {
            session: 1,
            phase: { phase: "processing", stage: "transcribing", started_at: 0 },
            kind: "dictation",
          },
        },
      }),
    ).find((i) => i.id === "dictate");
    expect(processing?.disabled).toBe(true);
    expect(processing?.disabledHint).toBe("上一段录音仍在识别或写入，请稍候");
    // With no history both history actions are disabled with a plain reason.
    const empty = buildCommands(
      deps({ state: { ...backend.peek(), history_recent: [], history_total: 0 } }),
    );
    for (const id of ["copy-last", "clear-history"]) {
      const item = empty.find((i) => i.id === id);
      expect(item?.disabled).toBe(true);
      expect(item?.disabledHint).toBe("历史记录为空");
    }
    expect(empty.find((i) => i.id === "copy-last")?.hint).toBe("历史为空");
  });
});

describe("buildCommands in English", () => {
  it("regression: every palette entry, hint and toast follows the translator", () => {
    const toast = vi.fn<(message: string) => void>();
    const d = deps({ toast, i18n: createTranslator("en"), systemDark: true });
    const items = buildCommands(d);
    expect([...new Set(items.map((i) => i.group))]).toEqual(["Actions", "Go to", "Settings"]);
    const inside = items.find((i) => i.id === "themes")?.children ?? [];
    expect(inside.find((i) => i.id === "theme-glass")?.hint).toBe("current");
    expect(inside.find((i) => i.id === "theme-system")?.hint).toBe("System: Night Sky");
    expect(items.find((i) => i.id === "dictate")?.label).toBe("Start dictating");
    expect(items.find((i) => i.id === "clear-history")?.hint).toMatch(/^\d+ entries$/);
    for (const item of [...items, ...inside]) item.run();
    for (const [message] of toast.mock.calls) expect(message).toMatch(/^Theme switched/);
    const text = [...items, ...inside].flatMap((i) => [
      i.group,
      i.label,
      i.path ?? "",
      i.keywords ?? "",
      i.hint ?? "",
      i.disabledHint ?? "",
    ]);
    expect(text.filter((s) => /[一-鿿]/.test(s))).toEqual([]);
  });
});

describe("historyCommands", () => {
  const NOW = new Date(2026, 11, 23, 12).getTime();
  const entries = Array.from({ length: 8 }, (_, i) => ({
    ...(new MockBackend().peek().history_recent[0] ?? expect.fail("no entry")),
    id: `00000000-0000-4000-8000-00000000000${i}`,
    at_ms: NOW - i * 60_000,
    text: `第 ${i} 条 helper`,
  }));

  it("regression: a word of two letters finds the takes it is in, the newest five, and leads to all of them", async () => {
    // 「搜索」 in the sidebar found commands only: a word out of the history had no result.
    const backend = new MockBackend({ now: () => NOW, history: entries });
    const query = vi.spyOn(backend, "historyQuery");
    const d = { ...deps(), backend, now: NOW };
    expect(await historyCommands("h", d)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    const found = await historyCommands(" helper ", d);
    expect(query).toHaveBeenCalledWith({ query: "helper", limit: 5 });
    expect(found.map((i) => i.group)).toEqual(Array.from({ length: 6 }, () => "历史记录"));
    expect(found[0]).toMatchObject({ label: "第 0 条 helper", hint: "12:00" });
    found[0]?.run();
    expect(d.navigate).toHaveBeenLastCalledWith({ name: "history", filter: entries[0]?.id });
    expect(found[5]).toMatchObject({ label: "在历史记录中查看全部", hint: "8 条" });
    found[5]?.run();
    expect(d.navigate).toHaveBeenLastCalledWith({ name: "history", query: "helper" });
    expect(await historyCommands("没有的词", d)).toEqual([]);
  });

  it("regression: thousands of entries are counted with a separator, as the history counts them", () => {
    const backend = new MockBackend();
    const state = { ...backend.peek(), history_total: 1204 };
    const clear = buildCommands({ ...deps(), state }).find((item) => item.id === "clear-history");
    expect(clear?.hint).toBe("1,204 条");
  });

  it("regression: an answer is named by its words, without the marks that format them", async () => {
    const backend = new MockBackend({
      now: () => NOW,
      history: entries
        .slice(0, 1)
        .map((e) => ({ ...e, kind: "ask" as const, text: "**helper**：\n\n- 见 `lib.rs`" })),
    });
    const found = await historyCommands("helper", { ...deps(), backend, now: NOW });
    expect(found[0]?.label).toBe("helper： 见 lib.rs");
  });

  it("says when a take was in the interface's language", async () => {
    const backend = new MockBackend({
      now: () => NOW,
      history: entries.map((e, i) => ({ ...e, at_ms: NOW - i * 86_400_000 })),
    });
    const d = { ...deps({ i18n: createTranslator("en") }), backend, now: NOW };
    const hints = (await historyCommands("helper", d)).map((i) => i.hint);
    expect(hints).toEqual([
      "12:00",
      "12-22 12:00",
      "12-21 12:00",
      "12-20 12:00",
      "12-19 12:00",
      "8 entries",
    ]);
  });

  it("has nothing to say when the history cannot be read", async () => {
    const backend = new MockBackend();
    vi.spyOn(backend, "historyQuery").mockRejectedValue(new Error("locked"));
    expect(await historyCommands("helper", { ...deps(), backend, now: NOW })).toEqual([]);
  });
});

describe("settingCommands", () => {
  it("finds the settings a word stands for, with where each is and its value, and opens its row", () => {
    const d = deps();
    const [first] = settingCommands("主题", d);
    expect(first).toMatchObject({
      id: "setting-theme",
      group: "设置",
      label: "主题",
      detail: "通用与外观 › 界面语言与主题",
      hint: "澄空",
    });
    first?.run();
    expect(d.navigate).toHaveBeenLastCalledWith({
      name: "settings",
      section: "general",
      anchor: "theme",
    });
    // A former name finds it too, and a setting of a page of the main window opens that page.
    const trim = settingCommands("VAD", d).find((i) => i.id === "setting-vad_trim");
    expect(trim).toMatchObject({ label: "静音裁剪", detail: "AI 与模型 › 本机模型" });
    trim?.run();
    expect(d.navigate).toHaveBeenLastCalledWith({
      name: "speech",
      section: "local",
      anchor: "vad_trim",
    });
    expect(settingCommands("   ", d)).toEqual([]);
  });

  it("leaves the value out where there is none to show", () => {
    const items = settingCommands("导出备份", deps());
    expect(items[0]).toMatchObject({ id: "setting-backup_export" });
    expect(items[0]).not.toHaveProperty("hint");
  });
});
