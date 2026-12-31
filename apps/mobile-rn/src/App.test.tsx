import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { DeviceEventEmitter, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import {
  LOCALE_SETTINGS,
  type ThemeId,
  createTranslator,
  historyEntrySchema,
  localeLabel,
} from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";

import state from "../../../packages/shared/src/fixtures/ipc/state.json";

import { appTheme } from "./theme/themes";
import { micBall } from "./ui/mic";
import { statTileColors } from "./ui/statTile";
import { METRICS, openSettingsGroup, openSettingsRow, openTab, renderApp } from "./test/render";

/** Press and release the hold-to-talk button, the finger staying on it. */
async function holdAndRelease(button: ReturnType<typeof screen.getByTestId>) {
  await fireEvent(button, "responderGrant", { nativeEvent: { locationX: 60, locationY: 60 } });
  await fireEvent(button, "responderRelease", { nativeEvent: { locationX: 60, locationY: 60 } });
}

describe("the phone app on React Native", () => {
  it("starts at 说话 with the hold-to-talk button and the way to pair a computer", async () => {
    await renderApp();
    expect(await screen.findByTestId("phone-welcome")).toBeOnTheScreen();
    expect(screen.getByText("按住说话")).toBeOnTheScreen();
    expect(screen.getByTestId("welcome-start")).toBeOnTheScreen();
    expect(screen.getByTestId("tab-talk")).toBeOnTheScreen();
    expect(screen.getByTestId("tab-history")).toBeOnTheScreen();
    expect(screen.getByTestId("tab-settings")).toBeOnTheScreen();
  });

  it("speaks English when the phone does and the setting follows the system", async () => {
    await renderApp({ language: "en-US" });
    expect(await screen.findByText("Hold to talk")).toBeOnTheScreen();
  });

  it("regression: a narrow phone follows Traditional Chinese and lets each language be selected by row", async () => {
    // PR #301: four 76 dp segments needed 304 dp in the 288 dp left by the page insets.
    const { backend } = await renderApp({
      language: "zh-Hant-HK",
      metrics: { ...METRICS, frame: { ...METRICS.frame, width: 320 } },
    });
    expect(await screen.findByText("按住說話")).toBeOnTheScreen();
    await openTab("settings");
    await openSettingsGroup("general");
    expect(await screen.findByTestId("locale-system")).toBeChecked();
    expect(screen.getByTestId("locale-options")).toHaveProp("accessibilityRole", "radiogroup");
    expect(screen.getByTestId("locale-options")).toHaveAccessibleName("介面語言");
    const { t } = createTranslator("zh-TW");
    for (const locale of LOCALE_SETTINGS) {
      const row = screen.getByTestId(`locale-${locale}`);
      expect(row).toHaveProp("accessibilityRole", "radio");
      expect(row).toHaveAccessibleName(localeLabel(locale, t));
    }
    await fireEvent.press(screen.getByTestId("locale-en"));
    expect(await screen.findByText("Interface language")).toBeOnTheScreen();
    expect(backend.peek().settings.locale).toBe("en");
    await fireEvent.press(screen.getByTestId("locale-zh-tw"));
    expect(await screen.findByText("介面語言")).toBeOnTheScreen();
    expect(backend.peek().settings.locale).toBe("zh-tw");
    expect(screen.getByTestId("locale-zh-tw")).toBeChecked();
    expect(screen.getByTestId("locale-system")).not.toBeChecked();
    await fireEvent.press(screen.getByTestId("locale-zh-cn"));
    expect(await screen.findByText("界面语言")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("locale-system"));
    expect(await screen.findByText("介面語言")).toBeOnTheScreen();
    expect(backend.peek().settings.locale).toBe("system");
  });

  it("holding the button starts a take on the phone and releasing stops it", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await holdAndRelease(await screen.findByTestId("phone-mic-hold"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_start");
    });
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_stop");
    });
  });

  it("a release off the button cancels the take", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    const button = await screen.findByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", { nativeEvent: { locationX: 60, locationY: 60 } });
    await fireEvent(button, "responderMove", { nativeEvent: { locationX: 60, locationY: -200 } });
    expect(await screen.findByText("松开取消")).toBeOnTheScreen();
    await fireEvent(button, "responderRelease", {
      nativeEvent: { locationX: 60, locationY: -200 },
    });
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_cancel");
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
  });

  it("设置 lists the five groups and opens them; 语音模型 is a page of AI 与模型", async () => {
    await renderApp();
    await openTab("settings");
    const tab = await screen.findByTestId("phone-settings");
    expect(
      within(tab)
        .getAllByTestId(/^settings-group-[a-z]+$/)
        .map((row) => String(row.props.testID).replace("settings-group-", "")),
    ).toEqual(["speak", "ai", "general", "data", "connect", "about"]);
    await openSettingsGroup("ai");
    await fireEvent.press(screen.getByTestId("settings-speech"));
    expect(await screen.findByTestId("phone-speech")).toBeOnTheScreen();
    expect(screen.getByTestId("provider-asr-builtin")).toBeOnTheScreen();
    expect(screen.queryByTestId("provider-asr-local")).toBeNull();
  });

  it("润色与问答模型 picks one of the built-in service's models", async () => {
    // User request 2026-10-08: the built-in AI polish offers several models.
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsRow("settings-ai");
    // The card opens the built-in service's sheet, with the model picker in it.
    await fireEvent.press(
      within(await screen.findByTestId("provider-llm-builtin")).getByRole("button", {
        name: "内置服务",
      }),
    );
    await fireEvent.press(await screen.findByTestId("builtin-llm-model"));
    await fireEvent.press(
      await screen.findByTestId("builtin-llm-model-option-openai/gpt-oss-120b"),
    );
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
        patch: { providers: { builtin: { llm_model: "openai/gpt-oss-120b" } } },
      });
    });
  });

  it("语音模型 lists the providers as cards; one opens its settings in a sheet, and 设为当前 saves its key and switches", async () => {
    // Cards two to a row, a provider's settings in a sheet from the bottom. In 澄空, where a field
    // and the page have two colours.
    const { backend } = await renderApp({ mock: { settings: { theme: "glass" } } });
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsRow("settings-speech");
    const builtin = await screen.findByTestId("provider-asr-builtin");
    expect(within(builtin).getByText("使用中")).toBeOnTheScreen();
    expect(within(builtin).getByText("Qwen/Qwen3-ASR-1.7B")).toBeOnTheScreen();
    const groq = screen.getByTestId("provider-asr-groq");
    expect(within(groq).getByText("缺少密钥")).toBeOnTheScreen();
    expect(within(groq).getByText("whisper-large-v3-turbo")).toBeOnTheScreen();
    // A problem colours the card's dot, before 使用中 would.
    expect(screen.getByTestId("provider-asr-groq-lamp")).toHaveStyle({
      backgroundColor: appTheme("glass").voltip.warning,
    });
    expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    await fireEvent.press(within(groq).getByRole("button", { name: "Groq" }));
    const sheet = await screen.findByTestId("provider-sheet-sheet");
    expect(within(sheet).getByText("Groq")).toBeOnTheScreen();
    expect(within(sheet).getByText("缺少密钥")).toBeOnTheScreen();
    // Groq needs its key: 设为当前 refuses first and switches nothing.
    await fireEvent.press(within(sheet).getByTestId("provider-use"));
    expect(within(sheet).getByTestId("provider-problem")).toHaveTextContent("请填写 API 密钥");
    expect(invoke).not.toHaveBeenCalledWith("settings_patch_engines", expect.anything());
    // Regression (Device Farm 2026-10-11): the fields filled themselves with the page's grey.
    const outlines = within(sheet).getAllByTestId("text-input-outline");
    expect(outlines.length).toBeGreaterThanOrEqual(2);
    for (const outline of outlines)
      expect(outline).toHaveStyle({
        backgroundColor: appTheme("glass").colors.elevation.level1,
      });
    await fireEvent.changeText(within(sheet).getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(within(sheet).getByTestId("provider-use"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
        patch: { asr_provider: "groq" },
      });
    });
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "groq",
      kind: "asr",
      value: "gsk_test",
    });
    await waitFor(() => {
      expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    });
    await waitFor(() => {
      expect(within(screen.getByTestId("provider-asr-groq")).getByText("使用中")).toBeOnTheScreen();
    });
    expect(within(screen.getByTestId("provider-asr-builtin")).queryByText("使用中")).toBeNull();
  });

  it("a provider's sheet saves its model and closes, Android's back closes it unsaved, and it opens afresh", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsRow("settings-speech");
    const custom = await screen.findByTestId("provider-asr-custom");
    expect(within(custom).getByText("缺少接口地址")).toBeOnTheScreen();
    await fireEvent.press(within(custom).getByRole("button", { name: "自定义接口" }));
    const sheet = await screen.findByTestId("provider-sheet-sheet");
    // No model list: the model is a free field.
    await fireEvent.changeText(within(sheet).getByTestId("provider-model-id"), "whisper-large-v3");
    await fireEvent.changeText(
      within(sheet).getByTestId("provider-url"),
      "http://192.168.1.20:8000/v1",
    );
    await fireEvent.press(within(sheet).getByTestId("provider-save"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
        patch: {
          providers: {
            custom: { asr_model: "whisper-large-v3", asr_url: "http://192.168.1.20:8000/v1" },
          },
        },
      });
    });
    expect(invoke).not.toHaveBeenCalledWith("settings_patch_engines", {
      patch: expect.objectContaining({ asr_provider: "custom" }),
    });
    // Once it is written the sheet closes, and the page says so.
    expect(await screen.findByText("已保存 · 自定义接口")).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    });
    expect(within(screen.getByTestId("provider-asr-custom")).getByText("就绪")).toBeOnTheScreen();
    await fireEvent.press(
      within(screen.getByTestId("provider-asr-custom")).getByRole("button", { name: "自定义接口" }),
    );
    await fireEvent.changeText(
      within(await screen.findByTestId("provider-sheet-sheet")).getByTestId("provider-url"),
      "draft",
    );
    await act(async () => {
      DeviceEventEmitter.emit("hardwareBackPress");
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    });
    // The page stays where it was, and the next opening forgets the unsaved draft.
    expect(screen.getByTestId("phone-speech")).toBeOnTheScreen();
    await fireEvent.press(
      within(screen.getByTestId("provider-asr-custom")).getByRole("button", { name: "自定义接口" }),
    );
    expect(await screen.findByTestId("provider-sheet-sheet")).toBeOnTheScreen();
    expect(screen.getByTestId("provider-url")).toHaveDisplayValue("http://192.168.1.20:8000/v1");
  });

  it("关于 opens the privacy policy in the phone's language", async () => {
    // Google Play asks an app that records audio to link its privacy policy inside the app too
    // (the Play listing, 2026-10-08).
    const { backend } = await renderApp();
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-group-about"));
    await fireEvent.press(await screen.findByText("隐私政策"));
    expect(backend.guidesOpened).toEqual([{ page: "privacy", locale: "zh-CN" }]);
  });

  it("外观 changes the theme through the core", async () => {
    const { backend } = await renderApp({
      mock: { settings: { follow_system_theme: false, theme: "light" } },
    });
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsGroup("general");
    await fireEvent.press(await screen.findByTestId("theme-dark"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_set_theme", {
        theme: "dark",
        followSystem: false,
      });
    });
  });

  it("外观 offers the pairs while the system is followed, and 暖纸 or 石墨 ends that", async () => {
    const { backend } = await renderApp({
      mock: { settings: { follow_system_theme: true, theme: "glass", system_theme_pair: "glass" } },
    });
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsGroup("general");
    const dawn = await screen.findByTestId("theme-pair-dawn");
    expect(screen.getByTestId("theme-pair-glass")).toBeChecked();
    expect(screen.queryByTestId("theme-dawn")).toBeNull();
    await fireEvent.press(dawn);
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_set_system_theme_pair", { pair: "dawn" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("theme-pair-dawn")).toBeChecked();
    });
    // The help line names the pair in use.
    expect(screen.getByText(/系统为浅色时用「晨曦」，深色时用「暮霞」/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("theme-warm"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_set_theme", {
        theme: "warm",
        followSystem: false,
      });
    });
    // Every theme by itself again, 暖纸 chosen.
    expect(await screen.findByTestId("theme-dawn")).toBeOnTheScreen();
    expect(screen.getByTestId("theme-warm")).toBeChecked();
  });

  it("录音 picks the longest take from a bottom sheet, not a dialog of radio buttons", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsGroup("speak");
    await fireEvent.press(await screen.findByTestId("recording-max-minutes"));
    await fireEvent.press(await screen.findByTestId("recording-max-minutes-option-30"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "settings_set_recording",
        expect.objectContaining({ recording: expect.objectContaining({ max_minutes: 30 }) }),
      );
    });
  });

  it("a picker opens a sheet from the bottom: its title, the current choice checked, the scrim closes it", async () => {
    // User request 2026-10-09: 下拉框都应优化为底部弹出的抽屉.
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await openTab("settings");
    await openSettingsGroup("speak");
    await fireEvent.press(await screen.findByTestId("recording-max-minutes"));
    const sheet = await screen.findByTestId("recording-max-minutes-sheet");
    expect(within(sheet).getByText("最长录音时长")).toBeOnTheScreen();
    expect(within(sheet).getByTestId("recording-max-minutes-option-10")).toBeChecked();
    expect(within(sheet).getByTestId("recording-max-minutes-option-30")).not.toBeChecked();
    // The sheet is modal for screen readers, so the scrim behind it is hidden from them (they close
    // it with back); a finger can still tap it.
    await fireEvent.press(
      screen.getByTestId("recording-max-minutes-scrim", { includeHiddenElements: true }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("recording-max-minutes-sheet")).toBeNull();
    });
    expect(invoke).not.toHaveBeenCalledWith("settings_set_recording", expect.anything());
    expect(screen.getByTestId("phone-settings-speak")).toBeOnTheScreen();
  });

  it("regression: Android back closes an open dropdown and leaves the page where it is", async () => {
    // Device Farm run rn-accept-1 (Pixel 8, 2026-10-07): Paper's menu closed on back but let the
    // press through, so the page under it went back too.
    await renderApp();
    await openTab("settings");
    await openSettingsGroup("speak");
    await fireEvent.press(await screen.findByTestId("recording-max-minutes"));
    expect(await screen.findByTestId("recording-max-minutes-option-30")).toBeOnTheScreen();
    await act(async () => {
      DeviceEventEmitter.emit("hardwareBackPress");
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("recording-max-minutes-option-30")).toBeNull();
    });
    expect(screen.getByTestId("phone-settings-speak")).toBeOnTheScreen();
    await act(async () => {
      DeviceEventEmitter.emit("hardwareBackPress");
      await Promise.resolve();
    });
    expect(await screen.findByTestId("phone-settings")).toBeOnTheScreen();
  });

  it("regression: a dropdown opened while its page is still settling stays open", async () => {
    // jest under load (2026-10-07): Paper's menu runs a hide animation when it mounts closed, and
    // when that animation ended after the field had opened the menu, it unmounted the open menu's
    // options; the field stayed "expanded" with nothing under it. The fake clock puts the press
    // inside that animation every time.
    jest.useFakeTimers();
    try {
      await renderApp();
      await openTab("settings");
      await openSettingsGroup("speak");
      await fireEvent.press(await screen.findByTestId("recording-max-minutes"));
      expect(await screen.findByTestId("recording-max-minutes-option-30")).toBeOnTheScreen();
      // Past the end of every menu animation: the open menu keeps its options.
      await act(async () => {
        jest.advanceTimersByTime(2000);
        await Promise.resolve();
      });
      expect(screen.getByTestId("recording-max-minutes-option-30")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });

  it("takes the wallpaper's colour while the appearance follows the system, Voltip's otherwise", async () => {
    const wallpaper = "#4c8b5f";
    const { backend } = await renderApp({
      accent: wallpaper,
      mock: { settings: { system_theme_pair: "glass" } },
    });
    // The chosen tab's block is the accent's; the talk button keeps the colour of talking.
    const chosen = () => screen.getByTestId("tab-talk");
    const ball = () => within(screen.getByTestId("phone-mic-hold")).getByTestId("phone-mic-ball");
    await screen.findByTestId("phone-mic-hold");
    await act(async () => {
      await backend.invoke("settings_set_theme", { theme: "light", followSystem: true });
    });
    const soft = (id: ThemeId, seed?: string) => appTheme(id, seed).colors.primaryContainer;
    await waitFor(() => {
      expect(chosen()).toHaveStyle({ backgroundColor: soft("glass", wallpaper) });
    });
    expect(ball()).toHaveStyle({ backgroundColor: micBall(appTheme("glass"), "talk").mid });
    await act(async () => {
      await backend.invoke("settings_set_theme", { theme: "light", followSystem: false });
    });
    await waitFor(() => {
      expect(chosen()).toHaveStyle({ backgroundColor: soft("light") });
    });
    expect(soft("light")).not.toBe(soft("glass", wallpaper));
  });

  it("gives the navigation bar's buttons the theme's contrast, with no bar colour of its own", async () => {
    // Android 15 deprecates the bar colours (docs/mobile-rn.md §5): the app only says whether the
    // buttons are dark (a light theme) or light.
    const navigationBar = jest.fn();
    const { backend } = await renderApp({
      navigationBar,
      mock: { settings: { follow_system_theme: false, theme: "light" } },
    });
    await waitFor(() => {
      expect(navigationBar).toHaveBeenLastCalledWith(true);
    });
    await act(async () => {
      await backend.invoke("settings_set_theme", { theme: "dark", followSystem: false });
    });
    await waitFor(() => {
      expect(navigationBar).toHaveBeenLastCalledWith(false);
    });
    await act(async () => {
      await backend.invoke("settings_set_theme", { theme: "graphite", followSystem: false });
    });
    // Another dark theme: the buttons were light already.
    expect(navigationBar).toHaveBeenLastCalledWith(false);
    const calls = navigationBar.mock.calls.length;
    await act(async () => {
      await backend.invoke("settings_set_theme", { theme: "warm", followSystem: false });
    });
    await waitFor(() => {
      expect(navigationBar).toHaveBeenLastCalledWith(true);
    });
    expect(navigationBar.mock.calls.length).toBe(calls + 1);
  });

  it("Android back on 设置 goes to 说话, and the first back there says a second one leaves", async () => {
    await renderApp();
    await openTab("settings");
    expect(await screen.findByTestId("phone-settings")).toBeOnTheScreen();
    await act(async () => {
      DeviceEventEmitter.emit("hardwareBackPress");
      await Promise.resolve();
    });
    expect(await screen.findByTestId("phone-welcome")).toBeOnTheScreen();
    await act(async () => {
      DeviceEventEmitter.emit("hardwareBackPress");
      await Promise.resolve();
    });
    expect(await screen.findByText("再返回一次即可退出")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-welcome")).toBeOnTheScreen();
  });

  it("配对 joins with a six-digit code", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(await screen.findByTestId("welcome-start"));
    expect(await screen.findByTestId("phone-device")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("配对电脑"));
    expect(await screen.findByTestId("phone-pair")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("pair-method-code"));
    await fireEvent.changeText(await screen.findByTestId("pair-code-input"), "483921");
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("pairing_join_code", { code: "483921" });
    });
  });

  it("regression: the pairing page says why the relay is not connected and runs the self-check (issue #193)", async () => {
    // The phone used to say only 「尚未连上中继」, and only once a code was entered.
    const backend = new MockBackend({
      role: "phone",
      relay: {
        state: "reconnecting",
        attempts: 3,
        source: "builtin",
        last_failure: { kind: "timeout", at: 1 },
      },
    });
    const invoke = jest.spyOn(backend, "invoke");
    await renderApp({ backend });
    await fireEvent.press(await screen.findByTestId("welcome-start"));
    await fireEvent.press(await screen.findByText("配对电脑"));
    expect(await screen.findByTestId("pair-relay-state")).toHaveTextContent(
      "中继 · 重连中 · 第 3 次",
    );
    expect(screen.getByTestId("pair-relay-failure")).toHaveTextContent(
      "上次失败：连接超时，中继没有回应",
    );
    await fireEvent.press(within(screen.getByTestId("connectivity")).getByText("开始自检"));
    expect(invoke).toHaveBeenCalledWith("connectivity_check");
    expect(await screen.findByText("中继 · 没有响应")).toBeOnTheScreen();

    // The build's own relay's failure keeps its kind only: the check words it.
    await act(async () => {
      backend.simulateRelay({ last_failure: { kind: "dns", at: 2 } });
      await Promise.resolve();
    });
    expect(await screen.findByText("上次失败：无法解析中继地址，请检查网络")).toBeOnTheScreen();
    await fireEvent.press(within(screen.getByTestId("connectivity")).getByText("重新自检"));
    expect(
      await screen.findByText("中继 · 连接失败 · 无法解析中继地址，请检查网络"),
    ).toBeOnTheScreen();

    // Connected: the state alone, nothing to diagnose.
    await act(async () => {
      backend.simulateRelay({ state: "connected", attempts: 0, last_failure: undefined });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("pair-relay-state")).toHaveTextContent("中继 · 已连接");
    });
    expect(screen.queryByTestId("pair-relay-failure")).toBeNull();
    expect(screen.queryByTestId("connectivity")).toBeNull();
  });

  it("below the relay's minimum version the pairing page leads to the update (docs/pairing.md 「最低版本」)", async () => {
    const tooOld = {
      state: "reconnecting" as const,
      attempts: 1,
      source: "builtin" as const,
      last_failure: { kind: "too_old" as const, min_version: "0.2.0", at: 1 },
    };
    // Installed from Google Play: the listing updates it.
    const backend = new MockBackend({
      role: "phone",
      relay: tooOld,
      update: { state: "store", version: "0.2.3" },
    });
    const invoke = jest.spyOn(backend, "invoke");
    await renderApp({ backend });
    await fireEvent.press(await screen.findByTestId("welcome-start"));
    await fireEvent.press(await screen.findByText("配对电脑"));
    const card = await screen.findByTestId("pair-too-old");
    expect(card).toHaveTextContent(/需要更新 Voltip/);
    expect(card).toHaveTextContent(/中继要求 0\.2\.0 或更高版本，这部手机是 0\.0\.1。/);
    expect(screen.queryByTestId("pair-method-scan")).toBeNull();
    await fireEvent.press(within(card).getByText("前往 Google Play 更新"));
    expect(invoke).toHaveBeenCalledWith("update_install");
  });

  it("below the relay's minimum version an install not from Google Play checks for the update on 关于", async () => {
    const direct = new MockBackend({
      role: "phone",
      relay: {
        state: "reconnecting",
        attempts: 1,
        source: "builtin",
        last_failure: { kind: "too_old", min_version: "0.2.0", at: 1 },
      },
    });
    const check = jest.spyOn(direct, "invoke");
    await renderApp({ backend: direct });
    await fireEvent.press(await screen.findByTestId("welcome-start"));
    await fireEvent.press(await screen.findByText("配对电脑"));
    await fireEvent.press(within(await screen.findByTestId("pair-too-old")).getByText("检查更新"));
    expect(check).toHaveBeenCalledWith("update_check");
    expect(await screen.findByTestId("phone-update")).toBeOnTheScreen();
  });

  it("regression: after a scan only the phone confirms, and each step says what is left (issue #193)", async () => {
    // The phone's user confirmed, nothing on the screen changed, and nobody clicked on the
    // computer: the pairing ran out. A scanned QR code now confirms for the computer.
    const backend = new MockBackend({ role: "phone" });
    const invoke = jest.spyOn(backend, "invoke");
    await renderApp({ backend });
    const verifying = {
      type: "pairing" as const,
      state: { state: "awaiting_verification" as const },
      safety_code: {
        words: ["amber", "canyon", "lantern", "orbit"] as [string, string, string, string],
        fingerprint: "5B:0F",
      },
      peer: {
        device_id: "00000000-0000-4000-8000-000000000001",
        name: "Surface-Laptop",
        platform: "windows" as const,
      },
    };
    await act(async () => {
      backend.publish({
        ...verifying,
        local_confirmed: false,
        peer_confirmed: true,
        scanned: true,
      });
      await Promise.resolve();
    });
    expect(await screen.findByTestId("phone-verify")).toBeOnTheScreen();
    expect(
      screen.getByText("扫码已核对这台电脑的身份，点「确认并信任」即完成配对，电脑上无需再操作。"),
    ).toBeOnTheScreen();
    expect(screen.queryByText("对方已确认")).toBeNull();
    await fireEvent.press(screen.getByTestId("verify-confirm"));
    expect(invoke).toHaveBeenCalledWith("pairing_confirm");
    await act(async () => {
      backend.publish({
        ...verifying,
        local_confirmed: true,
        peer_confirmed: false,
        scanned: true,
      });
      await Promise.resolve();
    });
    expect(await screen.findByTestId("verify-waiting")).toHaveTextContent("已确认 · 正在完成配对…");
    expect(screen.getByText("正在完成…")).toBeOnTheScreen();

    // A typed code (or an older computer) still needs the computer's confirmation: the phone
    // says so once its own is in, and its button stays off.
    await act(async () => {
      backend.publish({
        ...verifying,
        local_confirmed: true,
        peer_confirmed: false,
        scanned: false,
      });
      await Promise.resolve();
    });
    expect(await screen.findByTestId("verify-waiting")).toHaveTextContent(
      "已确认 · 请在电脑上也点「确认配对」",
    );
    expect(screen.getByText("等待电脑确认…")).toBeOnTheScreen();
    expect(screen.getByTestId("verify-confirm")).toBeDisabled();
  });

  it("记录 shows the phone's history and opens an entry", async () => {
    const history = historyEntrySchema.array().parse(state.history_recent);
    const backend = new MockBackend({ role: "phone", history });
    await renderApp({ backend });
    await openTab("history");
    expect(await screen.findByTestId("phone-history")).toBeOnTheScreen();
    const rows = await screen.findAllByTestId("phone-history-row");
    expect(rows.length).toBe(history.length);
    const [first] = rows;
    if (first === undefined) throw new Error("no row");
    await fireEvent.press(first);
    expect(await screen.findByTestId("phone-entry")).toBeOnTheScreen();
    expect(await screen.findByTestId("phone-entry-text")).toHaveTextContent(history[0]?.text ?? "");
  });

  it("regression: each stat tile takes its span's hue and the total is the accent's lit card", async () => {
    const history = historyEntrySchema.array().parse(state.history_recent);
    await renderApp({ backend: new MockBackend({ role: "phone", history }) });
    await openTab("history");
    const theme = appTheme("light");
    for (const id of ["today", "week", "month"] as const) {
      const tile = await screen.findByTestId(`phone-history-stat-${id}`);
      expect(tile).toHaveStyle({ backgroundColor: statTileColors(theme, id).background });
      expect(within(tile).queryByTestId("phone-history-stat-glow")).toBeNull();
    }
    const total = screen.getByTestId("phone-history-stat-total");
    const glow = within(total).getByTestId("phone-history-stat-glow");
    expect(glow).toBeOnTheScreen();
    // Regression (Device Farm Pixel 8, 2026-10-11): the drawing sat on the card itself, whose
    // padding its 100 % size left uncovered; it is a layer of its own over the whole card now.
    expect(glow).toHaveStyle({ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 });
    expect(
      (StyleSheet.flatten(glow.props.style as StyleProp<ViewStyle>) ?? {}).width,
    ).toBeUndefined();
    expect(within(total).getByTestId("phone-history-stat-chip")).toHaveStyle({
      backgroundColor: statTileColors(theme, "total").chip,
    });
    const today = screen.getByTestId("phone-history-stat-today");
    expect(within(today).getByTestId("phone-history-stat-saved")).toHaveTextContent(/^\d/);
    expect(within(today).getByTestId("phone-history-stat-caption")).toHaveTextContent(
      /^节省时间 · 听写 \d+ 次$/,
    );
  });

  it("a toast says what the core reports", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-welcome");
    await act(async () => {
      (backend as unknown as { emit: (e: unknown) => void }).emit({
        type: "message",
        body: "来自电脑的消息",
      });
      await Promise.resolve();
    });
    expect(await screen.findByText(/来自电脑的消息/)).toBeOnTheScreen();
  });

  it("the talk tab lists a paired computer with its state", async () => {
    await renderApp({
      mock: {
        devices: [
          {
            device: {
              device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b",
              public_key: "1".repeat(64),
              name: "Studio",
              platform: "windows",
              fingerprint: "AB:CD",
              trusted_at: 1_758_700_000,
              last_seen: 1_758_700_600,
            },
            connection: { state: "offline" },
          },
        ] as never,
      },
    });
    const card = await screen.findByTestId("device-card");
    expect(within(card).getAllByText("Studio").length).toBeGreaterThan(0);
    expect(screen.getByTestId("pair-new")).toBeOnTheScreen();
  });

  it("an offline computer says this phone needs the update below the relay's minimum version", async () => {
    const { backend } = await renderApp({ mock: { devices: [computer(false)] } });
    const card = await screen.findByTestId("device-card");
    expect(within(card).queryByText("无法连接 · 需要更新这部手机")).toBeNull();
    await act(async () => {
      backend.simulateRelay({
        state: "reconnecting",
        attempts: 1,
        last_failure: { kind: "too_old", min_version: "0.2.0", at: 1 },
      });
      await Promise.resolve();
    });
    // The state line and the 在线状态 cell.
    expect(await within(card).findAllByText("无法连接 · 需要更新这部手机")).toHaveLength(2);
  });
});

