// 设置 on the phone (docs/mobile-rn.md §5): what each row says the page behind it is set to, the
// search over every setting, the way from a hit or a summary to the row that holds the setting, and
// back again level by level.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import {
  SETTINGS_CATALOG,
  type SettingEntry,
  defaultEngineSettings,
  defaultProxySettings,
  defaultSettings,
  settingLabel,
  translate,
} from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { AccessibilityInfo, DeviceEventEmitter, ScrollView, View } from "react-native";

import { fakeBubble } from "../test/fakeBubble";
import { openSettingsGroup, openSettingsRow, openTab, renderApp } from "../test/render";
import { appTheme } from "../theme/themes";
import { HIGHLIGHT_MS } from "../ui/anchors";

const group = (id: string) => within(screen.getByTestId(`settings-group-${id}`));

/** Android's back. */
async function back() {
  await act(async () => {
    DeviceEventEmitter.emit("hardwareBackPress");
    await Promise.resolve();
  });
}

async function search(query: string) {
  await fireEvent.changeText(await screen.findByTestId("settings-search"), query);
}

/** The ids of the settings found, in the order shown. */
function found(): string[] {
  return screen
    .queryAllByTestId(/^settings-hit-[a-z_]+$/)
    .map((row) => String(row.props.testID).replace("settings-hit-", ""));
}

describe("设置's rows", () => {
  it("say how the phone is set, group by group, with the version last", async () => {
    const { backend } = await renderApp({
      mock: { settings: { locale: "zh-cn", theme: "light", follow_system_theme: false } },
    });
    await openTab("settings");
    await screen.findByTestId("phone-settings");
    expect(group("speak").getByText("按住说话 · 单次最长 10 分钟 · 自动检测")).toBeOnTheScreen();
    expect(group("ai").getByText("内置服务 · 预设「校对」")).toBeOnTheScreen();
    expect(group("general").getByText("简体中文 · 明亮")).toBeOnTheScreen();
    expect(group("data").getByText("保留最近 20,000 条")).toBeOnTheScreen();
    expect(group("connect").getByText("未配对电脑 · 跟随系统")).toBeOnTheScreen();
    expect(group("about").getByText(`Voltip ${backend.peek().app_version}`)).toBeOnTheScreen();
  });

  it("say a theme that follows the system, history off, a manual proxy, no polish and a newer version", async () => {
    const settings = defaultSettings();
    const backend = new MockBackend({
      role: "phone",
      settings: {
        follow_system_theme: true,
        history: { ...settings.history, enabled: false },
        proxy: { ...defaultProxySettings(), mode: "manual", server: "proxy.example.test:8080" },
        engines: { ...settings.engines, refine_enabled: false },
      },
      update: { state: "available", version: "9.9.9", current: "0.1.0" },
    });
    const permissions = { microphone: true, overlay: true, notifications: true };
    const bubble = fakeBubble({ enabled: true, running: true, permissions });
    await renderApp({ backend, bubble });
    await openTab("settings");
    await screen.findByTestId("phone-settings");
    expect(group("general").getByText(/ · 跟随系统$/)).toBeOnTheScreen();
    expect(group("data").getByText("不保存新的记录")).toBeOnTheScreen();
    expect(
      await group("connect").findByText("未配对电脑 · 悬浮球 已开启 · proxy.example.test:8080"),
    ).toBeOnTheScreen();
    expect(group("ai").getByText("AI 润色 已关闭")).toBeOnTheScreen();
    expect(group("about").getByText(/^Voltip \S+ · 有新版本$/)).toBeOnTheScreen();
  });

  it("say no proxy, and the scene used for every take on AI 与模型", async () => {
    const backend = new MockBackend({
      role: "phone",
      settings: { proxy: { ...defaultProxySettings(), mode: "off" } },
    });
    await renderApp({ backend });
    await openTab("settings");
    await screen.findByTestId("phone-settings");
    expect(group("connect").getByText(/ · 不使用代理$/)).toBeOnTheScreen();
    await openSettingsGroup("ai");
    const scenes = within(screen.getByTestId("settings-scenes"));
    expect(scenes.getByText(/^\d+ 个场景$/)).toBeOnTheScreen();
    const chat = backend.peek().scenes.find((s) => s.builtin === "chat");
    await act(async () => {
      await backend.invoke("settings_set_pinned_scene", { id: chat?.id ?? null });
    });
    expect(await scenes.findByText("说话时使用「即时聊天」")).toBeOnTheScreen();
  });
});

