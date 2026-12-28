// Saving a provider on the phone (docs/dictation.md §3.19): the key goes to the secret store first
// and the settings second, the sheet says what was saved only once it was, and a failure keeps the
// form, what was typed and the provider in use.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { type ProviderId, defaultEngineSettings } from "@voltip/shared";
import {
  MOCK_KEY_STORE_FAILURE,
  MOCK_SETTINGS_FAILURE,
  type MockBackend,
} from "@voltip/shared/mock";
import { DeviceEventEmitter } from "react-native";

import { openSettingsRow, openTab, renderApp } from "../test/render";

const PAGE = { asr: "settings-speech", llm: "settings-ai" } as const;

/** `provider`'s sheet for `kind`, opened from its card. */
async function openSheet(kind: "asr" | "llm", provider: ProviderId, name: string) {
  await openTab("settings");
  await openSettingsRow(PAGE[kind]);
  const card = await screen.findByTestId(`provider-${kind}-${provider}`);
  await fireEvent.press(within(card).getByRole("button", { name }));
  return within(await screen.findByTestId("provider-sheet-sheet"));
}

/** The writes `backend` was asked for, in order. */
function writes(invoke: jest.SpyInstance): string[] {
  return invoke.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((name) => name === "provider_key_set" || name === "settings_patch_engines");
}

const engines = (backend: MockBackend) => backend.peek().settings.engines;

/** All that is said of a write without an answer in time. */
const PENDING = /^保存尚未完成，可能正在等待系统钥匙串确认。请稍后查看是否已保存。$/;

describe("saving a provider", () => {
  it("regression: the key is written before the settings that switch to its provider", async () => {
    // The sheet sent both at once, the settings first: a key the secret store refused left the
    // provider in use without one.
    const { backend } = await renderApp();
    const sheet = await openSheet("asr", "groq", "Groq");
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq · 密钥已写入系统钥匙串")).toBeOnTheScreen();
    expect(writes(invoke)).toEqual(["provider_key_set", "settings_patch_engines"]);
    expect(engines(backend).asr_provider).toBe("groq");
    await waitFor(() => {
      expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    });
  });

  it("regression: a key the secret store refused is not reported as saved, and nothing switches", async () => {
    // 「已切换到 Groq · 密钥已写入系统钥匙串」 was shown before the store had answered.
    const { backend } = await renderApp({ mock: { keyStoreFailure: MOCK_KEY_STORE_FAILURE } });
    const sheet = await openSheet("asr", "groq", "Groq");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(
      /^密钥未保存：.*。设置和当前服务商均未更改。$/,
    );
    expect(screen.queryByText(/已切换到 Groq/)).toBeNull();
    expect(engines(backend).asr_provider).toBe("builtin");
    // The form is still there with what was typed, and the next try goes through.
    expect(sheet.getByTestId("provider-key")).toHaveDisplayValue("gsk_test");
    await act(async () => {
      backend.simulateKeyStoreFailure(null);
      await Promise.resolve();
    });
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq · 密钥已写入系统钥匙串")).toBeOnTheScreen();
    expect(engines(backend).asr_provider).toBe("groq");
  });

  it("regression: settings that could not be written are not reported as saved; the key that was is kept", async () => {
    const { backend } = await renderApp({ mock: { settingsFailure: MOCK_SETTINGS_FAILURE } });
    const sheet = await openSheet("asr", "groq", "Groq");
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(
      /^密钥已保存，但设置未保存：.*。当前服务商未更改，可以重试。$/,
    );
    expect(screen.queryByText(/已切换到 Groq/)).toBeNull();
    expect(engines(backend).asr_provider).toBe("builtin");
    // The key is stored: it leaves the field, and a retry writes the settings alone.
    expect(sheet.getByTestId("provider-key")).toHaveDisplayValue("");
    await act(async () => {
      backend.simulateSettingsFailure(null);
      await Promise.resolve();
    });
    invoke.mockClear();
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(writes(invoke)).toEqual(["settings_patch_engines"]);
    expect(engines(backend).asr_provider).toBe("groq");
  });
});

const GROQ_KEY = [
  { provider: "groq", kind: "asr" },
  { provider: "groq", kind: "llm" },
] as const;

