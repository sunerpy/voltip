// The settings catalogue and its search (docs/frontend.md §4). That every anchor exists on the
// desktop's pages is checked where the pages are (apps/desktop/src/pages/settings/catalog.test.tsx).
import { describe, expect, it } from "vitest";
import { LOCALES, type MessageKey, createTranslator, lookup, MESSAGES } from "./i18n";
import { MockBackend } from "./mock-backend";
import {
  OVERLAY_FIXED_WAVES,
  type OverlayStyle,
  PROVIDER_IDS,
  type UiState,
  defaultOverlayStyle,
} from "./schema";
import {
  DEFAULT_SETTINGS_GROUP,
  SETTINGS_CATALOG,
  SETTINGS_GROUP_IDS,
  SETTINGS_PAGES,
  SETTINGS_PARTS,
  SETTINGS_SECTION_IDS,
  SETTINGS_SUBPAGE_IDS,
  type SettingEntry,
  type SettingsPartId,
  changedSettings,
  isSettingsSection,
  isSettingsSubpage,
  partLabel,
  searchSettings,
  sectionOfPage,
  settingHit,
  settingKeywords,
  settingLocation,
  settingsFor,
  summaryText,
} from "./settings-catalog";
import {
  homeSetUp,
  listening,
  minutesLabel,
  overlayStyleRows,
  soloKeyLabel,
} from "./settings-values";

const zh = createTranslator("zh-CN");
const en = createTranslator("en");

function desktop(change: (state: UiState) => void = () => undefined): UiState {
  const state = new MockBackend().peek();
  change(state);
  return state;
}

function phone(change: (state: UiState) => void = () => undefined): UiState {
  const state = new MockBackend({ role: "phone" }).peek();
  change(state);
  return state;
}

const found = (query: string, state = desktop(), i18n = zh) =>
  searchSettings(query, { platform: "desktop", state, i18n }).map((h) => h.entry.id);