/** A paired computer, online or not. */
function computer(online: boolean) {
  return {
    device: {
      device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b",
      public_key: "1".repeat(64),
      name: "Studio",
      platform: "windows",
      fingerprint: "AB:CD",
      trusted_at: 1_758_700_000,
      last_seen: 1_758_700_600,
    },
    connection: { state: online ? "online" : "offline" },
  } as never;
}

/** One finished take in the phone's own history. */
function result(id: number, text: string, sentTo?: string) {
  return historyEntrySchema.parse({
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    at_ms: Date.now() - id * 60_000,
    raw_text: text,
    text,
    refined: false,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    duration_ms: 1200,
    asr_ms: 300,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
    ...(sentTo === undefined ? {} : { origin: { device: sentTo, kind: "sent" } }),
  });
}

const PRESS = { nativeEvent: { locationX: 60, locationY: 60 } };

describe("说话 (Penpot 「澄空 Glass · Voltip」 boards 03/04)", () => {
  it("is titled 说话 over the pairing state, with the way to this phone's page and the dock of three tabs", async () => {
    await renderApp();
    expect(await screen.findByRole("header", { name: "说话" })).toBeOnTheScreen();
    expect(screen.getByTestId("talk-status")).toHaveTextContent("尚未配对电脑 · 在手机上识别");
    const dock = screen.getByTestId("tab-dock");
    expect(
      within(dock)
        .getAllByRole("tab")
        .map((tab) => tab.props.accessibilityLabel as string),
    ).toEqual(["说话", "记录", "设置"]);
    expect(within(dock).getByRole("tab", { name: "说话" })).toBeSelected();
    // Before a computer is paired there is nowhere else to send a take: no 识别方式 segment.
    expect(screen.queryByTestId("phone-route")).toBeNull();
    await fireEvent.press(screen.getByTestId("open-this-device"));
    expect(await screen.findByTestId("phone-device")).toBeOnTheScreen();
  });

  it("with a computer online a take goes to it unless 在手机上识别 is picked, and the scene chip is the phone's own", async () => {
    const { backend } = await renderApp({ mock: { devices: [computer(true)] } });
    const invoke = jest.spyOn(backend, "invoke");
    expect(await screen.findByTestId("talk-status")).toHaveTextContent(
      /^1 台已配对 · 1 台在线 · 中继/,
    );
    expect(screen.getByTestId("phone-route-computer")).toBeChecked();
    expect(within(screen.getByTestId("phone-route")).getByText("发送到 Studio")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-route")).toHaveTextContent(
      "松开后，文字出现在电脑的光标处",
    );
    // The computer picks the scene for its front app: no chip for a take sent to it.
    expect(screen.queryByTestId("phone-scene")).toBeNull();
    await holdAndRelease(screen.getByTestId("phone-mic-hold"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("phone_take_start", { publicKey: "1".repeat(64) });
    });
    // While the take runs its route stays.
    expect(screen.getByTestId("phone-route-phone")).toBeDisabled();
    expect(await screen.findByText(/^已写入电脑：/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("phone-route-phone"));
    expect(screen.getByTestId("phone-route-phone")).toBeChecked();
    expect(screen.getByTestId("phone-mic-route")).toHaveTextContent(
      "松开后在手机上识别并润色，结果自动复制",
    );
    expect(screen.getByTestId("phone-scene")).toBeOnTheScreen();
    invoke.mockClear();
    await holdAndRelease(screen.getByTestId("phone-mic-hold"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_start");
    });
    expect(invoke).not.toHaveBeenCalledWith("phone_take_start", expect.anything());
  });

  it("with every paired computer offline the phone transcribes the take and says why", async () => {
    const { backend } = await renderApp({ mock: { devices: [computer(false)] } });
    const invoke = jest.spyOn(backend, "invoke");
    const toComputer = await screen.findByTestId("phone-route-computer");
    expect(toComputer).toBeDisabled();
    expect(within(screen.getByTestId("phone-route")).getByText("发送到电脑")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-route-phone")).toBeChecked();
    expect(screen.getByTestId("phone-mic-offline")).toHaveTextContent(
      "已配对的电脑都不在线，现在在手机上识别。",
    );
    await holdAndRelease(screen.getByTestId("phone-mic-hold"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_start");
    });
  });

  it("while held the card says it records and for how long, shows the wave and what letting go does (board 04)", async () => {
    await renderApp({ mock: { devices: [computer(true)] } });
    const button = await screen.findByTestId("phone-mic-hold");
    expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent("用手机说话");
    expect(screen.getAllByTestId("phone-mic-halo")).toHaveLength(2);
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("按住说话");
    await fireEvent(button, "responderGrant", PRESS);
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent(/^正在录音 · 00:0\d$/);
    });
    expect(screen.getByTestId("phone-mic-wave")).toBeOnTheScreen();
    expect(screen.getAllByTestId("phone-mic-halo")).toHaveLength(3);
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("松开发送到 Studio");
    // The first line of the hint said what releasing does; the label says it now.
    expect(screen.queryByTestId("phone-mic-route")).toBeNull();
    expect(screen.getByText("手指滑出按钮再松开则取消")).toBeOnTheScreen();
    await fireEvent(button, "responderRelease", PRESS);
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent("用手机说话");
    });
    expect(screen.queryByTestId("phone-mic-wave")).toBeNull();
    expect(screen.getAllByTestId("phone-mic-halo")).toHaveLength(2);
  });

  it("regression: a recent result never copies the original while its edit is loading", async () => {
    // The list can mount before the phone has read the saved versions from SQLite.
    const recording = result(2, "A301");
    const backend = new MockBackend({ role: "phone", history: [recording] });
    await backend.historyEdit({
      id: recording.id,
      expected: null,
      change: { kind: "save", text: "A310", source: "result" },
    });
    const pending = jest.spyOn(backend, "historyEdits").mockRejectedValueOnce(new Error("busy"));
    await renderApp({ backend });
    const row = (await screen.findAllByTestId("phone-recent-row"))[0];
    if (!row) throw new Error("missing recent result");
    await fireEvent.press(within(row).getByTestId("phone-recent-copy"));
    await waitFor(() => expect(backend.phoneClipboard).toBe("A310"));
    pending.mockRestore();
  });

  it("lists the three newest results on cards with where each went; copying one says so on its card", async () => {
    const { backend } = await renderApp({
      mock: {
        history: [
          result(1, "把这段逻辑抽成一个 helper。", "Studio"),
          result(2, "会议改到周四下午三点，地点不变。"),
          result(3, "第三条。"),
          result(4, "第四条。"),
        ],
      },
    });
    const rows = await screen.findAllByTestId("phone-recent-row");
    expect(rows).toHaveLength(3);
    const meta = screen.getAllByTestId("phone-recent-meta");
    expect(meta[0]).toHaveTextContent(/ · 已写入 Studio$/);
    expect(meta[1]).toHaveTextContent(/ · 在手机上识别$/);
    const first = rows[0];
    if (first === undefined) throw new Error("no row");
    await fireEvent.press(within(first).getByTestId("phone-recent-copy"));
    expect(await within(first).findByTestId("phone-recent-copied")).toHaveTextContent(/已复制$/);
    expect(within(first).queryByTestId("phone-recent-copy")).toBeNull();
    expect((backend as unknown as { phoneClipboard: string }).phoneClipboard).toBe(
      "把这段逻辑抽成一个 helper。",
    );
    // 全部记录 opens the 记录 tab.
    await fireEvent.press(screen.getByTestId("phone-recent-all"));
    expect(await screen.findByTestId("phone-history")).toBeOnTheScreen();
  });

  it("shows every theme's lights behind the tab pages, the pushed pages and the bar over them", async () => {
    const { backend } = await renderApp();
    expect(await screen.findByTestId("aurora")).toBeOnTheScreen();
    // A tab's page starts at the window's top and has no bar.
    expect(screen.queryByTestId("header-aurora")).toBeNull();
    await openTab("settings");
    await openSettingsGroup("general");
    const page = await screen.findByTestId("phone-settings-general");
    expect(page).toBeOnTheScreen();
    for (const theme of ["glass_dark", "light", "warm"] as const) {
      await act(async () => {
        await backend.invoke("settings_set_theme", { theme, followSystem: false });
      });
      const { background } = appTheme(theme).colors;
      expect(screen.getByTestId("header-aurora").parent).toHaveStyle({
        backgroundColor: background,
      });
      expect(screen.getAllByTestId("aurora").length).toBeGreaterThan(0);
    }
  });
});