describe("a write the core does not answer in time", () => {
  // The core stops waiting while the secret store is still busy: 「密钥未保存」 was said, and the key
  // was stored a moment later.
  it("regression: a key without an answer keeps the form and the key, and claims neither", async () => {
    const { backend } = await renderApp({ mock: { unanswered: "provider_key_set" } });
    const sheet = await openSheet("asr", "groq", "Groq");
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(PENDING);
    expect(sheet.getByTestId("provider-key")).toHaveDisplayValue("gsk_test");
    expect(writes(invoke)).toEqual([]);
    expect(engines(backend).asr_provider).toBe("builtin");
    await act(async () => {
      backend.simulateUnanswered(null);
      await Promise.resolve();
    });
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq · 密钥已写入系统钥匙串")).toBeOnTheScreen();
  });

  it("regression: settings without an answer are not said to be unchanged after the key was saved", async () => {
    await renderApp({ mock: { unanswered: "settings_patch_engines" } });
    const sheet = await openSheet("asr", "groq", "Groq");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(PENDING);
    // The key was saved for certain: it leaves the field.
    expect(sheet.getByTestId("provider-key")).toHaveDisplayValue("");
  });

  it("regression: a deletion without an answer does not say that the key is still there", async () => {
    await renderApp({ mock: { providerKeys: GROQ_KEY, unanswered: "provider_key_set" } });
    const sheet = await openSheet("llm", "groq", "Groq");
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(
      /^删除尚未完成，可能正在等待系统钥匙串确认。请稍后查看密钥是否已删除。$/,
    );
  });
});

/** The next `core_commit` waits until `release` is called: the core has not answered yet. */
function holdCommit(backend: MockBackend) {
  const original = backend.invoke.bind(backend);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = jest
    .spyOn(backend, "invoke")
    .mockImplementation((name, ...args) =>
      ["core_commit"].includes(name)
        ? held.then(() => original(name, ...args))
        : original(name, ...args),
    );
  const commits = () => spy.mock.calls.filter((call) => call[0] === "core_commit").length;
  return {
    commits,
    release: async () => {
      await act(async () => {
        release();
        await held;
      });
    },
  };
}

const back = async () => {
  await act(async () => {
    DeviceEventEmitter.emit("hardwareBackPress");
    await Promise.resolve();
  });
};

const gone = async (testID: string) => {
  await waitFor(() => {
    expect(screen.queryByTestId(testID)).toBeNull();
  });
};

describe("while a write runs", () => {
  it("says so on the button, refuses every other one, and writes once however often it is pressed", async () => {
    const { backend } = await renderApp({ mock: { providerKeys: GROQ_KEY } });
    const sheet = await openSheet("asr", "groq", "Groq");
    const held = holdCommit(backend);
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(sheet.getByTestId("provider-use")).toHaveTextContent("正在保存…");
    for (const id of [
      "provider-use",
      "provider-save",
      "provider-reset",
      "provider-delete-key",
    ] as const) {
      expect(sheet.getByTestId(id)).toBeDisabled();
      await fireEvent.press(sheet.getByTestId(id));
    }
    expect(screen.queryByText(/已切换到 Groq/)).toBeNull();
    await held.release();
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(held.commits()).toBe(1);
  });

  it("goes on when the sheet is closed, and the page says how it ended", async () => {
    const { backend } = await renderApp({
      mock: { providerKeys: GROQ_KEY, settingsFailure: MOCK_SETTINGS_FAILURE },
    });
    const sheet = await openSheet("asr", "groq", "Groq");
    const held = holdCommit(backend);
    await fireEvent.press(sheet.getByTestId("provider-use"));
    await back();
    await gone("provider-sheet-sheet");
    await held.release();
    expect(await screen.findByText(/^设置未保存：.*。当前服务商未更改。$/)).toBeOnTheScreen();
    expect(engines(backend).asr_provider).toBe("builtin");
  });

  it("leaves a sheet opened meanwhile alone", async () => {
    const { backend } = await renderApp({ mock: { providerKeys: GROQ_KEY } });
    const sheet = await openSheet("asr", "groq", "Groq");
    const held = holdCommit(backend);
    await fireEvent.press(sheet.getByTestId("provider-use"));
    await back();
    await gone("provider-sheet-sheet");
    const other = within(screen.getByTestId("provider-asr-custom"));
    await fireEvent.press(other.getByRole("button", { name: "自定义接口" }));
    await held.release();
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(screen.getByTestId("provider-form")).toBeOnTheScreen();
  });
});

