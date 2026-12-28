// AI 与模型 (docs/frontend.md §4): one page with two tabs, each its own address; the on-device
// library opened from a link, and grouped by what each model is to the user.
import { defaultEngineSettings, isRecognitionModel } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

const installed = (id: string) => ({
  kind: "installed" as const,
  path: `/models/${id}`,
  installed_at: 1_758_600_000,
});

/** The library as it reads: each heading with the models under it. */
function library(): [string, string[]][] {
  const blocks = screen
    .getByRole("group", { name: "本地模型库" })
    .querySelectorAll<HTMLElement>("[data-group]");
  return [...blocks].map((block) => [
    within(block).getByRole("heading", { level: 4 }).textContent ?? "",
    within(block)
      .getAllByRole("article")
      .map((card) => card.getAttribute("aria-label") ?? ""),
  ]);
}

describe("AI 与模型", () => {
  it("has 语音模型 and 润色与问答模型 as tabs of one page, moved with the arrows, each kept on the way back", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    const speech = await screen.findByRole("tab", { name: "语音模型" });
    const ai = screen.getByRole("tab", { name: "润色与问答模型" });
    expect(screen.getByRole("tablist", { name: "AI 与模型" })).toContainElement(ai);
    expect(speech).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "语音模型" })).toBe(
      screen.getByTestId("page-speech"),
    );
    act(() => {
      speech.focus();
    });
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
    expect(ai).toHaveFocus();
    expect(screen.queryByTestId("page-speech")).toBeNull();
    // The settings open over the tab in front and give way to it again.
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "设置" });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("tab", { name: "润色与问答模型", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
  });

  it("/speech/local opens the on-device drawer over 语音模型, again each time it is asked for", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    for (let i = 0; i < 2; i += 1) {
      // The settings search leads there, and so does a notice's 下载本机模型.
      await user.click(screen.getByTestId("sidebar-settings"));
      await user.type(await screen.findByRole("combobox", { name: "搜索设置" }), "运行设备");
      await user.click(await screen.findByRole("option", { name: /运行设备/ }));
      expect(await screen.findByTestId("provider-asr-local-detail")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "语音模型", selected: true })).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.queryByTestId("provider-asr-local-detail")).toBeNull();
    }
  });

  it("groups the library into 当前使用, 已下载 and 可下载 in tier order, and moves no card while it is open", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      models: {
        "sense-voice-small": installed("sense-voice-small"),
        "paraformer-zh": installed("paraformer-zh"),
      },
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "local",
          local_model: "paraformer-zh",
        },
      },
    });
    renderApp({ path: "/speech/local", backend });
    await screen.findByTestId("local-models");
    expect(library()).toEqual([
      ["当前使用", ["轻量 · 中文"]],
      ["已下载", ["轻量"]],
      ["可下载", ["均衡", "高精度", "医学口述"]],
    ]);

    // 使用此模型: the cards stay under the pointer; the first one is only a downloaded one now.
    const light = screen.getByRole("article", { name: "轻量" });
    await user.click(within(light).getByRole("button", { name: "使用此模型" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_model).toBe("sense-voice-small");
    });
    await waitFor(() => {
      expect(within(light).queryByRole("button", { name: "使用此模型" })).toBeNull();
    });
    expect(library()).toEqual([
      ["已下载", ["轻量 · 中文", "轻量"]],
      ["可下载", ["均衡", "高精度", "医学口述"]],
    ]);

    // Opened anew it is sorted again.
    await user.keyboard("{Escape}");
    const card = screen.getByTestId("provider-asr-local");
    await user.click(card.querySelector("button[aria-haspopup='dialog']") as HTMLElement);
    await screen.findByTestId("local-models");
    expect(library()).toEqual([
      ["当前使用", ["轻量"]],
      ["已下载", ["轻量 · 中文"]],
      ["可下载", ["均衡", "高精度", "医学口述"]],
    ]);
  });

  it("offers only recognition models: the preview's and the silence detector's cannot be chosen", async () => {
    const { backend } = renderApp({ path: "/speech/local" });
    await screen.findByTestId("local-models");
    const { models } = backend.peek();
    expect(models.some((m) => !isRecognitionModel(m))).toBe(true);
    expect(library().flatMap(([, names]) => names)).toHaveLength(
      models.filter(isRecognitionModel).length,
    );
  });
});
