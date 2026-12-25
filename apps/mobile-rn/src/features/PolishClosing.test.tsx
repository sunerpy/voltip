// The closing of the built-in AI polish on the phone (docs/dictation.md §3.19): the sheet that tells
// of it once over 说话, and the card that stays there.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { type HistoryEntry, type ProviderId, defaultEngineSettings } from "@voltip/shared";
import {
  MOCK_SETTINGS_FAILURE,
  type MockBackend,
  type MockBackendOptions,
} from "@voltip/shared/mock";
import { AppState, DeviceEventEmitter, StyleSheet } from "react-native";

import { hold, openSettingsRow, openTab, renderApp } from "../test/render";

const TITLE = "内置 AI 润色将于 2027 年 1 月 15 日关闭";

/** Something recognised before this start: the phone is not new to the user. */
const entry: HistoryEntry = {
  id: "00000000-0000-4000-8000-000000000001",
  at_ms: 1_758_700_000_000,
  raw_text: "你好",
  text: "你好。",
  refined: true,
  asr_model: "Qwen3-ASR",
  duration_ms: 2_000,
  asr_ms: 300,
  outcome: { kind: "clipboard", reason: "phone" },
  starred: false,
  mode: "whole_take",
  kind: "dictation",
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

/** The closing announced to someone who used the phone before, with `keys` saved. */
const announced = (keys: ProviderId[] = [], more: MockBackendOptions = {}): MockBackendOptions => ({
  refineClosing: "announced",
  history: [entry],
  providerKeys: keys.map((provider) => ({ provider, kind: "llm" as const })),
  ...more,
});

const llm = (llm_provider: ProviderId) => ({
  settings: { engines: { ...defaultEngineSettings(), llm_provider } },
});

const settings = (backend: MockBackend) => backend.peek().settings;

const back = () =>
  act(async () => {
    DeviceEventEmitter.emit("hardwareBackPress");
    await Promise.resolve();
  });

/** `ms` pass; long enough by default for the sheet to have come. */
const pass = (ms = 6000) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const sheet = () => screen.queryByTestId("polish-closing-sheet");
const come = () => screen.findByTestId("polish-closing-sheet");
const gone = async (testID: string) => {
  await waitFor(() => {
    expect(screen.queryByTestId(testID)).toBeNull();
  });
};

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("the sheet about the built-in AI polish's closing", () => {
  it("comes once the app has opened, and Android's back is 稍后处理: it does not come back, the card stays", async () => {
    const { backend } = await renderApp({ mock: announced() });
    const asked = within(await come());
    expect(asked.getByText(TITLE)).toHaveProp("accessibilityRole", "header");
    expect(asked.getByText(/届时如需自动整理在手机上识别的文字/)).toBeOnTheScreen();
    expect(asked.getByText("语音识别不受影响，继续免费提供，无需配置。")).toBeOnTheScreen();
    expect(asked.getByText("推荐申请 Groq 密钥，免费额度通常足够日常使用。")).toBeOnTheScreen();
    expect(asked.queryByTestId("polish-closing-computers")).toBeNull();
    await back();
    await gone("polish-closing-sheet");
    expect(settings(backend).refine_reminder).toBe("reminded");
    expect(settings(backend).engines.llm_provider).toBe("builtin");
    expect(screen.getByTestId("refine-retired")).toBeOnTheScreen();
    await openTab("settings");
    await openTab("talk");
    await pass();
    expect(sheet()).toBeNull();
  });

  it.each([
    ["稍后处理", "polish-closing-later"],
    ["a tap beside it", "polish-closing-scrim"],
  ])("is answered with %s as well", async (_what, testID) => {
    const { backend } = await renderApp({ mock: announced() });
    await come();
    await fireEvent.press(screen.getByTestId(testID, { includeHiddenElements: true }));
    await gone("polish-closing-sheet");
    expect(settings(backend).refine_reminder).toBe("reminded");
  });

  it("goes when it is answered even if that could not be saved", async () => {
    const { backend } = await renderApp({ mock: announced() });
    await come();
    jest.spyOn(backend, "invoke").mockRejectedValue(new Error("disk full"));
    await fireEvent.press(screen.getByTestId("polish-closing-later"));
    await gone("polish-closing-sheet");
    await pass();
    expect(sheet()).toBeNull();
  });

  it("says on the closing day itself that it is about to stop", async () => {
    await renderApp({ mock: announced([], { refineClosing: "due" }) });
    expect(within(await come()).getByText("内置 AI 润色即将停止")).toBeOnTheScreen();
  });

  it("leads to Groq's settings", async () => {
    const { backend } = await renderApp({ mock: announced() });
    await fireEvent.press(within(await come()).getByRole("button", { name: "配置 Groq 密钥" }));
    expect(
      within(await screen.findByTestId("provider-sheet-sheet")).getByText("Groq"),
    ).toBeOnTheScreen();
    await gone("polish-closing-sheet");
    expect(settings(backend).refine_reminder).toBe("reminded");
  });

  it("leads to the other services, and opens the tutorial without being answered by it", async () => {
    const { backend } = await renderApp({ mock: announced(), language: "en-US" });
    const asked = within(await come());
    expect(asked.getByText("The built-in AI polish closes on January 15, 2027")).toBeOnTheScreen();
    await fireEvent.press(asked.getByRole("button", { name: "Read the guide" }));
    expect(backend.guidesOpened).toEqual([{ page: "groq", locale: "en" }]);
    expect(settings(backend).refine_reminder).toBeUndefined();
    await fireEvent.press(asked.getByRole("button", { name: "Choose another service" }));
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
    await gone("polish-closing-sheet");
    expect(screen.queryByTestId("provider-sheet-sheet")).toBeNull();
    expect(settings(backend).refine_reminder).toBe("reminded");
  });

  it("hands the polish to the one service that is ready, saying first who gets the text", async () => {
    const { backend } = await renderApp({ mock: announced(["groq"]) });
    const asked = within(await come());
    expect(asked.getByTestId("polish-use-target")).toHaveTextContent("文本发送到 api.groq.com");
    // One is ready: nothing to apply for.
    expect(asked.queryByText(/推荐申请 Groq/)).toBeNull();
    await fireEvent.press(asked.getByRole("button", { name: "使用已配置的 Groq" }));
    await gone("polish-closing-sheet");
    expect(screen.getByText("已切换到 Groq")).toBeOnTheScreen();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    expect(settings(backend)).toMatchObject({
      engines: { llm_provider: "groq" },
      refine_reminder: "reminded",
    });
  });

  it("lists the services that are ready over itself, and back closes only that list", async () => {
    const { backend } = await renderApp({ mock: announced(["groq", "deepseek"]) });
    await fireEvent.press(within(await come()).getByRole("button", { name: "使用已配置的服务" }));
    expect(await screen.findByTestId("polish-choose-sheet")).toBeOnTheScreen();
    await back();
    await gone("polish-choose-sheet");
    expect(sheet()).toBeOnTheScreen();
    expect(settings(backend).refine_reminder).toBeUndefined();
    await fireEvent.press(within(await come()).getByTestId("polish-choose"));
    await fireEvent.press(await screen.findByTestId("polish-choose-option-deepseek"));
    await gone("polish-closing-sheet");
    expect(settings(backend)).toMatchObject({
      engines: { llm_provider: "deepseek" },
      refine_reminder: "reminded",
    });
  });

  it("stays, and says so itself, when the service could not be switched to", async () => {
    const { backend } = await renderApp({
      mock: announced(["groq"], { settingsFailure: MOCK_SETTINGS_FAILURE }),
    });
    const asked = within(await come());
    await fireEvent.press(asked.getByTestId("polish-use"));
    // The page's message would lie behind the sheet.
    expect(await asked.findByTestId("polish-closing-problem")).toHaveTextContent(
      /^设置未保存：.*。当前服务商未更改。$/,
    );
    expect(settings(backend).engines.llm_provider).toBe("builtin");
    expect(settings(backend).refine_reminder).toBeUndefined();
  });

  it("closed before the answer came, it leaves a failure to the page's message", async () => {
    const { backend } = await renderApp({ mock: announced(["groq"]) });
    const asked = within(await come());
    let refuse: (reason: string) => void = () => undefined;
    const invoke = backend.invoke.bind(backend);
    jest.spyOn(backend, "invoke").mockImplementation((name, ...args) =>
      ["core_commit"].includes(name)
        ? new Promise((_, reject) => {
            refuse = reject;
          })
        : invoke(name, ...args),
    );
    await fireEvent.press(asked.getByTestId("polish-use"));
    await back();
    await gone("polish-closing-sheet");
    await act(async () => {
      refuse("disk full");
      await Promise.resolve();
    });
    expect(await screen.findByText("设置未保存：disk full。当前服务商未更改。")).toBeOnTheScreen();
    expect(settings(backend).engines.llm_provider).toBe("builtin");
  });

  it("with a computer paired says that its recordings use the computer's settings", async () => {
    await renderApp({ mock: announced([], { devices: [computer] }) });
    expect(within(await come()).getByTestId("polish-closing-computers")).toHaveTextContent(
      "发送到电脑的录音使用电脑上的 AI 配置，不受这里的选择影响。",
    );
  });

  it("keeps every button at least 44 dp high with a label that wraps", async () => {
    await renderApp({ mock: announced(["groq"]) });
    const asked = within(await come());
    for (const id of [
      "polish-use",
      "polish-closing-other",
      "polish-closing-guide",
      "polish-closing-later",
    ]) {
      const style = StyleSheet.flatten(asked.getByTestId(id).props.style) as { minHeight?: number };
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
    }
    expect(asked.getByText("使用已配置的 Groq")).not.toHaveProp("numberOfLines", 1);
  });

  it.each<[string, MockBackendOptions]>([
    ["a service of the user's own", announced(["groq"], llm("groq"))],
    ["a sheet that was answered", announced([], { settings: { refine_reminder: "reminded" } })],
    ["a card that was closed", announced([], { settings: { refine_reminder: "dismissed" } })],
    ["a service that has stopped", { history: [entry], builtinRefine: false }],
    ["nothing announced", { history: [entry] }],
  ])("does not come with %s", async (_what, mock) => {
    await renderApp({ mock });
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
  });
});

// The phone uses the service to tidy up its takes and for nothing else: with that off, it was
// announced to somebody who does not use it.
describe("the closing with the polish off", () => {
  const off = () =>
    announced([], { settings: { engines: { ...defaultEngineSettings(), refine_enabled: false } } });

  it("regression: says nothing, on the sheet or on the card", async () => {
    const { backend } = await renderApp({ mock: off() });
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    // Switched on again, it has something to say.
    await act(async () => {
      await backend.invoke("settings_patch_engines", { patch: { refine_enabled: true } });
    });
    expect(await come()).toBeOnTheScreen();
  });

  it("says it for a scene that turns the polish on by itself", async () => {
    const { backend } = await renderApp({ mock: off() });
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await act(async () => {
      await backend.invoke("scenes_add", {
        scene: {
          name: "邮件",
          enabled: true,
          match: { apps: ["mail"], title_contains: [] },
          overrides: { refine_enabled: true },
        },
      });
    });
    expect(await come()).toBeOnTheScreen();
    expect(screen.getByTestId("refine-retired")).toBeOnTheScreen();
  });
});

describe("the sheet waits for its turn", () => {
  it("does not come over the first-run page, whatever the new user does first; the card says it", async () => {
    const { backend } = await renderApp({ mock: { refineClosing: "announced" } });
    expect(await screen.findByTestId("phone-welcome")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
    expect(screen.getByTestId("refine-retired")).toBeOnTheScreen();
    // The first take, kept in the history.
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await pass(1000);
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    await waitFor(() => {
      expect(backend.peek().history_total).toBe(1);
    });
    await pass();
    expect(sheet()).toBeNull();
    expect(settings(backend).refine_reminder).toBeUndefined();
  });

  it("does not come right after a new user paired the first computer", async () => {
    const { backend } = await renderApp({ mock: { refineClosing: "announced" } });
    await fireEvent.press(await screen.findByTestId("welcome-start"));
    expect(await screen.findByTestId("phone-device")).toBeOnTheScreen();
    await act(async () => {
      backend.publish({ type: "devices", devices: [computer] });
      await Promise.resolve();
    });
    await back();
    expect(await screen.findByTestId("phone-devices")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
  });

  it("counts what the phone recognised without a history", async () => {
    await renderApp({
      mock: {
        refineClosing: "announced",
        usage: { days: [{ day: "2026-12-20", asr_seconds: 12, refine: 1 }] },
      },
    });
    expect(await come()).toBeOnTheScreen();
  });

  it("does not come while a take runs, and leaves its result to be read first", async () => {
    const mock = announced();
    const { backend } = await renderApp({ mock });
    await screen.findByTestId("phone-mic");
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await pass();
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    expect(sheet()).toBeNull();
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    await waitFor(() => {
      expect(backend.peek().dictation.phase.phase).toBe("done");
    });
    await pass(1500);
    expect(sheet()).toBeNull();
    expect(await come()).toBeOnTheScreen();
    // One that starts meanwhile (悬浮球) leaves it.
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await pass(1000);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    expect(sheet()).toBeOnTheScreen();
  });

  it("does not come while a take is sent to a computer", async () => {
    const { backend } = await renderApp({ mock: announced([], { devices: [computer] }) });
    await screen.findByTestId("phone-mic");
    const take = (state: object) =>
      act(async () => {
        backend.publish({
          type: "phone_take",
          take: { device: "1".repeat(64), started_at: Date.now(), state },
        } as never);
        await Promise.resolve();
      });
    await take({ state: "listening" });
    await pass();
    expect(sheet()).toBeNull();
    await take({ state: "done", text: "你好。", pasted: true });
    expect(await come()).toBeOnTheScreen();
  });

  it("does not come while a finger is on the talk button, nor over Android's permission dialog", async () => {
    // Android pauses the app under its own dialog.
    let front = "active";
    const listeners = new Set<(state: string) => void>();
    const real = {
      currentState: Object.getOwnPropertyDescriptor(AppState, "currentState"),
      addEventListener: Object.getOwnPropertyDescriptor(AppState, "addEventListener"),
    };
    Object.defineProperty(AppState, "currentState", { configurable: true, get: () => front });
    Object.defineProperty(AppState, "addEventListener", {
      configurable: true,
      value: (_type: string, listener: (state: string) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    });
    const move = (state: string) =>
      act(async () => {
        front = state;
        for (const listener of listeners) listener(state);
        await Promise.resolve();
      });
    try {
      const { backend } = await renderApp({ mock: announced() });
      const button = await screen.findByTestId("phone-mic-hold");
      // The permission is asked before the core hears of the take.
      const held = hold(backend, "dictation_start", "dictation_stop");
      await fireEvent(button, "responderGrant", { nativeEvent: { locationX: 60, locationY: 60 } });
      await pass();
      expect(backend.peek().dictation.phase.phase).toBe("idle");
      expect(sheet()).toBeNull();
      await move("background");
      await fireEvent(button, "responderRelease", {
        nativeEvent: { locationX: 60, locationY: 60 },
      });
      await pass();
      expect(sheet()).toBeNull();
      await move("active");
      expect(await come()).toBeOnTheScreen();
      held.mockRestore();
    } finally {
      for (const [name, was] of Object.entries(real))
        if (was !== undefined) Object.defineProperty(AppState, name, was);
    }
  });

  it("does not come over another sheet or a confirmation", async () => {
    const scene = {
      name: "邮件",
      enabled: true,
      match: { apps: [], title_contains: [] },
      overrides: {},
    };
    const { backend } = await renderApp({ mock: announced([], { devices: [computer] }) });
    await screen.findByTestId("phone-mic");
    await act(async () => {
      await backend.invoke("scenes_add", { scene });
    });
    await fireEvent.press(screen.getByTestId("phone-route-phone"));
    await fireEvent.press(await screen.findByTestId("phone-scene"));
    expect(await screen.findByTestId("phone-scene-sheet")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
    await back();
    await fireEvent.press(screen.getByRole("button", { name: /取消配对|解除配对/ }));
    expect(await screen.findByTestId("shell-confirm-cancel")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
    await fireEvent.press(screen.getByTestId("shell-confirm-cancel"));
    expect(await come()).toBeOnTheScreen();
  });

  it("comes over 说话 alone: another page opened first keeps it waiting", async () => {
    await renderApp({ mock: announced() });
    await openTab("settings");
    await openSettingsRow("settings-ai");
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
    await pass();
    expect(sheet()).toBeNull();
    await back();
    await back();
    await openTab("talk");
    expect(await come()).toBeOnTheScreen();
  });
});

describe("the card about the closing on 说话", () => {
  const reminded = (more: MockBackendOptions = {}) =>
    announced([], { settings: { refine_reminder: "reminded" }, ...more });

  it("names the day and what to do, with the stopped card's ways on", async () => {
    const { backend } = await renderApp({ mock: reminded({ devices: [computer] }) });
    const card = within(await screen.findByTestId("refine-retired"));
    expect(card.getByText("内置 AI 润色将于 1 月 15 日关闭")).toHaveProp(
      "accessibilityRole",
      "header",
    );
    expect(card.getByText("请在此之前配置自己的 AI 服务，语音识别不受影响。")).toBeOnTheScreen();
    expect(card.getByTestId("refine-retired-computers")).toBeOnTheScreen();
    expect(card.queryByTestId("refine-retired-scenes")).toBeNull();
    await fireEvent.press(card.getByRole("button", { name: "配置 Groq 密钥" }));
    expect(await screen.findByTestId("provider-form")).toBeOnTheScreen();
    expect(settings(backend).refine_reminder).toBe("reminded");
  });

  it("closed, it stays away until the polish has stopped, which is said once more", async () => {
    const { backend } = await renderApp({ mock: reminded() });
    await fireEvent.press(await screen.findByRole("button", { name: "关闭提示" }));
    await gone("refine-retired");
    expect(settings(backend).refine_reminder).toBe("dismissed");
    await act(async () => {
      backend.setBuiltinRefine(false);
      await Promise.resolve();
    });
    expect(
      within(await screen.findByTestId("refine-retired")).getByText(
        "内置 AI 润色已停止，语音识别照常使用",
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("refine-retired-close"));
    await gone("refine-retired");
    expect(settings(backend).refine_retired_seen).toBe(true);
  });

  it("goes with 仅使用语音识别, and stays when that could not be saved", async () => {
    const { backend } = await renderApp({
      mock: reminded({ settingsFailure: MOCK_SETTINGS_FAILURE }),
    });
    await fireEvent.press(await screen.findByTestId("refine-retired-off"));
    expect(await screen.findByText(/^出错了 · /)).toBeOnTheScreen();
    expect(screen.getByTestId("refine-retired")).toBeOnTheScreen();
    await act(async () => {
      backend.simulateSettingsFailure(null);
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByTestId("refine-retired-off"));
    await gone("refine-retired");
    expect(settings(backend)).toMatchObject({
      engines: { refine_enabled: false, llm_provider: "builtin" },
      refine_reminder: "dismissed",
    });
  });

  it("changes its words as the day comes", async () => {
    const { backend } = await renderApp({ mock: reminded() });
    const card = within(await screen.findByTestId("refine-retired"));
    await act(async () => {
      backend.setRefineClosing("due");
      await Promise.resolve();
    });
    expect(card.getByText("内置 AI 润色即将停止")).toBeOnTheScreen();
    expect(card.getByText("请尽快配置自己的 AI 服务，语音识别不受影响。")).toBeOnTheScreen();
  });
});
