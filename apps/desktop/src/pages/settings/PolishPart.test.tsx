// 设置 › AI 与模型 › AI 润色 (docs/frontend.md §4): the switch, the language, the presets and a trial, and what
// really happens to a take when that is not what the switch says.
import { type Scene, defaultEngineSettings, polishStatus, polishStatusText } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const NOW = 1_758_700_000_000;

const CODE: Scene = {
  id: "00000000-0000-4000-a000-000000000021",
  name: "代码",
  enabled: true,
  match: { apps: ["code"], title_contains: [] },
  overrides: { refine_enabled: false },
  created_at_ms: NOW,
  updated_at_ms: NOW,
};

async function openPolish(backend = new MockBackend({ now: () => NOW })) {
  renderApp({ path: "/settings/ai", backend });
  const pane = await screen.findByTestId("part-polish");
  // The service that polishes is in the row over it, with the one that recognises.
  return { backend, pane, service: screen.getByTestId("services-link") };
}

/** The newest take ran in VS Code, with `scene` if one matched. */
function takeIn(backend: MockBackend, scene?: Scene) {
  act(() => {
    backend.publish({
      type: "dictation",
      ...backend.peek().dictation,
      context: {
        app: { id: "code", name: "Code" },
        ...(scene === undefined ? {} : { scene: { id: scene.id, name: scene.name } }),
      },
    });
  });
}

