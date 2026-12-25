// The AI polish on the phone without the built-in one (docs/dictation.md §3.19): the notice on 说话
// and each way on from it, the 润色与问答模型 page while the polish is to be set up, 试润色, and what the
// talk card, 设置, 悬浮球, 用量 and the fallback list say then.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { type ProviderId, type UsageView, defaultEngineSettings, zhT } from "@voltip/shared";
import {
  MOCK_REFINE_MS,
  MOCK_SETTINGS_FAILURE,
  type MockBackend,
  type MockBackendOptions,
  sampleUsage,
} from "@voltip/shared/mock";
import { DeviceEventEmitter, StyleSheet } from "react-native";

import { fakeBubble } from "../test/fakeBubble";
import { hold, openSettingsGroup, openSettingsRow, openTab, renderApp } from "../test/render";

const LONG = { timeout: MOCK_REFINE_MS * 20 };

/** Without the built-in polish (closed, or a build that does not carry it), with `keys` saved. */
const retired = (keys: ProviderId[] = [], more: MockBackendOptions = {}): MockBackendOptions => ({
  builtinRefine: false,
  providerKeys: keys.map((provider) => ({ provider, kind: "llm" as const })),
  ...more,
});

/** `patch` over the settings a first run has. */
const engineSettings = (patch: Partial<ReturnType<typeof defaultEngineSettings>>) => ({
  settings: { engines: { ...defaultEngineSettings(), ...patch } },
});

const engines = (backend: MockBackend) => backend.peek().settings.engines;

const gone = async (testID: string) => {
  await waitFor(() => {
    expect(screen.queryByTestId(testID)).toBeNull();
  });
};

const back = async () => {
  await act(async () => {
    DeviceEventEmitter.emit("hardwareBackPress");
    await Promise.resolve();
  });
};

/** A paired computer, online. */
const computer = {
  device: {
    device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b",
    public_key: "1".repeat(64),
    name: "Studio",
    platform: "windows",
    fingerprint: "AB:CD",
    trusted_at: 1_758_700_000,
    last_seen: 1_758_700_600,
  },
  connection: { state: "online" },
} as never;

/** A scene that asks for the polish by itself. */
const mail = {
  name: "邮件",
  enabled: true,
  match: { apps: [], title_contains: [] },
  overrides: { refine_enabled: true },
};