describe("choosing the AI polish's service", () => {
  const off = { engines: { ...defaultEngineSettings(), refine_enabled: false } };

  it("offers to turn the polish on with it while the polish is off", async () => {
    const { backend } = await renderApp({ mock: { settings: off } });
    const sheet = await openSheet("llm", "groq", "Groq");
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_test");
    expect(sheet.getByTestId("provider-use-polish")).toHaveTextContent("设为当前并开启润色");
    await fireEvent.press(sheet.getByTestId("provider-use-polish"));
    expect(
      await screen.findByText("已切换到 Groq，并开启 AI 润色 · 密钥已写入系统钥匙串"),
    ).toBeOnTheScreen();
    expect(engines(backend)).toMatchObject({ llm_provider: "groq", refine_enabled: true });
    await gone("provider-sheet-sheet");
  });

  it("leaves the polish off with 设为当前 alone", async () => {
    const { backend } = await renderApp({ mock: { settings: off, providerKeys: GROQ_KEY } });
    const sheet = await openSheet("llm", "groq", "Groq");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(engines(backend)).toMatchObject({ llm_provider: "groq", refine_enabled: false });
  });

  it("has one button for it while the polish is on, and none on the recognition's sheet", async () => {
    await renderApp();
    const sheet = await openSheet("llm", "groq", "Groq");
    expect(sheet.getByTestId("provider-use")).toBeOnTheScreen();
    expect(sheet.queryByTestId("provider-use-polish")).toBeNull();
  });
});

describe("the action on a provider's card", () => {
  const page = async (kind: "asr" | "llm") => {
    await openTab("settings");
    await openSettingsRow(PAGE[kind]);
  };
  const card = async (kind: "asr" | "llm", id: ProviderId) =>
    within(await screen.findByTestId(`provider-${kind}-${id}`));

  // The computer's card says what is missing and opens the form there; the phone's had nothing on
  // it, and its sheet offered 设为当前 for a provider that could not run.
  it("regression: a provider without its key is not switched to; its card opens the form on the key", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await page("asr");
    const openai = await card("asr", "openai");
    const { asr_ready: ready } = backend.peek().engines;
    expect(openai.queryByRole("button", { name: /设为当前/ })).toBeNull();
    // The cards' buttons all say 填写密钥: read aloud, each has its provider's name with it.
    const fill = openai.getByRole("button", { name: "填写密钥 · OpenAI" });
    expect(fill).toHaveTextContent("填写密钥");
    await fireEvent.press(fill);
    const sheet = within(await screen.findByTestId("provider-sheet-sheet"));
    expect(sheet.getByTestId("provider-key")).toHaveProp("autoFocus", true);
    expect(writes(invoke)).toEqual([]);
    // Pressed without a key the form says so, and nothing changes.
    expect(sheet.getByTestId("provider-use")).toHaveTextContent("保存并设为当前");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toBeOnTheScreen();
    expect(writes(invoke)).toEqual([]);
    expect(engines(backend).asr_provider).toBe("builtin");
    expect(backend.peek().engines.asr_ready).toBe(ready);
    // With one it is saved first, and only then used.
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "sk-test");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    await waitFor(() => {
      expect(engines(backend).asr_provider).toBe("openai");
    });
    expect(writes(invoke)).toEqual(["provider_key_set", "settings_patch_engines"]);
    expect(backend.peek().engines.asr_issue).toBeUndefined();
  });

  it.each([
    ["custom", "asr", "填写接口地址 · 自定义接口", "provider-url"],
    ["ollama", "llm", "选择模型 · Ollama", "provider-model-id"],
    ["tencent", "asr", "填写密钥 · 腾讯云语音识别", "credential-app_id"],
  ] as const)("%s's card opens its form on what it still needs", async (id, kind, name, field) => {
    await renderApp();
    await page(kind);
    await fireEvent.press((await card(kind, id)).getByRole("button", { name }));
    const sheet = within(await screen.findByTestId("provider-sheet-sheet"));
    expect(sheet.getByTestId(field)).toHaveProp("autoFocus", true);
  });

  it("opening a card to look at it raises no keyboard", async () => {
    await renderApp();
    const sheet = await openSheet("asr", "openai", "OpenAI");
    expect(sheet.getByTestId("provider-key")).not.toHaveProp("autoFocus", true);
  });

  it("one that can run is switched to from its card, and the message takes it back", async () => {
    const { backend } = await renderApp({ mock: { providerKeys: GROQ_KEY } });
    await page("asr");
    const groq = await card("asr", "groq");
    await fireEvent.press(groq.getByRole("button", { name: "设为当前 · Groq" }));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(engines(backend).asr_provider).toBe("groq");
    expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    // In use, it has nothing to switch to.
    expect(groq.queryByRole("button", { name: /设为当前/ })).toBeNull();
    await fireEvent.press(screen.getByText("撤销"));
    await waitFor(() => {
      expect(engines(backend).asr_provider).toBe("builtin");
    });
    expect(await screen.findByText("已切换到内置服务")).toBeOnTheScreen();
  });

  it("says why it could not be switched to", async () => {
    const { backend } = await renderApp({
      mock: { providerKeys: GROQ_KEY, settingsFailure: MOCK_SETTINGS_FAILURE },
    });
    await page("asr");
    await fireEvent.press(
      (await card("asr", "groq")).getByRole("button", { name: "设为当前 · Groq" }),
    );
    expect(await screen.findByText(/^设置未保存：.*。当前服务商未更改。$/)).toBeOnTheScreen();
    expect(engines(backend).asr_provider).toBe("builtin");
  });
});

