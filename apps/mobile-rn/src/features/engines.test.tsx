// The phone's provider sheets (docs/dictation.md §3.3, §3.5): with a saved key the model list has
// every model the provider lists, headed with 测试连接's count and asked for again as it opens;
// Model Studio's sheet and its fallback note link the console page of free quota and usage.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { setupPageLabel, setupSteps, zhCN } from "@voltip/shared";
import { MOCK_PROBE_MS, MockBackend } from "@voltip/shared/mock";

import { openTab, renderApp } from "../test/render";

const LONG = { timeout: MOCK_PROBE_MS * 20 };

describe("the phone's provider sheets", () => {
  it("regression: with a saved key the model list has every model the provider lists, under 测试连接's count", async () => {
    // User report 2026-10-12: the list had the few suggested models while 测试连接 counted many.
    const backend = new MockBackend({
      role: "phone",
      probeModels: { groq: ["whisper-x", "distil-whisper-y", "whisper-large-v3-turbo"] },
    });
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: "gsk_saved" });
    const invoke = jest.spyOn(backend, "invoke");
    await renderApp({ backend });
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-speech"));
    const groq = await screen.findByTestId("provider-asr-groq");
    // A vendor's card shows its own mark (user request 2026-10-12); the built-in service its icon.
    expect(within(groq).getByTestId("provider-mark-groq")).toBeOnTheScreen();
    expect(
      within(screen.getByTestId("provider-asr-builtin")).queryByTestId(/^provider-mark-/),
    ).toBeNull();
    await fireEvent.press(within(groq).getByRole("button", { name: "Groq" }));
    const sheet = await screen.findByTestId("provider-sheet-sheet");
    // The sheet asks for the latest list as it opens, from an effect: the test waits for the call.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("provider_models_refresh", {
        provider: "groq",
        kind: "asr",
      });
    });
    await waitFor(() => {
      expect(within(sheet).getByTestId("provider-model-help")).toHaveTextContent(
        "列表包含服务商提供的 3 个可用模型，每次打开列表时更新。",
      );
    }, LONG);
    await fireEvent.press(within(sheet).getByTestId("provider-probe"));
    await waitFor(() => {
      expect(within(sheet).getByTestId("probe-result")).toHaveTextContent(
        `连接正常 · 3 个模型 · ${MOCK_PROBE_MS} ms`,
      );
    }, LONG);
    // Each time the list opens it is asked again; the provider's models are a group of their own.
    invoke.mockClear();
    await fireEvent.press(within(sheet).getByTestId("provider-model"));
    expect(invoke).toHaveBeenCalledWith("provider_models_refresh", {
      provider: "groq",
      kind: "asr",
    });
    const list = await screen.findByTestId("provider-model-sheet");
    expect(within(list).getByText("服务商提供（3）")).toBeOnTheScreen();
    expect(within(list).getByTestId("provider-model-option-whisper-x")).toBeOnTheScreen();
    // A suggested model the provider lists shows in both groups, checked once.
    expect(
      within(list).getByTestId("provider-model-again-option-whisper-large-v3-turbo"),
    ).toBeOnTheScreen();
    await fireEvent.press(within(list).getByTestId("provider-model-option-whisper-x"));
    await fireEvent.press(within(sheet).getByTestId("provider-save"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_set_engines", {
        engines: expect.objectContaining({ providers: { groq: { asr_model: "whisper-x" } } }),
      });
    });
  });

  it("Model Studio's sheet and fallback note link its page of free quota and usage", async () => {
    const backend = new MockBackend({ role: "phone" });
    await backend.invoke("provider_key_set", {
      provider: "aliyun",
      kind: "llm",
      value: "sk-saved",
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        llm_fallback: { enabled: true, models: [{ provider: "aliyun", model: "qwen3.8-flash" }] },
      },
    });
    await renderApp({ backend });
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-ai"));
    await fireEvent.press(await screen.findByTestId("fallback-llm-quota"));
    expect(backend.quotaPagesOpened).toEqual(["aliyun"]);
    const aliyun = await screen.findByTestId("provider-llm-aliyun");
    await fireEvent.press(within(aliyun).getByRole("button", { name: "阿里云百炼" }));
    const sheet = await screen.findByTestId("provider-sheet-sheet");
    expect(within(sheet).getByTestId("provider-quota-help")).toHaveTextContent(
      /百炼不提供查询接口/,
    );
    await fireEvent.press(within(sheet).getByTestId("provider-quota"));
    expect(backend.quotaPagesOpened).toEqual(["aliyun", "aliyun"]);
  });

  it("Kimi's sheet switches between its China and international sites (docs/dictation.md §3.2)", async () => {
    const backend = new MockBackend({ role: "phone" });
    await renderApp({ backend });
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-ai"));
    expect(
      within(await screen.findByTestId("provider-llm-glm")).getByTestId("provider-mark-glm"),
    ).toBeOnTheScreen();
    const kimi = await screen.findByTestId("provider-llm-kimi");
    await fireEvent.press(within(kimi).getByRole("button", { name: "Kimi" }));
    const sheet = await screen.findByTestId("provider-sheet-sheet");
    expect(within(sheet).getByTestId("provider-site")).toHaveTextContent(
      /两个站点的账号和密钥不通用/,
    );
    await fireEvent.press(within(sheet).getByTestId("provider-site-intl"));
    expect(within(sheet).getByTestId("provider-url")).toHaveProp(
      "value",
      "https://api.moonshot.ai/v1",
    );
    await fireEvent.press(within(sheet).getByText("获取密钥"));
    expect(backend.consolesOpened).toEqual(["kimi"]);
    expect(backend.consoleSites).toEqual(["intl"]);
    await fireEvent.press(within(sheet).getByTestId("provider-site-cn"));
    expect(within(sheet).getByTestId("provider-url")).toHaveProp("value", "");
  });
});