describe("the settings search", () => {
  it("finds a setting by its name, an older name, a part of it or English, with its place and value", async () => {
    await renderApp();
    await openTab("settings");
    await search("输出语言");
    expect(screen.queryByTestId("settings-group-speak")).toBeNull();
    const hit = within(await screen.findByTestId("settings-hit-output_language"));
    expect(hit.getByText("输出语言")).toBeOnTheScreen();
    expect(hit.getByText("AI 与模型 › AI 润色")).toBeOnTheScreen();
    expect(hit.getByText("跟随原文")).toBeOnTheScreen();
    // 翻译 is what people look for; 密钥 is on the services' pages; a phone has no hotkey.
    await search("翻译");
    expect(found()).toContain("output_language");
    await search("密钥");
    expect(found()).toEqual(expect.arrayContaining(["speech_providers", "ai_providers"]));
    await search("proxy");
    expect(found()).toEqual(["proxy"]);
    await search("hotkey");
    expect(found()).not.toContain("hotkey");
  });

  it("says what was not found and what to try, and clears with its button or Android's back", async () => {
    await renderApp();
    await openTab("settings");
    await search("不存在的设置");
    const empty = await screen.findByTestId("settings-empty");
    expect(within(empty).getByText("没有找到「不存在的设置」")).toBeOnTheScreen();
    expect(empty).toHaveProp("accessibilityLiveRegion", "polite");
    await back();
    expect(await screen.findByTestId("settings-group-speak")).toBeOnTheScreen();
    expect(screen.getByTestId("settings-search")).toHaveProp("value", "");
    await search("主题");
    expect(await screen.findByText(/^\d+ 项$/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText("清空搜索"));
    expect(await screen.findByTestId("settings-group-speak")).toBeOnTheScreen();
    // With nothing typed, back leaves 设置 for 说话 as before.
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("phone-settings")).toBeNull();
    });
  });

  it("leaves out what this phone's pages do not have", async () => {
    const { unmount } = await renderApp({ mock: { update: { state: "disabled" } } });
    await openTab("settings");
    await search("悬浮球");
    expect(found()).not.toContain("bubble");
    await search("检查更新");
    expect(found()).not.toContain("update_check");
    expect(found()).not.toContain("auto_update");
    await unmount();
    await renderApp({ bubble: fakeBubble() });
    await openTab("settings");
    await search("悬浮球");
    expect(found()).toContain("bubble");
    await search("检查更新");
    expect(found()).toContain("update_check");
  });

  it("regression: finds 自动检查更新 by its name, but not where Google Play updates the app", async () => {
    const { unmount } = await renderApp();
    await openTab("settings");
    for (const query of ["自动检查更新", "自动更新"]) {
      await search(query);
      expect(found()).toEqual(["auto_update"]);
    }
    expect(
      within(screen.getByTestId("settings-hit-auto_update")).getByText("自动检查更新"),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("settings-hit-auto_update"));
    const row = within(await screen.findByTestId("setting-auto_update"));
    expect(row.getByTestId("phone-update-auto")).toBeOnTheScreen();
    await unmount();
    await renderApp({ mock: { update: { state: "store", version: "9.9.9" } } });
    await openTab("settings");
    await search("更新");
    expect(found()).toContain("update_check");
    expect(found()).not.toContain("auto_update");
  });

  // Every setting the phone lists: the hit opens the page with its full control, at its row; these
  // are a page of their own as a whole.
  const whole: Partial<Record<SettingEntry["id"], string>> = {
    usage: "phone-usage",
    presets: "phone-presets",
    scenes: "phone-scenes",
    dictionary: "phone-dictionary",
    rules: "phone-rules",
    bubble: "phone-bubble",
    feedback: "phone-feedback",
  };
  const phone = SETTINGS_CATALOG.filter((e) => e.platforms.includes("phone"));
  async function openHit(entry: SettingEntry) {
    await renderApp({ bubble: fakeBubble() });
    await openTab("settings");
    await search(translate("zh-CN", settingLabel(entry, "phone")));
    await fireEvent.press(await screen.findByTestId(`settings-hit-${entry.id}`));
  }
  it.each(phone.filter((e) => whole[e.id] === undefined).map((e) => [e.id, e] as const))(
    "opens the page of %s at its row",
    async (_id, entry) => {
      await openHit(entry);
      expect(await screen.findByTestId(`setting-${entry.anchor}`)).toHaveStyle({
        backgroundColor: appTheme("glass").colors.primaryContainer,
      });
    },
  );
  it.each(phone.filter((e) => whole[e.id] !== undefined).map((e) => [e.id, e] as const))(
    "opens %s, a page as a whole",
    async (id, entry) => {
      await openHit(entry);
      expect(await screen.findByTestId(whole[id] ?? "")).toBeOnTheScreen();
    },
  );
});

