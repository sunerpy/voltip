// 服务商与模型 in 设置 › AI 与模型 and 服务与集成 in 设置 › 连接 (docs/frontend.md §4): the ways to pages with
// a full form, each with its state now; nothing is edited in either.
import { defaultEngineSettings, defaultMcpSettings, defaultServeSettings } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const NOW = 1_758_700_000_000;

describe("Settings · 服务商与模型", () => {
  it("names the recognition and the AI service in one row at the top, edits neither, and opens AI 与模型", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/ai" });
    const part = await screen.findByTestId("part-services");
    expect(screen.getByTestId("ai-models-pane").firstElementChild).toBe(part);
    expect(within(part).getAllByRole("button")).toHaveLength(1);
    expect(part).toHaveTextContent("服务商与模型");
    expect(within(part).getByTestId("services-asr")).toHaveTextContent(
      "识别内置服务 · Qwen3-ASR-1.7B",
    );
    expect(within(part).getByTestId("services-llm")).toHaveTextContent(
      "润色内置服务 · qwen3.8-27b",
    );
    // A way to the page, no second form.
    for (const role of ["switch", "combobox", "radiogroup", "textbox"])
      expect(within(part).queryAllByRole(role)).toEqual([]);

    await user.click(screen.getByTestId("services-link"));
    expect(await screen.findByTestId("page-speech")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
    // And from there back to what is set here.
    await user.click(screen.getByRole("tab", { name: "润色与问答模型" }));
    const back = await screen.findByTestId("ai-polish-link");
    expect(back).toHaveTextContent("润色与场景");
    await user.click(back);
    expect(await screen.findByTestId("ai-models-pane")).toBeInTheDocument();
  });

  it("says why a service cannot run and opens its tab, and which fallback model stands in for the preferred one", async () => {
    const user = userEvent.setup();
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
    // The AI service's line says it in the words every other page uses (docs/dictation.md §3.19).
    const ai = await screen.findByTestId("services-llm");
    expect(ai).toHaveTextContent("DeepSeek · 待配置");
    expect(ai).toHaveTextContent("DeepSeek：缺少密钥");
    const speech = screen.getByTestId("services-asr");
    expect(speech).toHaveTextContent("Groq · whisper-large-v3-turbo");
    expect(speech).not.toHaveTextContent("首选模型");
    act(() => {
      backend.simulateQuotaExhausted("asr", NOW + 3_600_000);
    });
    expect(speech).toHaveTextContent(
      "首选模型 whisper-large-v3-turbo 额度已用完，正在使用备用模型 whisper-large-v3",
    );
    await act(() => backend.invoke("engines_quota_reset", { kind: "asr" }));
    await user.click(screen.getByTestId("services-link"));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
  });
});

describe("Settings · the built-in AI polish before it closes (docs/dictation.md §3.19)", () => {
  it("has the day beside the service and under the switch of the polish, naming the built-in one", async () => {
    const { backend } = renderApp({
      path: "/settings/ai",
      backend: new MockBackend({ refineClosing: "announced" }),
    });
    const service = await screen.findByTestId("services-llm");
    expect(within(service).getByTestId("closing-tag")).toHaveTextContent("1 月 15 日关闭");
    expect(within(screen.getByTestId("services-asr")).queryByTestId("closing-tag")).toBeNull();
    // It is the built-in service that closes, not the polish.
    expect(screen.getByTestId("polish-closing-note")).toHaveTextContent(
      "内置 AI 润色1 月 15 日关闭",
    );
    await act(() => backend.invoke("settings_patch_engines", { patch: { llm_provider: "groq" } }));
    expect(within(service).queryByTestId("closing-tag")).toBeNull();
    expect(screen.queryByTestId("polish-closing-note")).toBeNull();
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