/** 设置 › `page`, then `provider`'s sheet for `kind`. */
async function openSheet(
  page: "settings-speech" | "settings-ai",
  kind: "asr" | "llm",
  provider: string,
  name: string,
) {
  await openTab("settings");
  await fireEvent.press(await screen.findByTestId(page));
  const card = await screen.findByTestId(`provider-${kind}-${provider}`);
  await fireEvent.press(within(card).getByRole("button", { name }));
  return within(await screen.findByTestId("provider-sheet-sheet"));
}

/** 保存 closes the sheet once everything is written; its card opens it again on what was saved. */
async function saveAndReopen(
  sheet: { getByTestId: typeof screen.getByTestId },
  kind: "asr" | "llm",
  provider: string,
  name: string,
) {
  await fireEvent.press(sheet.getByTestId("provider-save"));
  await waitFor(() => {
    expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
  });
  const card = screen.getByTestId(`provider-${kind}-${provider}`);
  await fireEvent.press(within(card).getByRole("button", { name }));
  return within(await screen.findByTestId("provider-sheet-sheet"));
}

async function pick(testID: string, option: string) {
  await fireEvent.press(screen.getByTestId(testID));
  await fireEvent.press(await screen.findByTestId(`${testID}-option-${option}`));
}

describe("a provider's sheet", () => {
  // #311: even a short dictation could use the output budget on reasoning alone.
  it("regression: Chat limits and thinking are editable for one model on the phone", async () => {
    const { backend } = await renderApp();
    const lookup = jest.spyOn(backend, "chatThinkingOptions");
    let sheet = await openSheet("settings-ai", "llm", "deepseek", "DeepSeek");
    const advanced = sheet.getByRole("button", { name: "高级设置", expanded: false });
    expect(sheet.queryByTestId("chat-tokens")).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "test-key");
    await fireEvent.press(advanced);
    expect(sheet.getByRole("button", { name: "高级设置", expanded: true })).toBeOnTheScreen();
    expect(lookup).toHaveBeenCalledWith({
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
    });
    expect(
      within(await sheet.findByTestId("chat-thinking")).getByText("自动（推荐）"),
    ).toBeOnTheScreen();
    await pick("chat-thinking", "provider_default");
    await pick("chat-tokens", "custom");
    await fireEvent.changeText(sheet.getByTestId("chat-custom-tokens"), "65537");
    await fireEvent.press(sheet.getByTestId("provider-save"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(/256.*65536/);
    expect(sheet.queryByTestId("chat-reasoning-warning")).toBeNull();
    await fireEvent.changeText(sheet.getByTestId("chat-custom-tokens"), "256");
    const warning = sheet.getByTestId("chat-reasoning-warning");
    expect(warning).toHaveTextContent(zhCN.engines.chat.reasoningWarning);
    expect(warning).toHaveProp("accessibilityLiveRegion", "polite");
    await fireEvent.changeText(sheet.getByTestId("chat-custom-tokens"), "16385");
    expect(sheet.queryByTestId("chat-reasoning-warning")).toBeNull();
    const options = () => backend.peek().settings.engines.providers?.deepseek?.chat_options;
    const again = async () => {
      sheet = await saveAndReopen(sheet, "llm", "deepseek", "DeepSeek");
      await fireEvent.press(sheet.getByTestId("chat-advanced"));
    };
    await again();
    expect(options()).toEqual([
      {
        base_url: "https://api.deepseek.com",
        model: "deepseek-flash",
        thinking: "provider_default",
        max_tokens: 16385,
      },
    ]);
    await pick("provider-model", "deepseek-v4-pro");
    expect(
      within(await sheet.findByTestId("chat-tokens")).getByText("自动（推荐）"),
    ).toBeOnTheScreen();
    await pick("chat-tokens", "4096");
    await again();
    expect(options()).toHaveLength(2);
    await fireEvent.press(await sheet.findByTestId("chat-reset"));
    await again();
    expect(options()).toHaveLength(1);
    await fireEvent.press(sheet.getByTestId("provider-reset"));
    await waitFor(() => {
      expect(sheet.getByTestId("chat-custom-tokens")).toHaveDisplayValue("16385");
    });
    await fireEvent.press(sheet.getByTestId("provider-reset"));
    await waitFor(() =>
      expect(backend.peek().settings.engines.providers?.deepseek?.chat_options).toBeUndefined(),
    );
  });

  it("the custom clean-up chooses its interface and, for Responses, the reasoning effort", async () => {
    const { backend } = await renderApp();
    let sheet = await openSheet("settings-ai", "llm", "custom", "自定义接口");
    expect(sheet.queryByTestId("provider-reasoning")).toBeNull();
    await fireEvent.press(sheet.getByText("Responses"));
    expect(sheet.getByText(/只随 Responses 请求发送/)).toBeOnTheScreen();
    await pick("provider-reasoning", "high");
    await fireEvent.changeText(sheet.getByTestId("provider-model-id"), "gpt-6-luna");
    await fireEvent.changeText(sheet.getByTestId("provider-url"), "http://192.168.1.20:8000/v1");
    sheet = await saveAndReopen(sheet, "llm", "custom", "自定义接口");
    expect(backend.peek().settings.engines.providers?.custom).toMatchObject({
      llm_api: "responses",
      llm_reasoning: "high",
    });
    // No effort: none is sent; Chat Completions again drops both.
    await pick("provider-reasoning", "");
    sheet = await saveAndReopen(sheet, "llm", "custom", "自定义接口");
    expect(backend.peek().settings.engines.providers?.custom?.llm_reasoning).toBeUndefined();
    await fireEvent.press(sheet.getByText("Chat Completions"));
    expect(sheet.queryByTestId("provider-reasoning")).toBeNull();
    await fireEvent.press(sheet.getByTestId("provider-save"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.providers?.custom?.llm_api).toBeUndefined();
    });
  });

  it("shows or hides a key, saves it with a note, deletes it, and 恢复默认 forgets the draft", async () => {
    await renderApp();
    let sheet = await openSheet("settings-speech", "asr", "groq", "Groq");
    const key = sheet.getByTestId("provider-key");
    expect(key).toHaveProp("secureTextEntry", true);
    await fireEvent.press(sheet.getByLabelText("显示密钥"));
    expect(sheet.getByTestId("provider-key")).toHaveProp("secureTextEntry", false);
    await fireEvent.press(sheet.getByLabelText("隐藏密钥"));
    expect(sheet.getByTestId("provider-key")).toHaveProp("secureTextEntry", true);
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_saved");
    sheet = await saveAndReopen(sheet, "asr", "groq", "Groq");
    expect(await screen.findByText("已保存 · Groq · 密钥已写入系统钥匙串")).toBeOnTheScreen();
    expect(sheet.getByTestId("provider-key")).toHaveDisplayValue("");
    await fireEvent.press(await sheet.findByTestId("provider-delete-key"));
    expect(await screen.findByText("已删除Groq的密钥")).toBeOnTheScreen();
    // A model by id the list does not have.
    await pick("provider-model", "__other__");
    await fireEvent.changeText(sheet.getByTestId("provider-model-id"), "whisper-x");
    await fireEvent.press(sheet.getByTestId("provider-reset"));
    expect(await screen.findByText("已恢复Groq的默认设置")).toBeOnTheScreen();
    expect(sheet.queryByTestId("provider-model-id")).toBeNull();
  });

  it("docs/dictation.md §3.15: a credential of several fields is saved as one value; 豆包语音 switches its set", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    let sheet = await openSheet("settings-speech", "asr", "volcengine_speech", "火山引擎豆包语音");
    expect(sheet.queryByTestId("provider-key")).toBeNull();
    expect(sheet.getByTestId("credential-help")).toHaveTextContent(/豆包语音控制台/);
    expect(sheet.getByTestId("credential-api_key")).toHaveProp("secureTextEntry", true);
    await fireEvent.press(sheet.getByLabelText("显示"));
    expect(sheet.getByTestId("credential-api_key")).toHaveProp("secureTextEntry", false);
    // The old console's set: its two fields, both needed while nothing is stored.
    await fireEvent.press(sheet.getByTestId("credential-set-app_token"));
    expect(sheet.queryByTestId("credential-api_key")).toBeNull();
    await fireEvent.changeText(sheet.getByTestId("credential-app_id"), "volc-app");
    await fireEvent.press(sheet.getByTestId("provider-save"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent("请填写 Access Token");
    await fireEvent.changeText(sheet.getByTestId("credential-access_token"), "volc-token");
    sheet = await saveAndReopen(sheet, "asr", "volcengine_speech", "火山引擎豆包语音");
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "volcengine_speech",
      kind: "asr",
      value: '{"set":"app_token","app_id":"volc-app","access_token":"volc-token"}',
    });
    await waitFor(() => {
      expect(sheet.getByTestId("credential-app_id")).toHaveProp(
        "placeholder",
        "已保存，留空则不变",
      );
    });
    expect(sheet.getByTestId("credential-app_id")).toHaveDisplayValue("");
  });

  it("tests a vendor without a model list with the form's credential and model", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    const sheet = await openSheet("settings-speech", "asr", "iflytek", "讯飞语音听写");
    expect(sheet.getByTestId("provider-model-help")).toHaveTextContent(/不提供模型清单/);
    await fireEvent.changeText(sheet.getByTestId("credential-app_id"), "595f23df");
    await fireEvent.changeText(sheet.getByTestId("credential-api_key"), "iat-key");
    await fireEvent.changeText(sheet.getByTestId("credential-api_secret"), "iat-secret");
    await fireEvent.press(sheet.getByTestId("provider-probe"));
    expect(invoke).toHaveBeenCalledWith("provider_probe", {
      provider: "iflytek",
      kind: "asr",
      baseUrl: null,
      key: '{"set":"default","app_id":"595f23df","api_key":"iat-key","api_secret":"iat-secret"}',
      model: null,
    });
    await waitFor(() => {
      expect(sheet.getByTestId("probe-result")).toHaveTextContent(`凭据有效 · ${MOCK_PROBE_MS} ms`);
    }, LONG);
  });

  it("regression: 测试连接 with a credential field left empty names the fields and sends nothing", async () => {
    // 2026-11-04, the packaged desktop app: with a field empty, 测试连接 answered 请先填写 API 密钥,
    // a field these forms do not have. The phone's sheet shares the check.
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    const sheet = await openSheet("settings-speech", "asr", "iflytek", "讯飞语音听写");
    await fireEvent.changeText(sheet.getByTestId("credential-app_id"), "595f23df");
    await fireEvent.press(sheet.getByTestId("provider-probe"));
    expect(sheet.getByTestId("probe-result")).toHaveTextContent("请填写 API Key、API Secret");
    expect(invoke).not.toHaveBeenCalledWith("provider_probe", expect.anything());
  });

  it("names on each recognition card whether it recognises while you speak and takes hot words", async () => {
    // docs/dictation.md §3.15. The phone shows no live preview, so the built-in service has none.
    await renderApp();
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-speech"));
    const abilities = async (id: string) =>
      within(await screen.findByTestId(`provider-asr-${id}`)).queryByTestId(
        `provider-asr-${id}-abilities`,
      );
    expect(await abilities("volcengine_speech")).toHaveTextContent("边说边识别热词");
    expect(await abilities("iflytek")).toHaveTextContent("边说边识别");
    expect(await abilities("glm")).toHaveTextContent("热词");
    expect(await abilities("builtin")).toHaveTextContent("热词");
    expect(await abilities("mimo")).toBeNull();
  });

  it("marks the realtime models and says under the model how it hears a take, as the model changes", async () => {
    await renderApp();
    const sheet = await openSheet("settings-speech", "asr", "stepfun", "阶跃星辰");
    // The two lines: how the model hears a take, then where the dictionary's terms go.
    expect(sheet.getByTestId("provider-abilities-help")).toHaveTextContent(
      "松开后识别整段录音。词典的词条作为热词发给识别服务。",
    );
    await fireEvent.press(sheet.getByTestId("provider-model"));
    const list = await screen.findByTestId("provider-model-sheet");
    const stream = within(list).getByTestId("provider-model-option-stepaudio-2.5-asr-stream");
    expect(stream).toHaveTextContent("stepaudio-2.5-asr-stream · 边说边识别", { exact: false });
    await fireEvent.press(stream);
    await waitFor(() => {
      expect(sheet.getByTestId("provider-abilities-help")).toHaveTextContent(
        "边说边识别：说话时就开始识别，松开后只等最后一句。词典的词条作为提示词发给识别服务。",
      );
    });
  });

  it("says when the core refuses to test a connection", async () => {
    const { backend } = await renderApp();
    const sheet = await openSheet("settings-speech", "asr", "groq", "Groq");
    jest.spyOn(backend, "invoke").mockRejectedValueOnce(new Error("unsupported"));
    await fireEvent.press(sheet.getByTestId("provider-probe"));
    expect(await sheet.findByText("这个服务不能测试连接")).toBeOnTheScreen();
  });

  it("switches back to the built-in service from its sheet", async () => {
    const backend = new MockBackend({ role: "phone" });
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: "gsk_saved" });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: { ...state.settings.engines, asr_provider: "groq" },
    });
    await renderApp({ backend });
    const sheet = await openSheet("settings-speech", "asr", "builtin", "内置服务");
    expect(
      sheet.getByText("内置服务的地址和密钥已包含在应用中，此处不显示，也无需填写。"),
    ).toBeOnTheScreen();
    expect(sheet.getByText("模型 Qwen/Qwen3-ASR-1.7B")).toBeOnTheScreen();
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到内置服务")).toBeOnTheScreen();
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    });
    // Nothing to set up (docs/dictation.md §3.16).
    expect(sheet.queryByTestId("provider-setup-guide")).toBeNull();
  });

  it("docs/dictation.md §3.16: 配置方法 lists the provider's steps and opens its pages and its guide section", async () => {
    const { backend } = await renderApp();
    const sheet = await openSheet("settings-speech", "asr", "tencent", "腾讯云语音识别");
    const steps = setupSteps("tencent", zhCN);
    expect(sheet.getByTestId("provider-setup-steps")).toHaveTextContent(
      steps.map((step, index) => `${index + 1}. ${step}`).join(""),
    );
    // The button's text follows its icon's glyph.
    expect(sheet.getByTestId("provider-setup")).toHaveTextContent(setupPageLabel("tencent", zhCN), {
      exact: false,
    });
    await fireEvent.press(sheet.getByTestId("provider-setup"));
    expect(backend.setupPagesOpened).toEqual(["tencent"]);
    await fireEvent.press(sheet.getByTestId("provider-console"));
    expect(backend.consolesOpened).toEqual(["tencent"]);
    // The key row no longer carries its own 获取密钥.
    expect(sheet.getAllByText("获取密钥")).toHaveLength(1);
    await fireEvent.press(sheet.getByTestId("provider-guide"));
    expect(backend.guidesOpened).toEqual([
      { page: "providers", locale: "zh-CN", provider: "tencent" },
    ]);
  });
});