describe("the way to a setting", () => {
  it("scrolls to the row, tells screen readers, tints it for a moment, and comes back to the search", async () => {
    const measure = jest
      .spyOn(View.prototype, "measureLayout")
      .mockImplementation((_relative, onSuccess) => {
        (onSuccess as (x: number, y: number, width: number, height: number) => void)(
          0,
          640,
          380,
          72,
        );
      });
    const scroll = jest.spyOn(ScrollView.prototype, "scrollTo").mockImplementation(() => {});
    const event = jest
      .spyOn(AccessibilityInfo, "sendAccessibilityEvent")
      .mockImplementation(() => {});
    jest.useFakeTimers();
    try {
      await renderApp();
      await openTab("settings");
      await search("中文字形");
      await fireEvent.press(await screen.findByTestId("settings-hit-chinese_script"));
      const row = await screen.findByTestId("setting-chinese_script");
      await act(async () => {
        await jest.advanceTimersByTimeAsync(50);
      });
      // 16 dp of the page's padding above the column, 72 dp left for the part's title.
      expect(scroll).toHaveBeenCalledWith({ y: 640 + 16 - 72, animated: false });
      expect(event).toHaveBeenCalledWith(expect.anything(), "focus");
      const lit = { backgroundColor: appTheme("glass").colors.primaryContainer };
      expect(row).toHaveStyle(lit);
      expect(screen.getByTestId("setting-language")).not.toHaveStyle(lit);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(HIGHLIGHT_MS);
      });
      expect(screen.getByTestId("setting-chinese_script")).not.toHaveStyle(lit);
      await back();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(screen.queryByTestId("phone-settings-speak")).toBeNull();
      expect(screen.getByTestId("settings-search")).toHaveProp("value", "中文字形");
      expect(screen.getByTestId("settings-hit-chinese_script")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
      measure.mockRestore();
      scroll.mockRestore();
      event.mockRestore();
    }
  });

  it("goes from a page of AI 与模型 back to the group it came from, and to 说话 as a page above", async () => {
    await renderApp();
    await openTab("settings");
    await openSettingsRow("settings-ai");
    const polish = within(await screen.findByTestId("ai-polish"));
    expect(polish.getByText("AI 润色 开 · 输出语言 跟随原文 · 润色预设 校对")).toBeOnTheScreen();
    // The switch, the language and the presets are not on this page.
    expect(within(screen.getByTestId("phone-ai")).queryByTestId("refine-toggle")).toBeNull();
    await fireEvent.press(screen.getByTestId("ai-polish"));
    await waitFor(() => {
      expect(screen.queryByTestId("phone-ai")).toBeNull();
    });
    expect(screen.getByTestId("phone-settings-ai")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("settings-speech"));
    await fireEvent.press(await screen.findByTestId("speech-text"));
    expect(await screen.findByTestId("phone-settings-speak")).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("phone-settings-speak")).toBeNull();
    });
    expect(screen.getByTestId("phone-speech")).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("phone-speech")).toBeNull();
    });
    expect(screen.getByTestId("phone-settings-ai")).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("phone-settings-ai")).toBeNull();
    });
    expect(screen.getByTestId("settings-group-ai")).toBeOnTheScreen();
  });
});

describe("two taps before the page has come up", () => {
  // The second tap lands on the row beneath the page that is sliding in.
  it.each([
    ["a group", undefined, "settings-group-speak", "phone-settings-speak"],
    ["关于与更新", undefined, "settings-group-about", "phone-about"],
    ["a page of AI 与模型", "ai", "settings-speech", "phone-speech"],
    ["a page of 连接", "connect", "settings-device", "phone-device"],
  ] as const)("regression: open %s once", async (_name, from, row, page) => {
    await renderApp();
    await openTab("settings");
    if (from !== undefined) await openSettingsGroup(from);
    const target = await screen.findByTestId(row);
    await fireEvent.press(target);
    await fireEvent.press(target);
    expect(await screen.findByTestId(page)).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId(page)).toBeNull();
    });
    expect(screen.getByTestId(row)).toBeOnTheScreen();
  });

  it.each([
    ["chinese_script", "中文字形", "phone-settings-speak"],
    ["dictionary", "词典", "phone-dictionary"],
  ])("regression: open the page of the hit %s once", async (id, query, page) => {
    await renderApp();
    await openTab("settings");
    await search(query);
    const hit = await screen.findByTestId(`settings-hit-${id}`);
    await fireEvent.press(hit);
    await fireEvent.press(hit);
    expect(await screen.findByTestId(page)).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId(page)).toBeNull();
    });
    expect(screen.getByTestId("settings-search")).toHaveProp("value", query);
  });
});

