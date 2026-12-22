// 所用服务 in 设置 › AI 与模型 and 服务与集成 in 设置 › 连接 (docs/frontend.md §4): the ways to pages with
// a full form, each with its state now; nothing is edited in either.
import { defaultEngineSettings, defaultMcpSettings, defaultServeSettings } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const NOW = 1_758_700_000_000;

describe("Settings · 所用服务", () => {
  it("sums up the speech model, the local library, the AI model and the usage, and opens each page", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/ai" });
    const pane = await screen.findByTestId("part-services");
    expect(within(pane).getByTestId("models-speech")).toHaveTextContent(
      "内置服务 · Qwen3-ASR-1.7B",
    );
    expect(within(pane).getByTestId("models-ai")).toHaveTextContent("内置服务 · qwen3.8-27b");
    expect(within(pane).getByTestId("models-local")).toHaveTextContent("静音裁剪 关");
    expect(within(pane).getByTestId("models-usage")).toHaveTextContent(/识别 .+ · 润色 .+/);
    // Ways to pages, no second form.
    for (const role of ["switch", "combobox", "radiogroup", "textbox"])
      expect(within(pane).queryAllByRole(role)).toEqual([]);

    for (const [row, page, tabs] of [
      ["models-speech", "page-speech", ["语音模型"]],
      ["models-ai", "page-ai", ["AI 模型"]],
      ["models-usage", "page-usage", []],
    ] as const) {
      await user.click(screen.getByTestId(row));
      expect(await screen.findByTestId(page)).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
      expect(
        screen.queryAllByRole("tab", { selected: true }).map((tab) => tab.textContent),
      ).toEqual(tabs);
      await user.click(screen.getByTestId("sidebar-settings"));
      await user.click(screen.getByRole("tab", { name: "AI 与模型" }));
    }
    await user.click(screen.getByTestId("models-local"));
    expect(await screen.findByTestId("local-models")).toBeInTheDocument();
  });

  it("says why a service cannot run, and which fallback model stands in for the preferred one", async () => {
    const backend = new MockBackend({
      now: () => NOW,
      providerKeys: [{ provider: "groq", kind: "asr" }],
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "groq",
          llm_provider: "deepseek",
          asr_fallback: {
            enabled: true,
            models: [{ provider: "groq", model: "whisper-large-v3" }],
          },
        },
      },
    });
    renderApp({ path: "/settings/ai", backend });
    const pane = await screen.findByTestId("part-services");
    // The AI service's row says it in the words every other page uses (docs/dictation.md §3.19).
    const ai = within(pane).getByTestId("models-ai");
    expect(ai).toHaveTextContent("DeepSeek · 待配置");
    expect(ai).toHaveTextContent("DeepSeek：缺少密钥");
    const speech = within(pane).getByTestId("models-speech");
    expect(speech).toHaveTextContent("Groq · whisper-large-v3-turbo");
    expect(speech).not.toHaveTextContent("首选模型");
    act(() => {
      backend.simulateQuotaExhausted("asr", NOW + 3_600_000);
    });
    expect(speech).toHaveTextContent(
      "首选模型 whisper-large-v3-turbo 额度已用完，正在使用候补模型 whisper-large-v3",
    );
  });
});

describe("Settings · 服务与集成", () => {
  it("shows what is on, where it listens and that only this computer reaches it, and opens each page with a way back", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      settings: {
        serve: { ...defaultServeSettings(), enabled: true },
        mcp: { ...defaultMcpSettings(), enabled: true, read: "full" },
        proxy: {
          mode: "manual",
          server: "http://127.0.0.1:7890",
          username: null,
          no_proxy: "",
        },
      },
    });
    renderApp({ path: "/settings/connect", backend });
    const pane = await screen.findByTestId("part-integrations");
    // The proxy is on the page itself, in the part above.
    expect(screen.getByTestId("network-server")).toHaveValue("http://127.0.0.1:7890");
    expect(within(pane).getByTestId("integrations-service")).toHaveTextContent(
      /运行中 · 127\.0\.0\.1:\d+（仅限本机访问）/,
    );
    const mcp = within(pane).getByTestId("integrations-mcp");
    expect(mcp).toHaveTextContent(/运行中 · 127\.0\.0\.1:47841（仅限本机访问）/);
    expect(mcp).toHaveTextContent("可读取完整历史");
    expect(within(pane).getByTestId("integrations-home")).toHaveTextContent("未设置");

    for (const [row, page, title] of [
      ["integrations-service", "service-pane", "本机服务"],
      ["integrations-mcp", "mcp-pane", "AI 工具接入"],
      ["integrations-home", "smart-home-pane", "智能家居"],
    ] as const) {
      await user.click(screen.getByTestId(row));
      expect(await screen.findByTestId(page)).toBeInTheDocument();
      expect(screen.getByTestId("settings-heading")).toHaveTextContent(title);
      expect(screen.getByRole("tab", { name: "连接", selected: true })).toBeInTheDocument();
      const back = screen.getByRole("button", { name: "返回「连接」" });
      expect(back).toHaveFocus();
      await user.click(back);
      expect(screen.getByTestId("settings-heading")).toHaveTextContent("连接");
    }
  });

  it("leaves out the services a build does not have", async () => {
    const { serve, mcp } = new MockBackend().peek();
    const backend = new MockBackend({
      serve: { ...serve, available: false },
      mcp: { ...mcp, available: false },
    });
    renderApp({ path: "/settings/connect", backend });
    const pane = await screen.findByTestId("part-integrations");
    expect(await within(pane).findByTestId("integrations-home")).toHaveTextContent("未设置");
    expect(within(pane).queryByTestId("integrations-service")).toBeNull();
    expect(within(pane).queryByTestId("integrations-mcp")).toBeNull();
  });
});