describe("a key both of a vendor's services use", () => {
  const recognising = {
    providerKeys: GROQ_KEY,
    settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" as const } },
  };

  it("is used again without typing it, and the form says so", async () => {
    const { backend } = await renderApp({ mock: recognising });
    const sheet = await openSheet("llm", "groq", "Groq");
    expect(sheet.getByTestId("provider-key-saved")).toHaveTextContent(
      "使用本机已保存的密钥语音识别已在使用这个密钥，无需重新填写。",
    );
    // Typing another one replaces it for both.
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "gsk_other");
    expect(sheet.queryByTestId("provider-key-saved")).toBeNull();
    await fireEvent.changeText(sheet.getByTestId("provider-key"), "");
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await screen.findByText("已切换到 Groq")).toBeOnTheScreen();
    expect(writes(invoke)).toEqual(["settings_patch_engines"]);
    expect(engines(backend).llm_provider).toBe("groq");
  });

  it("is deleted only after its effect on the other service was confirmed", async () => {
    const { backend } = await renderApp({ mock: recognising });
    const sheet = await openSheet("llm", "groq", "Groq");
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    const ask = within(await screen.findByTestId("provider-delete-confirm-sheet"));
    expect(ask.getByText("删除 Groq 的密钥？")).toBeOnTheScreen();
    expect(
      ask.getByText("语音识别正在使用同一个密钥，删除后语音识别将无法使用，直到重新填写密钥。"),
    ).toBeOnTheScreen();
    // Android's back closes the question alone.
    await back();
    await gone("provider-delete-confirm-sheet");
    expect(screen.getByTestId("provider-form")).toBeOnTheScreen();
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    await fireEvent.press(await screen.findByTestId("provider-delete-confirm-cancel"));
    await gone("provider-delete-confirm-sheet");
    expect(writes(invoke)).toEqual([]);
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    await fireEvent.press(await screen.findByTestId("provider-delete-confirm-confirm"));
    // The sheet stays open and says it itself: the page's message would lie behind it.
    expect(await sheet.findByTestId("provider-done")).toHaveTextContent("已删除 Groq 的密钥");
    expect(writes(invoke)).toEqual(["provider_key_set"]);
    await waitFor(() => {
      expect(sheet.queryByTestId("provider-delete-key")).toBeNull();
    });
  });

  it("names the other service's fallback models when only those use it", async () => {
    await renderApp({
      mock: {
        providerKeys: GROQ_KEY,
        settings: {
          engines: {
            ...defaultEngineSettings(),
            asr_fallback: {
              enabled: true,
              models: [{ provider: "groq", model: "whisper-large-v3" }],
            },
          },
        },
      },
    });
    const sheet = await openSheet("llm", "groq", "Groq");
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    expect(
      within(await screen.findByTestId("provider-delete-confirm-sheet")).getByText(
        "语音识别的备用模型正在使用同一个密钥，删除后这些备用模型将无法使用。",
      ),
    ).toBeOnTheScreen();
  });

  it("is deleted at once when nothing else uses it, and stays when the store refuses", async () => {
    const { backend } = await renderApp({ mock: { providerKeys: GROQ_KEY } });
    const sheet = await openSheet("llm", "groq", "Groq");
    await act(async () => {
      backend.simulateKeyStoreFailure(MOCK_KEY_STORE_FAILURE);
      await Promise.resolve();
    });
    await fireEvent.press(sheet.getByTestId("provider-delete-key"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(/^密钥未删除：/);
    expect(screen.queryByTestId("provider-delete-confirm-sheet")).toBeNull();
    expect(sheet.getByTestId("provider-delete-key")).toBeEnabled();
  });
});