describe("the service in use", () => {
  it("names the fallback model standing in, and who else may get the audio", async () => {
    const backend = new MockBackend({
      role: "phone",
      providerKeys: [{ provider: "groq", kind: "asr" }],
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        asr_fallback: { enabled: true, models: [{ provider: "groq", model: "whisper-large-v3" }] },
      },
    });
    await renderApp({ backend });
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-speech"));
    const current = await screen.findByTestId("current-asr");
    expect(current).toHaveTextContent(/^当前：内置服务 · /);
    expect(screen.getByText(/；额度用完时改发给Groq$/)).toBeOnTheScreen();
    await act(async () => {
      backend.simulateQuotaExhausted("asr", Date.now() + 3_600_000);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("current-asr")).toHaveTextContent(
        "当前：Groq · whisper-large-v3（候补）",
      );
    });
  });

  it("docs/dictation.md §21.7: sets the output language on the AI page, and says when the polish is off", async () => {
    const { backend } = await renderApp();
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-ai"));
    const row = await screen.findByTestId("output-language");
    expect(row).toHaveTextContent(/跟随原文/);
    expect(screen.queryByTestId("output-language-off")).toBeNull();
    await fireEvent.press(row);
    await fireEvent.press(await screen.findByTestId("output-language-option-en"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_language).toBe("en");
    });
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(screen.getByTestId("output-language"));
    await fireEvent.press(await screen.findByTestId("output-language-option-en"));
    expect(invoke).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("output-language"));
    await fireEvent.press(await screen.findByTestId("output-language-option-"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_language).toBeUndefined();
    });
    await fireEvent.press(screen.getByTestId("refine-toggle"));
    expect(await screen.findByTestId("output-language-off")).toHaveTextContent(
      "AI 润色已关闭：只有开启了 AI 润色的场景会按输出语言翻译。",
    );
  });

  it("changes the Chinese script, and asks nothing for the one already chosen", async () => {
    const { backend } = await renderApp();
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-speech"));
    const script = within(await screen.findByTestId("chinese-script"));
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(script.getByText("简体"));
    expect(invoke).not.toHaveBeenCalled();
    await fireEvent.press(script.getByText("繁体"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.chinese_script).toBe("traditional");
    });
  });
});
