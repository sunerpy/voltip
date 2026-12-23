// When the built-in AI polish closes, beside its name on every page that shows it
// (docs/dictation.md §3.19): 「1 月 15 日关闭」, 「即将停止」 once the day has come.
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { defaultEngineSettings } from "@voltip/shared";
import { type MockBackendOptions, sampleUsage } from "@voltip/shared/mock";

import { openSettingsGroup, openSettingsRow, openTab, renderApp } from "../test/render";

const TAG = "1 月 15 日关闭";

/** The closing announced, and the reminder about it over: the pages alone. */
const quiet = (more: MockBackendOptions = {}): MockBackendOptions => ({
  refineClosing: "announced",
  settings: { refine_reminder: "dismissed" },
  ...more,
});

describe("the closing day beside the built-in polish", () => {
  const tagIn = (testID: string) => within(screen.getByTestId(testID)).queryByTestId("closing-tag");

  it("stands in 设置 › AI 与模型 under the switch and in the service's row", async () => {
    const { backend } = await renderApp({ mock: quiet() });
    await openTab("settings");
    await openSettingsGroup("ai");
    // It is the built-in service that closes, not the polish: it is named.
    expect(screen.getByTestId("refine-closing")).toHaveTextContent(`内置 AI 润色${TAG}`);
    expect(tagIn("settings-ai")).toHaveTextContent(TAG);
    expect(tagIn("settings-speech")).toBeNull();
    await act(async () => {
      backend.setRefineClosing("due");
      await Promise.resolve();
    });
    expect(tagIn("settings-ai")).toHaveTextContent("即将停止");
    await act(async () => {
      await backend.invoke("settings_patch_engines", { patch: { llm_provider: "groq" } });
    });
    expect(screen.queryByTestId("refine-closing")).toBeNull();
    expect(tagIn("settings-ai")).toBeNull();
  });

  it("stands on 润色与问答模型 beside the service in use, on its card and in its settings, and is read aloud", async () => {
    await renderApp({ mock: quiet() });
    await openTab("settings");
    await openSettingsRow("settings-ai");
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
    expect(tagIn("current-llm")).toHaveTextContent(TAG);
    expect(tagIn("provider-llm-builtin")).toHaveTextContent(TAG);
    expect(tagIn("provider-llm-groq")).toBeNull();
    const card = within(screen.getByTestId("provider-llm-builtin")).getByRole("button", {
      name: "内置服务",
    });
    expect(card).toHaveProp("accessibilityHint", expect.stringContaining(TAG));
    await fireEvent.press(card);
    expect(
      within(await screen.findByTestId("provider-sheet-sheet")).getByTestId("closing-tag"),
    ).toHaveTextContent(TAG);
  });

  it("is not about the built-in recognition", async () => {
    await renderApp({ mock: quiet() });
    await openTab("settings");
    await openSettingsRow("settings-speech");
    expect(await screen.findByTestId("provider-asr-builtin")).toBeOnTheScreen();
    expect(screen.queryByTestId("closing-tag")).toBeNull();
  });

  it("stands in the list of the fallback models, first or later in it", async () => {
    await renderApp({
      mock: quiet({
        providerKeys: [{ provider: "groq", kind: "llm" }],
        settings: {
          engines: {
            ...defaultEngineSettings(),
            llm_provider: "groq",
            llm_fallback: { enabled: true, models: [{ provider: "builtin", model: "" }] },
          },
        },
      }),
    });
    await openTab("settings");
    await openSettingsRow("settings-ai");
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
    // The one in use is the user's own.
    expect(tagIn("current-llm")).toBeNull();
    const tags = within(screen.getByTestId("fallback-llm-list")).getAllByTestId("closing-tag");
    expect(tags).toHaveLength(1);
    expect(tags[0]).toHaveTextContent(TAG);
  });

  it("stands on 用量 beside the built-in polish, in the language of the interface", async () => {
    await renderApp({ mock: quiet({ usage: sampleUsage("ok") }), language: "en-US" });
    await openTab("settings");
    await openSettingsRow("settings-usage");
    expect(await screen.findByTestId("usage-card-llm")).toBeOnTheScreen();
    expect(tagIn("usage-card-llm")).toHaveTextContent("Closes Jan 15");
    expect(tagIn("usage-card-asr")).toBeNull();
  });
});