describe("Settings · AI 润色", () => {
  it("while 边说边输入 is in effect says nothing is polished or translated, and switches to a whole take", async () => {
    const user = userEvent.setup();
    const { backend, pane } = await openPolish(
      new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
        engines: { effective_output_mode: "live_inject" },
      }),
    );
    const notice = await within(pane).findByTestId("polish-live-inject");
    expect(notice).toHaveTextContent("边说边输入时不润色，也不翻译。");
    await user.click(within(notice).getByRole("button", { name: "改用整段输出" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_mode).toBe("whole_take");
    });
    // One field, the rest as it was.
    expect(backend.peek().settings.engines).toEqual({
      ...defaultEngineSettings(),
      output_mode: "whole_take",
    });
  });

  it("names the scene that decides otherwise once a take ran with it, leads to it, and guesses nothing before", async () => {
    const user = userEvent.setup();
    const { backend, pane } = await openPolish(new MockBackend({ now: () => NOW, scenes: [CODE] }));
    // A scene that would switch the polish off exists, but nothing says the next take gets it.
    expect(within(pane).queryByTestId("polish-scene")).toBeNull();
    takeIn(backend);
    expect(within(pane).queryByTestId("polish-scene")).toBeNull();
    takeIn(backend, CODE);
    const notice = within(pane).getByTestId("polish-scene");
    expect(notice).toHaveTextContent("当前由场景「代码」关闭");
    expect(notice).toHaveTextContent("最近一次听写匹配了这个场景");
    // The switch still shows what is set here.
    expect(within(pane).getByRole("switch", { name: /已开启/ })).toBeChecked();
    // Switched off as well, the scene decides nothing more.
    await user.click(within(pane).getByRole("switch", { name: /已开启/ }));
    await waitFor(() => {
      expect(within(pane).queryByTestId("polish-scene")).toBeNull();
    });
    await user.click(within(pane).getByRole("switch", { name: /已关闭/ }));
    await user.click(
      within(await within(pane).findByTestId("polish-scene")).getByRole("button", {
        name: "查看场景",
      }),
    );
    expect(await screen.findByTestId("scene-list")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "AI 与模型", selected: true })).toBeInTheDocument();
  });

  it("calls a built-in scene by its name in the interface, not by the stored one", async () => {
    const backend = new MockBackend({ now: () => NOW });
    const builtin = backend.peek().scenes.find((s) => s.builtin === "coding");
    if (builtin === undefined) throw new Error("no built-in coding scene");
    const { pane } = await openPolish(backend);
    await act(() =>
      backend.invoke("scenes_update", {
        id: builtin.id,
        scene: { ...builtin, enabled: true, overrides: { refine_enabled: false } },
      }),
    );
    takeIn(backend, builtin);
    expect(within(pane).getByTestId("polish-scene")).toHaveTextContent(
      "当前由场景「编程开发」关闭",
    );
  });

  it("says when a scene switches it on", async () => {
    const on = { ...CODE, overrides: { refine_enabled: true } };
    const backend = new MockBackend({
      now: () => NOW,
      scenes: [on],
      settings: { engines: { ...defaultEngineSettings(), refine_enabled: false } },
    });
    const { pane } = await openPolish(backend);
    takeIn(backend, on);
    expect(within(pane).getByTestId("polish-scene")).toHaveTextContent("当前由场景「代码」开启");
  });

  it("shows the service with its state, the fallback model standing in with the reason, and leads to its page", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      now: () => NOW,
      providerKeys: [
        { provider: "groq", kind: "llm" },
        { provider: "deepseek", kind: "llm" },
      ],
      settings: {
        engines: {
          ...defaultEngineSettings(),
          llm_provider: "groq",
          providers: { groq: { llm_model: "openai/gpt-oss-120b" } },
          llm_fallback: {
            enabled: true,
            models: [{ provider: "deepseek", model: "deepseek-chat" }],
          },
        },
      },
    });
    const { service } = await openPolish(backend);
    expect(service).toHaveTextContent("Groq · gpt-oss-120b");
    expect(service).not.toHaveTextContent("首选模型");
    act(() => {
      backend.simulateQuotaExhausted("llm", NOW + 3_600_000);
    });
    expect(service).toHaveTextContent(
      /首选模型 gpt-oss-120b 额度已用完，正在使用备用模型 deepseek-chat · .+ 起重新尝试首选模型/,
    );
    act(() => {
      backend.simulateServiceFailed("llm", NOW + 60_000);
    });
    expect(service).toHaveTextContent(
      "首选模型 gpt-oss-120b 服务出错，正在使用备用模型 deepseek-chat",
    );
    await user.click(service);
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    // The page says it over the cards in the same words.
    expect(screen.getByTestId("stand-in-llm")).toHaveTextContent(
      "首选模型 gpt-oss-120b 服务出错，正在使用备用模型 deepseek-chat",
    );
  });

  // 「已开启 · 按所选预设处理」 beside the switch repeated the presets under it, on two lines in English.
  it("regression: the switch says on or off and nothing else", async () => {
    const user = userEvent.setup();
    const { pane } = await openPolish(new MockBackend());
    await user.click(within(pane).getByRole("switch", { name: "已开启" }));
    expect(await within(pane).findByRole("switch", { name: "已关闭" })).not.toBeChecked();
  });

  it("without a service the switch stays and says 待配置, not 已开启; the notice says why and leads to the form", async () => {
    const user = userEvent.setup();
    const { backend, pane, service } = await openPolish(
      new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), llm_provider: "groq" } },
      }),
    );
    const { detail, label } = polishStatusText(polishStatus(backend.peek()));
    expect(label).toBe("待配置 · 仅识别");
    expect(within(pane).getByRole("switch", { name: label })).toBeEnabled();
    expect(within(pane).queryByRole("switch", { name: /已开启/ })).toBeNull();
    const notice = within(pane).getByTestId("polish-needs-setup");
    expect(notice).toHaveTextContent(label);
    expect(notice).toHaveTextContent(detail);
    expect(service).toHaveAttribute("data-setting", "refine_service");
    expect(service).toHaveTextContent(`Groq · 待配置`);
    expect(service).toHaveTextContent(detail);
    await user.click(within(notice).getByRole("button", { name: "配置 AI 服务" }));
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
  });

  it("the built-in polish that stopped reads the same here, on 润色与问答模型 and in the title bar", async () => {
    const user = userEvent.setup();
    const { backend, pane, service } = await openPolish(new MockBackend({ builtinRefine: false }));
    const { detail, label } = polishStatusText(polishStatus(backend.peek()));
    expect(detail).toContain("内置 AI 润色已停止提供");
    expect(within(pane).getByTestId("polish-needs-setup")).toHaveTextContent(detail);
    expect(service).toHaveTextContent(detail);
    // The home page under the settings says it in the polish's own row, shorter.
    expect(screen.getByTestId("home-polish-state")).toHaveTextContent(/^未配置$/);
    await user.click(
      within(within(pane).getByTestId("polish-needs-setup")).getByRole("button", {
        name: "配置 AI 服务",
      }),
    );
    expect(await screen.findByTestId("polish-service")).toHaveTextContent(detail);
    expect(screen.getByTestId("polish-toggle").title).toContain(label);
    expect(screen.getByTestId("ai-polish-link")).toHaveTextContent(`AI 润色：${label}`);
    // Off is the user's choice: nothing is asked for.
    await act(() => backend.invoke("settings_patch_engines", { patch: { refine_enabled: false } }));
    await waitFor(() => {
      expect(screen.getByTestId("ai-polish-link")).toHaveTextContent("AI 润色：关");
    });
  });

  it("a scene that switches it on without a service says both", async () => {
    const on = { ...CODE, overrides: { refine_enabled: true } };
    const backend = new MockBackend({
      now: () => NOW,
      scenes: [on],
      builtinRefine: false,
      settings: { engines: { ...defaultEngineSettings(), refine_enabled: false } },
    });
    const { pane } = await openPolish(backend);
    expect(within(pane).queryByTestId("polish-needs-setup")).toBeNull();
    takeIn(backend, on);
    expect(within(pane).getByTestId("polish-scene")).toHaveTextContent("当前由场景「代码」开启");
    expect(within(pane).getByTestId("polish-needs-setup")).toHaveTextContent("待配置");
  });

  it("试运行 runs the preset in use on the sample, and choosing another preset drops the answer", async () => {
    const user = userEvent.setup();
    const { backend, pane } = await openPolish();
    const trial = within(pane).getByTestId("polish-trial");
    await user.click(within(trial).getByRole("button", { name: "运行" }));
    expect(
      await within(trial).findByTestId("preset-trial-result", {}, { timeout: 5_000 }),
    ).toHaveTextContent(/\S/);
    // Nothing of it is kept.
    const before = backend.peek().history_total;
    await user.click(within(pane).getByRole("option", { name: "提示词优化" }));
    await waitFor(() => {
      expect(within(trial).queryByTestId("preset-trial-result")).toBeNull();
    });
    expect(backend.peek().history_total).toBe(before);
  });
});