describe("the notice that the built-in polish stopped", () => {
  it("says recognition goes on, and without a service leads to Groq's settings and to the others", async () => {
    const { backend } = await renderApp({ mock: retired() });
    const card = within(await screen.findByTestId("refine-retired"));
    expect(card.getByText("内置 AI 润色已停止，语音识别照常使用")).toBeOnTheScreen();
    expect(
      card.getByText("如需自动整理在手机上识别的文字，请选择自己的 AI 服务。"),
    ).toBeOnTheScreen();
    expect(card.queryByTestId("refine-retired-computers")).toBeNull();
    expect(card.queryByTestId("refine-retired-scenes")).toBeNull();
    expect(card.getByTestId("refine-retired-other")).toHaveTextContent("选择其他服务");
    await fireEvent.press(card.getByRole("button", { name: "配置 Groq 密钥" }));
    const sheet = within(await screen.findByTestId("provider-sheet-sheet"));
    expect(sheet.getByText("Groq")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-ai")).toBeOnTheScreen();
    // Back closes the settings, then the page.
    await back();
    await gone("provider-sheet-sheet");
    expect(screen.getByTestId("phone-ai")).toBeOnTheScreen();
    await back();
    await gone("phone-ai");
    // The same button opens it again; nothing was switched meanwhile.
    await fireEvent.press(await screen.findByTestId("polish-setup-groq"));
    expect(await screen.findByTestId("provider-sheet-sheet")).toBeOnTheScreen();
    expect(engines(backend).llm_provider).toBe("builtin");
  });

  it("opens the 润色与问答模型 page alone for another service, and the tutorial in the app's language", async () => {
    const { backend } = await renderApp({ mock: retired(), language: "en-US" });
    await fireEvent.press(await screen.findByTestId("refine-retired-guide"));
    expect(backend.guidesOpened).toEqual([{ page: "groq", locale: "en" }]);
    await fireEvent.press(screen.getByTestId("refine-retired-other"));
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
    expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
  });

  it("uses the one service that is ready once its button is pressed, never by itself", async () => {
    const { backend } = await renderApp({ mock: retired(["groq"]) });
    const card = within(await screen.findByTestId("refine-retired"));
    expect(engines(backend).llm_provider).toBe("builtin");
    expect(card.getByTestId("refine-retired-other")).toHaveTextContent("配置其他服务");
    // Who gets the text is said before it is chosen.
    expect(card.getByTestId("polish-use-target")).toHaveTextContent("文本发送到 api.groq.com");
    await fireEvent.press(card.getByRole("button", { name: "使用已配置的 Groq" }));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(engines(backend)).toMatchObject({ llm_provider: "groq", refine_enabled: true });
    await gone("refine-retired");
  });

  it("lists the services that are ready when there are several, with the model and who gets the text", async () => {
    const { backend } = await renderApp({ mock: retired(["groq", "deepseek"]) });
    await fireEvent.press(await screen.findByRole("button", { name: "使用已配置的服务" }));
    const sheet = within(await screen.findByTestId("polish-choose-sheet"));
    const deepseek = sheet.getByRole("radio", { name: /^DeepSeek · / });
    expect(deepseek).toHaveProp("accessibilityHint", "文本发送到 api.deepseek.com");
    expect(sheet.getByRole("radio", { name: /^Groq · / })).toBeOnTheScreen();
    // Back leaves without choosing.
    await back();
    await gone("polish-choose-sheet");
    expect(engines(backend).llm_provider).toBe("builtin");
    await fireEvent.press(screen.getByTestId("polish-choose"));
    await fireEvent.press(await screen.findByTestId("polish-choose-option-deepseek"));
    expect(await screen.findByText("已切换到 DeepSeek")).toBeOnTheScreen();
    expect(engines(backend).llm_provider).toBe("deepseek");
  });

  it("stays, and says why, when the service could not be switched to", async () => {
    const { backend } = await renderApp({
      mock: retired(["groq"], { settingsFailure: MOCK_SETTINGS_FAILURE }),
    });
    await fireEvent.press(await screen.findByTestId("polish-use"));
    expect(await screen.findByText(/^设置未保存：.*。当前服务商未更改。$/)).toBeOnTheScreen();
    expect(engines(backend).llm_provider).toBe("builtin");
    expect(screen.getByTestId("polish-use")).toBeEnabled();
  });

  it("turns the polish off with 仅使用语音识别, and says when it could not", async () => {
    const { backend } = await renderApp({
      mock: retired([], { settingsFailure: MOCK_SETTINGS_FAILURE }),
    });
    await fireEvent.press(await screen.findByRole("button", { name: "仅使用语音识别" }));
    expect(await screen.findByText(/^出错了 · /)).toBeOnTheScreen();
    expect(engines(backend).refine_enabled).toBe(true);
    await act(async () => {
      backend.simulateSettingsFailure(null);
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByTestId("refine-retired-off"));
    await waitFor(() => {
      expect(engines(backend)).toMatchObject({ refine_enabled: false, llm_provider: "builtin" });
    });
    expect(await screen.findByText("已关闭 AI 润色，之后直接复制识别结果")).toBeOnTheScreen();
    await gone("refine-retired");
  });

  // 「出错了 · 保存没有在规定时间内完成」 read as a failure while the polish may be off already.
  it("regression: a switch or 仅使用语音识别 without an answer in time says that it is not known yet", async () => {
    const { backend } = await renderApp({
      mock: retired(["groq"], { unanswered: "settings_patch_engines" }),
    });
    const pending = "保存尚未完成，可能正在等待系统钥匙串确认。请稍后查看是否已保存。";
    await fireEvent.press(await screen.findByTestId("refine-retired-off"));
    expect(await screen.findByText(pending)).toBeOnTheScreen();
    expect(screen.queryByText(/^出错了/)).toBeNull();
    expect(screen.getByTestId("refine-retired")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("polish-use"));
    await waitFor(() => {
      expect(screen.getByTestId("polish-use")).toBeEnabled();
    });
    expect(screen.queryByText(/未更改|未保存/)).toBeNull();
    expect(engines(backend).llm_provider).toBe("builtin");
  });

  it("names the scenes that ask for the polish by themselves, and leads to them", async () => {
    const { backend } = await renderApp({
      mock: retired([], engineSettings({ refine_enabled: false })),
    });
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    await act(async () => {
      await backend.invoke("scenes_add", { scene: mail });
    });
    const card = within(await screen.findByTestId("refine-retired"));
    expect(card.getByText("另有 1 个场景单独开启了 AI 润色")).toBeOnTheScreen();
    // The switch is off already.
    expect(card.queryByTestId("refine-retired-off")).toBeNull();
    await fireEvent.press(card.getByRole("button", { name: "前往场景" }));
    expect(await screen.findByTestId("phone-scenes")).toBeOnTheScreen();
  });

  it("stays closed once closed, and is not there in a build that has the built-in polish", async () => {
    const { backend } = await renderApp({ mock: retired() });
    await fireEvent.press(await screen.findByRole("button", { name: "关闭提示" }));
    await gone("refine-retired");
    expect(backend.peek().settings.refine_retired_seen).toBe(true);
    await renderApp();
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
  });

  it("with a computer paired says that its recordings use the computer's settings", async () => {
    await renderApp({ mock: retired([], { devices: [computer] }) });
    expect(await screen.findByTestId("refine-retired-computers")).toHaveTextContent(
      "发送到电脑的录音使用电脑上的 AI 配置，不受这里的选择影响。",
    );
  });

  it("keeps every button at least 44 dp high with a label that wraps", async () => {
    await renderApp({ mock: retired(["groq"]) });
    const card = within(await screen.findByTestId("refine-retired"));
    const size = (testID: string) =>
      StyleSheet.flatten(card.getByTestId(testID).props.style) as {
        minHeight?: number;
        width?: number;
        height?: number;
      };
    for (const id of [
      "polish-use",
      "refine-retired-other",
      "refine-retired-off",
      "refine-retired-guide",
    ])
      expect(size(id).minHeight).toBeGreaterThanOrEqual(44);
    expect(size("refine-retired-close-container")).toMatchObject({ width: 48, height: 48 });
    expect(card.getByText("使用已配置的 Groq")).not.toHaveProp("numberOfLines", 1);
  });
});

/** 设置 › AI 与模型 › 润色与问答模型. */
async function openAi() {
  await openTab("settings");
  await openSettingsRow("settings-ai");
  return screen.findByTestId("phone-ai");
}

describe("润色与问答模型 without the built-in polish", () => {
  it("says why the polish does not run and what to do, and has no card of the built-in service", async () => {
    const { backend } = await renderApp({ mock: retired() });
    await openTab("settings");
    expect(await screen.findByTestId("settings-group-ai")).toHaveTextContent(
      /AI 润色 待配置 · 仅识别/,
    );
    await openSettingsRow("settings-ai");
    expect(await screen.findByTestId("ai-polish")).toHaveTextContent(/AI 润色：待配置 · 仅识别/);
    const block = within(await screen.findByTestId("ai-polish-setup"));
    expect(block.getByText("待配置 · 仅识别")).toBeOnTheScreen();
    expect(
      block.getByText("内置 AI 润色已停止提供，语音识别不受影响。请添加自己的 AI 服务并设为当前。"),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("provider-llm-builtin")).toBeNull();
    expect(screen.getByTestId("current-llm")).toHaveTextContent("当前：未选择");
    await fireEvent.press(block.getByTestId("ai-polish-guide"));
    expect(backend.guidesOpened).toEqual([{ page: "groq", locale: "zh-CN" }]);
    // On the page itself the button opens Groq's settings over it, each time it is pressed.
    await fireEvent.press(block.getByTestId("polish-setup-groq"));
    expect(await screen.findByTestId("provider-form")).toBeOnTheScreen();
    await back();
    await gone("provider-sheet-sheet");
    await fireEvent.press(block.getByTestId("polish-setup-groq"));
    const sheet = within(await screen.findByTestId("provider-sheet-sheet"));
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq · 密钥已写入系统钥匙串")).toBeOnTheScreen();
    await gone("ai-polish-setup");
  });

  it("switches to a service that is ready from the page", async () => {
    const { backend } = await renderApp({ mock: retired(["groq"]) });
    await openAi();
    await fireEvent.press(within(screen.getByTestId("ai-polish-setup")).getByTestId("polish-use"));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(engines(backend).llm_provider).toBe("groq");
  });

  it("only says that the polish is off when the user turned it off", async () => {
    await renderApp({ mock: retired([], engineSettings({ refine_enabled: false })) });
    await openTab("settings");
    expect(await screen.findByTestId("settings-group-ai")).toHaveTextContent(/AI 润色 已关闭/);
    await openSettingsGroup("ai");
    expect(screen.getByTestId("refine-toggle")).not.toBeChecked();
    expect(screen.queryByTestId("refine-not-ready")).toBeNull();
    await fireEvent.press(screen.getByTestId("settings-ai"));
    expect(await screen.findByTestId("ai-polish")).toHaveTextContent(/AI 润色：关/);
    expect(screen.queryByTestId("ai-polish-setup")).toBeNull();
  });

  it("names another problem in the same words on every page, and opens the form that puts it right", async () => {
    await renderApp({ mock: engineSettings({ llm_provider: "groq" }) });
    await openTab("settings");
    await openSettingsGroup("ai");
    const said = /待配置 · 仅识别.*Groq：缺少密钥/;
    expect(screen.getByTestId("refine-not-ready")).toHaveTextContent(said);
    expect(screen.getByTestId("settings-ai")).toHaveTextContent(/Groq · 待配置.*Groq：缺少密钥/);
    await fireEvent.press(screen.getByTestId("refine-configure"));
    expect(await screen.findByTestId("provider-form")).toBeOnTheScreen();
    await back();
    await gone("provider-sheet-sheet");
    expect(screen.getByTestId("ai-polish-setup")).toHaveTextContent(said);
    expect(screen.queryByTestId("try-polish")).toBeNull();
    // The page's own button opens the same form again.
    await fireEvent.press(screen.getByTestId("ai-configure"));
    expect(await screen.findByTestId("provider-form")).toBeOnTheScreen();
  });

  it("marks the built-in polish among the fallback models as no longer offered, and removes it", async () => {
    const { backend } = await renderApp({
      mock: retired(
        ["groq"],
        engineSettings({
          llm_provider: "groq",
          llm_fallback: { enabled: true, models: [{ provider: "builtin", model: "" }] },
        }),
      ),
    });
    await openAi();
    const list = within(screen.getByTestId("fallback-llm-list"));
    expect(list.getByText("已停止提供")).toBeOnTheScreen();
    await fireEvent.press(list.getAllByRole("button", { name: /^移除/ })[0] as never);
    await waitFor(() => {
      expect(engines(backend).llm_fallback?.models).toEqual([]);
    });
    await waitFor(() => {
      expect(screen.queryByText("已停止提供")).toBeNull();
    });
  });
});

describe("试润色", () => {
  const groq = () => retired(["groq"], engineSettings({ llm_provider: "groq" }));

  it("polishes the app's own sentence with the preset in use and shows both texts, keeping nothing", async () => {
    const { backend } = await renderApp({
      mock: { ...groq(), phoneClipboard: "剪贴板里的内容" },
    });
    await openAi();
    const invoke = jest.spyOn(backend, "invoke");
    const block = within(screen.getByTestId("try-polish"));
    expect(
      block.getByText(
        "用一段固定的示例文字试一次，会消耗 Groq 账号的额度；不发送历史记录和剪贴板内容。",
      ),
    ).toBeOnTheScreen();
    expect(block.queryByTestId("try-polish-after")).toBeNull();
    await fireEvent.press(block.getByTestId("try-polish-run"));
    expect(block.getByTestId("try-polish-run")).toHaveTextContent("正在润色…");
    expect(block.getByTestId("try-polish-run")).toBeDisabled();
    const sample = "嗯那个明天上午十点我们开个会吧然后把上周的数据带过来啊不对是上上周的";
    expect(await block.findByTestId("try-polish-after", LONG)).toBeOnTheScreen();
    expect(block.getByTestId("try-polish-before")).toHaveTextContent(sample);
    expect(block.getByTestId("try-polish-result")).toHaveTextContent(/300 ms/);
    expect(invoke).toHaveBeenCalledWith("presets_try", {
      id: expect.any(Number),
      preset: engines(backend).refine_preset,
      prompt: null,
      text: sample,
    });
    expect(backend.peek().history_recent).toEqual([]);
    expect(backend.phoneClipboard).toBe("剪贴板里的内容");
  });

  it("says why it failed and can be tried again", async () => {
    const { backend } = await renderApp({ mock: groq() });
    await openAi();
    const invoke = hold(backend, "presets_try");
    await fireEvent.press(screen.getByTestId("try-polish-run"));
    const asked = invoke.mock.calls.find((call) => call[0] === "presets_try");
    if (asked === undefined) throw new Error("no presets_try");
    const { id } = asked[1] as { id: number };
    await act(async () => {
      backend.publish({
        type: "preset_try",
        id,
        outcome: { status: "failed", reason: "密钥无效" },
      });
      await Promise.resolve();
    });
    expect(await screen.findByTestId("try-polish-failed")).toHaveTextContent(
      "试润色失败：密钥无效",
    );
    expect(screen.getByTestId("try-polish-run")).toBeEnabled();
  });

  it("says that the sentence stays here when the service runs on this device", async () => {
    await renderApp({
      mock: engineSettings({
        llm_provider: "ollama",
        providers: { ollama: { llm_model: "qwen3:8b" } },
      }),
    });
    await openAi();
    const block = within(screen.getByTestId("try-polish"));
    expect(block.getByText("用一段固定的示例文字试一次，文字不离开本机。")).toBeOnTheScreen();
    expect(block.queryByText(/账号的额度/)).toBeNull();
  });

  it("is not offered for the built-in polish", async () => {
    await renderApp();
    await openAi();
    expect(screen.queryByTestId("try-polish")).toBeNull();
  });
});

describe("what the pages say about the polish", () => {
  it("the talk card promises it only when the take will be polished", async () => {
    const { backend } = await renderApp({ mock: retired(["groq"]) });
    expect(await screen.findByTestId("phone-mic-route")).toHaveTextContent(
      "松开后在手机上识别，结果自动复制",
    );
    await fireEvent.press(screen.getByTestId("polish-use"));
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-route")).toHaveTextContent(
        "松开后在手机上识别并润色，结果自动复制",
      );
    });
    // A scene that turns it off for its takes.
    await act(async () => {
      await backend.invoke("scenes_add", {
        scene: { ...mail, overrides: { refine_enabled: false } },
      });
      const id = backend.peek().scenes.find((s) => s.name === "邮件")?.id ?? "";
      await backend.invoke("settings_set_pinned_scene", { id });
    });
    expect(screen.getByTestId("phone-mic-route")).toHaveTextContent(
      "松开后在手机上识别，结果自动复制",
    );
  });

  it("the talk card says that a take sent to a computer uses the computer's settings", async () => {
    await renderApp({ mock: { devices: [computer] } });
    expect(await screen.findByTestId("phone-mic-config")).toHaveTextContent(
      "识别和 AI 润色使用电脑上的配置",
    );
    await fireEvent.press(screen.getByTestId("phone-route-phone"));
    expect(screen.queryByTestId("phone-mic-config")).toBeNull();
  });

  it("悬浮球's switch says it is the whole phone's, and leads to the services while none can polish", async () => {
    const granted = { microphone: true, overlay: true, notifications: true };
    await renderApp({
      bubble: fakeBubble({ permissions: granted }),
      mock: retired(),
    });
    await openTab("settings");
    await openSettingsRow("settings-bubble");
    expect(await screen.findByTestId("bubble-refine")).toHaveTextContent(
      /影响整部手机：与「设置 › AI 与模型」中的开关相同，「说话」页和悬浮球共用/,
    );
    const setup = within(screen.getByTestId("bubble-refine-setup"));
    expect(setup.getByText("待配置 · 仅识别")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("bubble-refine"));
    await gone("bubble-refine-setup");
    await fireEvent.press(screen.getByTestId("bubble-refine"));
    await fireEvent.press(await screen.findByRole("button", { name: "配置 AI 服务" }));
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
  });
});