describe("settings catalogue", () => {
  it("has the five groups in order, then 关于与更新, and opens on 通用与外观", () => {
    expect(SETTINGS_GROUP_IDS.map((id) => zh.t(`settings.group.${id}`))).toEqual([
      "说话",
      "AI 与模型",
      "通用与外观",
      "隐私与数据",
      "连接",
    ]);
    expect(SETTINGS_SECTION_IDS).toEqual([...SETTINGS_GROUP_IDS, "about"]);
    expect(zh.t("settings.group.about")).toBe("关于与更新");
    expect(DEFAULT_SETTINGS_GROUP).toBe("general");
    expect(isSettingsSection("speak")).toBe(true);
    expect(isSettingsSection("about")).toBe(true);
    expect(isSettingsSection("hotkey")).toBe(false);
  });

  it("reads each page in parts, in this order", () => {
    const partsOf = (section: string) =>
      (Object.keys(SETTINGS_PARTS) as SettingsPartId[])
        .filter((id) => SETTINGS_PARTS[id].section === section)
        .map((id) => zh.t(partLabel(id)));
    expect(partsOf("speak")).toEqual(["按键", "麦克风与录音", "识别语言与文字", "写入方式"]);
    expect(partsOf("ai")).toEqual(["服务商与模型", "AI 润色", "场景", "词典与规则"]);
    expect(partsOf("general")).toEqual([
      "界面语言与主题",
      "窗口显示",
      "悬浮窗",
      "启动与关闭",
      "向导与还原",
    ]);
    expect(partsOf("data")).toEqual(["历史", "录音", "发送给 AI 的上下文", "备份"]);
    // 悬浮球 is the phone's alone: it has no entry, and so no part, on the desktop.
    expect(partsOf("connect")).toEqual(["手机", "悬浮球", "网络代理", "服务与集成"]);
    const onDesktop = SETTINGS_CATALOG.filter((e) => e.platforms.includes("desktop"));
    expect(onDesktop.some((e) => e.part === "bubble")).toBe(false);
  });

  it("keeps the second-level pages of 连接 inside the settings", () => {
    expect(SETTINGS_SUBPAGE_IDS).toEqual(["service", "mcp", "smart_home"]);
    expect(SETTINGS_SUBPAGE_IDS.map(sectionOfPage)).toEqual(["connect", "connect", "connect"]);
    const inside = Object.entries(SETTINGS_PAGES).filter(([, page]) => page.kind === "settings");
    expect(inside.map(([id]) => id)).toEqual(SETTINGS_SUBPAGE_IDS);
    expect(isSettingsSubpage("mcp")).toBe(true);
    expect(isSettingsSubpage("speech")).toBe(false);
    const misplaced = SETTINGS_CATALOG.filter(
      (e) => e.page !== undefined && SETTINGS_PAGES[e.page].part !== e.part,
    );
    expect(misplaced).toEqual([]);
  });

  it("gives every setting one place: no id twice, no row in two parts", () => {
    const ids = SETTINGS_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const places = new Map<string, Set<string>>();
    for (const e of SETTINGS_CATALOG)
      places.set(e.anchor, (places.get(e.anchor) ?? new Set()).add(`${e.part}/${e.page ?? ""}`));
    for (const [anchor, at] of places)
      // `providers` and `fallback` are the same section of two pages, one per service.
      expect({ anchor, n: at.size }).toEqual({
        anchor,
        n: anchor === "providers" || anchor === "fallback" ? 2 : 1,
      });
  });

  it("lists the entries in the parts' order, and every page has some on either device", () => {
    const parts = Object.keys(SETTINGS_PARTS);
    const order = SETTINGS_CATALOG.map((e) => parts.indexOf(e.part));
    const sorted = [...order];
    sorted.sort((a, b) => a - b);
    expect(order).toEqual(sorted);
    for (const platform of ["desktop", "phone"] as const) {
      const sections = new Set(
        SETTINGS_CATALOG.filter((e) => e.platforms.includes(platform)).map(
          (e) => SETTINGS_PARTS[e.part].section,
        ),
      );
      expect([...sections]).toEqual([...SETTINGS_SECTION_IDS]);
    }
  });

  it("has a label, keywords and a value in every language", () => {
    const state = desktop((s) => {
      s.settings.recording.source = "mixed";
      s.settings.activation = "hold_or_toggle";
    });
    for (const locale of LOCALES) {
      const i18n = createTranslator(locale);
      for (const entry of SETTINGS_CATALOG) {
        const words = lookup(MESSAGES[locale], settingKeywords(entry));
        expect({ id: entry.id, words: typeof words === "string" && words.length > 0 }).toEqual({
          id: entry.id,
          words: true,
        });
        const hit = settingHit(entry, state, i18n);
        // A missing key would show as itself.
        for (const text of [hit.label, hit.location, hit.value ?? "x"]) {
          expect(text).not.toMatch(/^[a-z][A-Za-z]*(\.[A-Za-z_]+)+$/);
          expect(text.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("says where a setting is", () => {
    const at = (id: SettingEntry["id"]) => {
      const entry = SETTINGS_CATALOG.find((e) => e.id === id);
      return entry === undefined ? undefined : settingLocation(entry, "zh-CN");
    };
    expect(at("microphone")).toBe("说话 › 麦克风与录音");
    expect(at("inject")).toBe("说话 › 写入方式");
    expect(at("speech_providers")).toBe("AI 与模型 › 语音模型");
    expect(at("mcp")).toBe("连接 › AI 工具接入");
    // 关于与更新 has no parts of its own.
    expect(at("version")).toBe("关于与更新");
  });

  it("names a part after what the phone has in it", () => {
    const at = (id: SettingEntry["id"]) => {
      const entry = SETTINGS_CATALOG.find((e) => e.id === id);
      return entry === undefined ? undefined : settingLocation(entry, "zh-CN", "phone");
    };
    expect(at("phone_talk")).toBe(`说话 › ${zh.t("mobile.settings.part.talk")}`);
    expect(at("max_minutes")).toBe(`说话 › ${zh.t("mobile.settings.part.recording")}`);
    expect(at("device_name")).toBe(`连接 › ${zh.t("mobile.settings.part.computers")}`);
    expect(at("bubble")).toBe("连接 › 悬浮球");
    expect(at("language")).toBe("说话 › 识别语言与文字");
  });
});

describe("settings search", () => {
  it("finds the settings by today's words", () => {
    expect(found("Groq")).toEqual(["speech_providers", "ai_providers"]);
    expect(found("密钥")).toEqual(
      expect.arrayContaining(["keys", "speech_providers", "ai_providers"]),
    );
    expect(found("繁体")[0]).toBe("chinese_script");
    // The keys and the languages of a translation first, then what the AI polish writes in.
    expect(found("翻译")).toEqual([
      "translate_combo",
      "translate_hotkey",
      "translate_selection_combo",
      "translate_selection_hotkey",
      "translate_targets",
      "output_language",
    ]);
    expect(found("语音翻译")).toEqual(["translate_combo", "translate_hotkey"]);
    expect(found("选文翻译")).toEqual(["translate_selection_combo", "translate_selection_hotkey"]);
    expect(found("粘贴")).toEqual(
      expect.arrayContaining(["inject", "clipboard_after", "switched_window", "insert_check"]),
    );
    expect(found("上限")).toEqual(
      expect.arrayContaining(["max_minutes", "usage", "asr_fallback", "history_keep"]),
    );
    expect(found("麦克风").slice(0, 2)).toEqual(["microphone", "microphone_test"]);
    expect(found("候补")).toEqual(expect.arrayContaining(["asr_fallback", "llm_fallback"]));
    // The built-in service recognises; the polish has none (docs/dictation.md §3.19).
    expect(found("内置服务")).toEqual(["speech_providers", "usage"]);
  });

  it("lists every kind of language for 语言", () => {
    expect(new Set(found("语言").slice(0, 5))).toEqual(
      new Set(["chinese_script", "language", "locale", "output_language", "translate_targets"]),
    );
  });

  it("finds the keys of a translation and the assistant, how a take is held, and the pill's look", () => {
    const question = ["ask_combo", "ask_hotkey"];
    expect(found("AI 助手").slice(0, 2)).toEqual(question);
    expect(found("提问")).toEqual(question);
    // The page of the models that answer has the word in its name.
    expect(found("问答")).toEqual(expect.arrayContaining(["ai_providers", ...question]));
    expect(found("第二键")).toEqual(
      expect.arrayContaining(["translate_combo", "ask_combo", "recommended_keys"]),
    );
    for (const words of ["说话方式", "按一下", "按住", "切换"])
      expect({ words, ids: found(words) }).toEqual({
        words,
        ids: expect.arrayContaining(["activation"]),
      });
    expect(found("切换")).toEqual(expect.arrayContaining(["translate_combo", "ask_combo"]));
    // 「还没有设置主键」 is why a second key does nothing: the word leads to the key it means.
    expect(found("主键")).toEqual(expect.arrayContaining(["solo_key", "recommended_keys"]));
    expect(found("主鍵", desktop(), createTranslator("zh-TW"))).toContain("solo_key");
    expect(found("main key", desktop(), en)).toContain("solo_key");
    expect(found("目标语言")).toEqual(["translate_targets"]);
    expect(found("推荐按键")).toEqual(["recommended_keys"]);
    expect(found("悬浮窗样式")).toEqual(["overlay_layout"]);
    expect(found("波形")).toEqual(["overlay_wave"]);
    expect(found("悬浮窗 颜色")[0]).toBe("overlay_color");
    // In the other languages by their own words.
    expect(found("question", desktop(), en)).toEqual(expect.arrayContaining(question));
    expect(found("目標語言", desktop(), createTranslator("zh-TW"))).toEqual(["translate_targets"]);
  });

  it("lists a voice edit right after the question's keys, and finds it by its names", () => {
    const keys = SETTINGS_CATALOG.filter((e) => e.part === "keys").map((e) => e.id);
    expect(keys.slice(keys.indexOf("ask_combo"), keys.indexOf("ask_combo") + 4)).toEqual([
      "ask_combo",
      "ask_hotkey",
      "edit_hotkey",
      "recommended_keys",
    ]);
    expect(found("语音编辑")).toEqual(["edit_hotkey"]);
    expect(found("编辑选中")).toEqual(["edit_hotkey"]);
    expect(found("编辑选中文本")).toEqual(["edit_hotkey"]);
    for (const words of ["語音編輯", "編輯選取"])
      expect(found(words, desktop(), createTranslator("zh-TW"))).toContain("edit_hotkey");
    for (const words of ["voice edit", "edit selected text"])
      expect(found(words, desktop(), en)).toContain("edit_hotkey");
  });

  it("finds them by their old names", () => {
    expect(found("热键")).toContain("hotkey");
    expect(found("录制内容")).toEqual(["source"]);
    expect(found("输入设备")).toContain("microphone");
    expect(found("识别设置")).toEqual(
      expect.arrayContaining(["chinese_script", "output_mode", "vad_trim"]),
    );
    expect(found("隐私与历史")).toContain("history_record");
    expect(found("外观")).toEqual(expect.arrayContaining(["theme", "font_size", "overlay"]));
    expect(found("管理预设")).toEqual(["presets"]);
    expect(found("自动更新")).toEqual(["auto_update"]);
  });

  it("regression: finds a control by the name its page gives it, in every language", () => {
    const named: [MessageKey, SettingEntry["id"]][] = [
      ["engines.fallback.title", "asr_fallback"],
      ["engines.fallback.toggle", "llm_fallback"],
      ["fallbackOutage.toggle", "asr_fallback"],
      ["engines.chat.maxTokens", "ai_providers"],
      ["settings.brief.privacy.keep", "history_keep"],
      ["settings.brief.privacy.recordings.limit", "recordings_limit"],
      ["settings.brief.privacy.recordings.size", "recordings_size"],
      ["settings.network.mode", "proxy"],
      ["settings.network.server", "proxy"],
      ["settings.network.noProxy", "proxy"],
      ["settings.service.enable", "service"],
      ["settings.mcp.enable", "mcp"],
      ["settings.mcp.port", "mcp"],
      ["settings.smartHome.token", "smart_home"],
    ];
    const missed = LOCALES.flatMap((locale) => {
      const i18n = createTranslator(locale);
      return named.flatMap(([key, id]) => {
        const name = i18n.t(key);
        return found(name, desktop(), i18n).includes(id) ? [] : [`${locale} ${name} → ${id}`];
      });
    });
    expect(missed).toEqual([]);
    // Each limit of the kept recordings leads to its own row.
    expect(found("最多占用")).toEqual(["recordings_size"]);
    expect(found("最多保留")).toEqual(["recordings_limit"]);
  });

  it("knows every provider that offers a service, by name", () => {
    for (const id of PROVIDER_IDS) {
      const name = zh.t(`engines.provider.${id}`);
      const hits = found(name);
      expect({
        name,
        hit: hits.includes("speech_providers") || hits.includes("ai_providers"),
      }).toEqual({ name, hit: true });
    }
  });

  it("ignores case, width and the blanks around Latin words, and wants every word", () => {
    expect(found("groq")).toEqual(found("Ｇｒｏｑ"));
    expect(found("AI润色")).toEqual(expect.arrayContaining(["refine"]));
    expect(found("  候补   识别 ")[0]).toBe("asr_fallback");
    expect(found("候补 主题")).toEqual([]);
    expect(found("   ")).toEqual([]);
    expect(found("zzz")).toEqual([]);
  });

  it("takes English words in a Chinese interface, after the Chinese hits", () => {
    expect(found("hotkey")).toContain("hotkey");
    expect(found("theme")).toContain("theme");
    expect(found("hotkey", desktop(), en)[0]).toBe("hotkey");
  });

  it("ranks a label that starts with the word before one that has it and before a keyword", () => {
    const ids = found("剪贴板");
    // 「写入后剪贴板」 has it in the label; 「写入位置」 only in its keywords.
    expect(ids.indexOf("clipboard_after")).toBeLessThan(ids.indexOf("inject"));
    expect(found("录音")[0]).toBe("activation");
  });

  it("regression: a part's own name lists its settings before those that only mention it", () => {
    const pill = ["overlay", "overlay_layout", "overlay_wave", "overlay_color", "overlay_surface"];
    expect(found("悬浮窗").slice(0, pill.length)).toEqual(pill);
    expect(found("悬浮窗")).toContain("result_cards_stay");
    // A label that has the words still comes before the part.
    expect(found("主题")[0]).toBe("theme");
  });

  it("lists the dictation shortcut first for “shortcut”, ahead of what this computer supports", () => {
    // Where the shortcuts reach every window the settings have no such section.
    expect(found("shortcut", desktop(), en)).not.toContain("shortcut_support");
    const wayland = desktop((s) => {
      if (s.hotkey.capabilities) s.hotkey.capabilities.global = false;
    });
    const ids = found("shortcut", wayland, en);
    expect(ids[0]).toBe("hotkey");
    expect(ids).toContain("shortcut_support");
  });

  it("leaves out what the page does not show now", () => {
    expect(found("回声")).toEqual(["source"]);
    const mixed = desktop((s) => {
      s.settings.recording.source = "mixed";
    });
    expect(found("回声", mixed)).toEqual(expect.arrayContaining(["source", "echo_cancel"]));
    const noService = desktop((s) => {
      s.serve.available = false;
      s.mcp.available = false;
    });
    expect(found("MCP", noService)).toEqual([]);
    expect(
      found(
        "录音缓存",
        desktop((s) => void (s.settings.audio_cache.enabled = false)),
      ),
    ).toEqual(["recordings_keep", "recordings_clear"]);
  });

  it("gives the phone its own entries", () => {
    const state = phone();
    const ids = settingsFor("phone", state).map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["phone_talk", "bubble", "computers", "proxy"]));
    expect(ids).not.toContain("hotkey");
    expect(ids).not.toContain("overlay");
    const hits = searchSettings("悬浮球", { platform: "phone", state, i18n: zh });
    expect(hits.map((h) => h.entry.id)).toEqual(["bubble"]);
    expect(
      searchSettings("说话方式", { platform: "phone", state, i18n: zh }).map((h) => h.value),
    ).toEqual(["按住说话"]);
  });

  it("regression: finds 自动检查更新 on the phone, under the name the phone gives it", () => {
    const state = phone((s) => void (s.settings.auto_update = false));
    const hits = (query: string, i18n = zh) =>
      searchSettings(query, { platform: "phone", state, i18n });
    const [first] = hits("自动检查更新");
    expect(first?.entry.id).toBe("auto_update");
    expect(first?.label).toBe("自动检查更新");
    expect(first?.value).toBe("关");
    expect(hits("自动更新").map((h) => h.entry.id)).toEqual(["auto_update"]);
    expect(hits("auto update", en).map((h) => h.entry.id)).toContain("auto_update");
    expect(hits("自動更新", createTranslator("zh-TW")).map((h) => h.entry.id)).toEqual([
      "auto_update",
    ]);
    // The desktop keeps its own name for the switch.
    const [desktops] = searchSettings("自动更新", {
      platform: "desktop",
      state: desktop(),
      i18n: zh,
    });
    expect(desktops?.label).toBe("自动更新");
  });
});

describe("the speaking page", () => {
  it("has a part of keys whose name does not repeat 录音方式 below it", () => {
    for (const locale of ["zh-CN", "zh-TW", "en"] as const) {
      const { t } = createTranslator(locale);
      expect(t("settings.part.keys").toLowerCase()).not.toContain(
        t("settings.hotkey.activation").toLowerCase(),
      );
    }
  });
});

describe("what a folded row says", () => {
  it("names the relay by its short name: 中继：已连接", () => {
    const state = desktop((s) => {
      s.relay = { ...s.relay, endpoint: "wss://relay.example.test", state: "connected" };
    });
    const items = changedSettings(["relay"], state, zh, ["relay"]);
    expect(summaryText(items, zh)).toBe("中继：已连接");
    expect(summaryText(changedSettings(["relay"], state, en, ["relay"]), en)).toBe(
      "Relay: Connected",
    );
    // Its row and the search keep the full name.
    expect(found("中继")).toContain("relay");
    expect(
      settingHit(SETTINGS_CATALOG.find((e) => e.id === "relay") as SettingEntry, state, zh).label,
    ).toBe("允许经中继连接");
  });
});

describe("setting values", () => {
  const value = (id: SettingEntry["id"], state: UiState) => {
    const entry = SETTINGS_CATALOG.find((e) => e.id === id);
    return entry === undefined ? undefined : settingHit(entry, state, zh).value;
  };

  it("reads the settings the way the pages show them", () => {
    const state = desktop((s) => {
      s.settings.solo_key = "right_meta";
      s.settings.edit_hotkey = null;
      s.settings.extra_recording_ms = 1500;
      s.settings.recording.max_minutes = 60;
      s.settings.engines.language = "yue";
      s.settings.engines.chinese_script = "as_is";
      s.settings.engines.inject = "clipboard_only";
      s.settings.engines.switched_window = "paste_here";
      s.settings.engines.local_threads = 8;
      s.settings.engines.asr_fallback = {
        enabled: true,
        models: [{ provider: "groq", model: "whisper-large-v3" }],
      };
      s.settings.relay_enabled = false;
      s.settings.proxy = {
        mode: "manual",
        server: "http://127.0.0.1:7890",
        username: null,
        no_proxy: "",
      };
      s.settings.follow_system_theme = false;
      s.settings.theme = "graphite";
    });
    expect(value("solo_key", state)).toMatch(/^右 /);
    expect(value("edit_hotkey", state)).toBe("未设置");
    expect(value("extra_recording", state)).toBe("1,500 毫秒");
    expect(value("max_minutes", state)).toBe("1 小时");
    expect(value("language", state)).toBe("粤语 · yue");
    expect(value("chinese_script", state)).toBe(zh.t("engines.chineseScript.asIs"));
    expect(value("inject", state)).toBe("仅复制到剪贴板");
    expect(value("switched_window", state)).toBe("粘贴到当前窗口");
    expect(value("compute_threads", state)).toBe("8");
    expect(value("asr_fallback", state)).toBe("1 个模型");
    expect(value("llm_fallback", state)).toBe("关");
    expect(value("relay", state)).toBe("关");
    expect(value("proxy", state)).toBe("http://127.0.0.1:7890");
    expect(value("theme", state)).toBe("石墨");
    expect(value("system_pair", state)).toBe("明亮 / 暗黑");
  });

  it("never shows a value that hides a choice: unset, automatic and off say so", () => {
    const state = desktop((s) => {
      s.settings.solo_key = null;
      s.settings.copy_last_hotkey = undefined;
      s.settings.engines.local_threads = null;
      s.settings.proxy.mode = "off";
      s.settings.follow_system_theme = true;
      s.settings.system_theme_pair = "mint";
      s.settings.overlay = "off";
      s.engines.llm_provider = undefined;
      s.app_version = "";
    });
    expect(value("solo_key", state)).toBe("关闭");
    expect(value("copy_last_hotkey", state)).toBe("未设置");
    expect(value("compute_threads", state)).toBe("自动");
    expect(value("proxy", state)).toBe("不使用代理");
    expect(value("theme", state)).toBe("跟随系统");
    expect(value("system_pair", state)).toBe("青岚 / 深海");
    expect(value("overlay", state)).toBe("关闭");
    expect(value("ai_providers", state)).toBe("未设置");
    expect(value("version", state)).toBeUndefined();
    expect(value("translate_combo", state)).toBe("关闭");
    expect(value("ask_hotkey", state)).toBe("未设置");
  });

  it("reads the keys and the languages of a translation and a question, and the pill's look", () => {
    const state = desktop((s) => {
      s.settings.translate_combo = "right_shift";
      s.settings.ask_combo = "space";
      s.settings.ask_hotkey = "Ctrl+Alt+Q";
      s.settings.translate_targets = ["ja", "en"];
      s.settings.translate_target = "ja";
      s.recommended_keys = false;
    });
    expect(value("translate_combo", state)).toBe("右 Shift");
    expect(value("ask_combo", state)).toBe("空格");
    expect(value("ask_hotkey", state)).toBe("Ctrl+Alt+Q");
    expect(value("translate_targets", state)).toBe(zh.t("language.ja"));
    expect(value("recommended_keys", state)).toBe("未使用");
    // The look nobody changed is the default one; a colour of the user's own shows itself.
    expect(value("overlay_layout", state)).toBe("分离式");
    expect(value("overlay_wave", state)).toBe("随声变色");
    state.settings.overlay_style = {
      ...defaultOverlayStyle(),
      layout: "minimal",
      color: "#0a84ff",
    };
    expect(value("overlay_layout", state)).toBe("只有波形");
    expect(value("overlay_color", state)).toBe("自定义 · #0a84ff");
  });

  it("a choice about the pill's look that would change nothing is neither a row nor found", () => {
    const shown = (style: Partial<OverlayStyle>) => {
      const state = desktop(
        (s) => void (s.settings.overlay_style = { ...defaultOverlayStyle(), ...style }),
      );
      const rows = overlayStyleRows({ ...defaultOverlayStyle(), ...style }, zh.t).map(
        (row) => `overlay_${row.field}`,
      );
      const listed = SETTINGS_CATALOG.filter(
        (e) => e.id.startsWith("overlay_") && e.available?.(state) !== false,
      ).map((e) => e.id);
      expect(rows).toEqual(listed);
      return listed;
    };
    expect(shown({})).toContain("overlay_color");
    expect(shown({})).toContain("overlay_text");
    // A waveform in colours of its own, and the capsule alone.
    for (const wave of OVERLAY_FIXED_WAVES) expect(shown({ wave })).not.toContain("overlay_color");
    expect(shown({ layout: "minimal" })).not.toContain("overlay_text");
    expect(shown({ layout: "minimal" })).toContain("overlay_color");
  });

  it("says where the pill is", () => {
    const at = (change: (s: UiState) => void) => value("overlay", desktop(change));
    expect(at((s) => void (s.settings.overlay = "top"))).toBe("顶部");
    expect(at((s) => void (s.settings.overlay = "bottom"))).toBe("底部");
    expect(at((s) => void (s.settings.overlay_position = { x: 10, y: 10 } as never))).toBe(
      "自定义",
    );
  });

  it("names a lone key after the platform", () => {
    expect(soloKeyLabel("right_alt", "macos", zh.t)).toBe("右 Option");
    expect(soloKeyLabel("right_alt", "windows", zh.t)).toBe("右 Alt");
    expect(soloKeyLabel("right_meta", "macos", zh.t)).toBe("右 Command");
    expect(soloKeyLabel("right_meta", "windows", zh.t)).toBe("右 Win");
    expect(soloKeyLabel("right_meta", "linux", zh.t)).toBe("右 Super");
    expect(soloKeyLabel("mouse_back", "linux", zh.t)).toBe("鼠标侧键 · 后退");
    expect(minutesLabel(90, zh.t)).toBe("90 分钟");
  });

  it("says what a local service listens on, and that only this computer reaches it", () => {
    expect(listening({ phase: "off" }, zh.t)).toEqual({ tone: "idle", text: "未启用" });
    expect(listening({ phase: "starting" }, zh.t).tone).toBe("warn");
    expect(listening({ phase: "failed" }, zh.t).tone).toBe("danger");
    expect(listening({ phase: "running", address: "http://127.0.0.1:47840/v1" }, zh.t).text).toBe(
      "运行中 · 127.0.0.1:47840（仅限本机访问）",
    );
    expect(
      value(
        "mcp",
        desktop((s) => {
          s.mcp = { ...s.mcp, available: true, phase: "running", address: undefined };
          s.settings.mcp.port = 5000;
        }),
      ),
    ).toBe("运行中 · 127.0.0.1:5000（仅限本机访问）");
  });

  it("calls the smart home set up once it has an address and a token", () => {
    const state = desktop((s) => {
      s.settings.home = { url: "http://192.168.1.20:8123" };
      s.home.token_saved = false;
    });
    expect(homeSetUp(state)).toBe(false);
    expect(value("smart_home", state)).toBe("未设置");
    state.home.token_saved = true;
    expect(value("smart_home", state)).toBe("已设置");
  });
});