describe("设置 › 说话", () => {
  it("sets how the talk button works, the language and the Chinese script, one field at a time", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    const page = within(await openSettingsGroup("speak"));
    await fireEvent.press(page.getByTestId("settings-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    await fireEvent.press(page.getByTestId("recognition-language"));
    await fireEvent.press(await screen.findByTestId("recognition-language-option-ja"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.language).toBe("ja");
    });
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", { patch: { language: "ja" } });
    await fireEvent.press(page.getByTestId("recognition-language"));
    await fireEvent.press(await screen.findByTestId("recognition-language-option-"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.language).toBeUndefined();
    });
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", { patch: { language: null } });
    await fireEvent.press(page.getByText("繁体"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.chinese_script).toBe("traditional");
    });
    expect(invoke).not.toHaveBeenCalledWith("settings_set_engines", expect.anything());
    jest.spyOn(backend, "invoke").mockRejectedValueOnce(new Error("设置写不进去"));
    await fireEvent.press(page.getByTestId("settings-talk-mode-hold"));
    expect(await screen.findByText(/设置写不进去/)).toBeOnTheScreen();
  });
});

describe("设置 › AI 与模型", () => {
  it("says when a picked scene polishes or not whatever the switch says, and opens the scenes", async () => {
    const backend = new MockBackend({ role: "phone" });
    await renderApp({ backend });
    await openTab("settings");
    await openSettingsGroup("ai");
    expect(screen.queryByTestId("polish-scene")).toBeNull();
    const scene = backend.peek().scenes.find((s) => s.builtin === "chat");
    if (scene === undefined) throw new Error("no 即时聊天 scene");
    await act(async () => {
      await backend.invoke("scenes_update", {
        id: scene.id,
        scene: { ...scene, overrides: { ...scene.overrides, refine_enabled: false } },
      });
      await backend.invoke("settings_set_pinned_scene", { id: scene.id });
    });
    const notice = await screen.findByTestId("polish-scene");
    expect(within(notice).getByText(/即时聊天/)).toBeOnTheScreen();
    await fireEvent.press(within(notice).getByText("查看场景"));
    expect(await screen.findByTestId("phone-scenes")).toBeOnTheScreen();
  });

  it("turns the polish off and picks the language it writes, saying when that has no effect", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    const page = within(await openSettingsGroup("ai"));
    await fireEvent.press(page.getByTestId("output-language"));
    await fireEvent.press(await screen.findByTestId("output-language-option-en"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_language).toBe("en");
    });
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { output_language: "en" },
    });
    expect(page.queryByTestId("output-language-off")).toBeNull();
    await fireEvent.press(page.getByTestId("refine-toggle"));
    expect(await page.findByTestId("output-language-off")).toBeOnTheScreen();
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { refine_enabled: false },
    });
    await fireEvent.press(page.getByTestId("output-language"));
    await fireEvent.press(await screen.findByTestId("output-language-option-"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_language).toBeUndefined();
    });
  });

  it("names the services with what is wrong with them", async () => {
    await renderApp({
      mock: {
        builtIn: {},
        settings: {
          engines: { ...defaultEngineSettings(), asr_provider: "groq", llm_provider: "groq" },
        },
      },
    });
    await openTab("settings");
    const page = within(await openSettingsGroup("ai"));
    expect(page.getByTestId("settings-speech")).toHaveTextContent(/Groq.*缺少密钥/);
    expect(page.getByTestId("settings-ai")).toHaveTextContent(/Groq.*缺少密钥/);
    expect(page.getByTestId("refine-not-ready")).toHaveTextContent(/缺少密钥/);
  });
});

describe("设置 › 连接", () => {
  it("leads to pairing while there is no computer, and to 说话's list once there is one", async () => {
    await renderApp();
    await openTab("settings");
    await openSettingsGroup("connect");
    expect(screen.getByTestId("settings-devices")).toHaveTextContent(/尚未配对，点按开始配对/);
    await fireEvent.press(screen.getByTestId("settings-devices"));
    expect(await screen.findByTestId("phone-pair")).toBeOnTheScreen();
  });

  // Another set of tabs over 连接 would leave it behind 说话: the second back, which leaves the app
  // there, would come back to it.
  it.each([
    ["已配对的电脑", async () => {}],
    [
      "本机与配对",
      async () => {
        await fireEvent.press(screen.getByTestId("settings-device"));
        await screen.findByTestId("phone-device");
      },
    ],
  ])("regression: goes back to 说话 from %s rather than putting it on top", async (from, open) => {
    await renderApp({ mock: { devices: sampleDevices(1_758_700_000) } });
    await openTab("settings");
    await openSettingsGroup("connect");
    await open();
    await fireEvent.press(
      from === "已配对的电脑"
        ? screen.getByTestId("settings-devices")
        : screen.getByText("查看已配对设备"),
    );
    await waitFor(() => {
      expect(
        screen.queryByTestId("phone-settings-connect", { includeHiddenElements: true }),
      ).toBeNull();
    });
    expect(screen.getAllByTestId("tab-dock", { includeHiddenElements: true })).toHaveLength(1);
    expect(screen.getByTestId("tab-talk")).toBeSelected();
  });
});