describe("what else a sheet writes", () => {
  it("keeps the form when 恢复默认 could not be written", async () => {
    const { backend } = await renderApp({
      mock: {
        settings: {
          engines: {
            ...defaultEngineSettings(),
            providers: { groq: { asr_url: "https://example.com/v1" } },
          },
        },
        settingsFailure: MOCK_SETTINGS_FAILURE,
      },
    });
    const sheet = await openSheet("asr", "groq", "Groq");
    expect(sheet.getByTestId("provider-url")).toHaveDisplayValue("https://example.com/v1");
    await fireEvent.press(sheet.getByTestId("provider-reset"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(/^设置未保存：/);
    expect(sheet.getByTestId("provider-url")).toHaveDisplayValue("https://example.com/v1");
    await act(async () => {
      backend.simulateSettingsFailure(null);
      await Promise.resolve();
    });
    await fireEvent.press(sheet.getByTestId("provider-reset"));
    expect(await sheet.findByTestId("provider-done")).toHaveTextContent("已恢复 Groq 的默认设置");
    expect(sheet.getByTestId("provider-url")).toHaveDisplayValue("");
  });

  it("says on the built-in service's sheet that it could not be switched to", async () => {
    const { backend } = await renderApp({
      mock: {
        providerKeys: GROQ_KEY,
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
        settingsFailure: MOCK_SETTINGS_FAILURE,
      },
    });
    const sheet = await openSheet("asr", "builtin", "内置服务");
    await fireEvent.press(sheet.getByTestId("provider-use"));
    expect(await sheet.findByTestId("provider-problem")).toHaveTextContent(/^设置未保存：/);
    expect(engines(backend).asr_provider).toBe("groq");
  });

  it("saves the built-in service's model and says so on the sheet", async () => {
    const { backend } = await renderApp({
      mock: { builtIn: { asr: { model: "a", models: ["a", "b"], key: true } } },
    });
    const sheet = await openSheet("asr", "builtin", "内置服务");
    await fireEvent.press(sheet.getByTestId("builtin-asr-model"));
    await fireEvent.press(await screen.findByTestId("builtin-asr-model-option-b"));
    expect(await sheet.findByTestId("provider-done")).toHaveTextContent("已保存 · 内置服务");
    expect(engines(backend).providers?.builtin?.asr_model).toBe("b");
  });

  it("opens Groq's illustrated tutorial from its setup steps, in the app's language", async () => {
    const { backend } = await renderApp();
    const sheet = await openSheet("llm", "groq", "Groq");
    await fireEvent.press(sheet.getByTestId("provider-tutorial"));
    expect(backend.guidesOpened).toEqual([{ page: "groq", locale: "zh-CN" }]);
    await back();
    await gone("provider-sheet-sheet");
    const other = within(screen.getByTestId("provider-llm-deepseek"));
    await fireEvent.press(other.getByRole("button", { name: "DeepSeek" }));
    expect(await screen.findByTestId("provider-setup-guide")).toBeOnTheScreen();
    expect(screen.queryByTestId("provider-tutorial")).toBeNull();
  });
});