describe("用量 without the built-in polish", () => {
  it("counts the recognition alone, and keeps the last days of the polish and the other providers", async () => {
    await renderApp({ mock: retired([], { usage: sampleUsage("near") }) });
    // Nothing of the polish is near a limit any more.
    expect(await screen.findByTestId("usage-notice-asr_near")).toBeOnTheScreen();
    expect(screen.queryByTestId("usage-notice-refine_near")).toBeNull();
    await openTab("settings");
    await openSettingsGroup("ai");
    const row = screen.getByTestId("settings-usage");
    expect(row).toHaveTextContent(/用量识别剩余 8 分钟/);
    expect(row).not.toHaveTextContent(/润色/);
    await fireEvent.press(row);
    expect(await screen.findByTestId("usage-card-asr")).toBeOnTheScreen();
    expect(screen.queryByTestId("usage-card-llm")).toBeNull();
    const history = within(screen.getByTestId("usage-card-llm-history"));
    expect(history.getByTestId("usage-week-llm")).toBeOnTheScreen();
    expect(history.getByText(zhT.t("usage.view.stopped"))).toBeOnTheScreen();
    expect(history.queryByText(/剩余/)).toBeNull();
    expect(screen.getByTestId("usage-others")).toBeOnTheScreen();
  });

  it("says when the day cannot be told", async () => {
    await renderApp({ mock: retired([], { usage: sampleUsage("unknown") }) });
    await openTab("settings");
    await openSettingsGroup("ai");
    expect(await screen.findByTestId("settings-usage")).toHaveTextContent(/用量暂时无法获取/);
  });

  it("has no card of the polish when it was not used", async () => {
    const quiet = (view: Partial<UsageView>): Partial<UsageView> => ({
      ...view,
      days: (view.days ?? []).map((d) => ({ ...d, refine: 0 })),
    });
    await renderApp({ mock: retired([], { usage: quiet(sampleUsage("ok")) }) });
    await openTab("settings");
    await openSettingsGroup("ai");
    const row = screen.getByTestId("settings-usage");
    expect(row).toHaveTextContent(/用量识别 23 \/ 60 分钟/);
    await fireEvent.press(row);
    expect(await screen.findByTestId("usage-card-asr")).toBeOnTheScreen();
    expect(screen.queryByTestId("usage-card-llm-history")).toBeNull();
    expect(screen.queryByTestId("usage-card-llm")).toBeNull();
  });
});
