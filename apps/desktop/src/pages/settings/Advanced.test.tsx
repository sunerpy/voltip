// 更多选项 in the parts of 设置 › 说话 (docs/frontend.md §4): folded with what is set inside in one
// line, unfolded by itself while something inside is wrong.
import { defaultEngineSettings } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

describe("Settings · 更多选项", () => {
  it("is folded with its settings summed up, and the summary follows them", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/speak" });
    // Every part has its own.
    const keys = await screen.findByTestId("keys-advanced");
    expect(keys).not.toHaveAttribute("open");
    expect(keys.querySelector("summary")).toHaveTextContent(/松开后继续录音 0 毫秒/);
    const advanced = screen.getByTestId("recording-advanced");
    expect(advanced).not.toHaveAttribute("open");
    const summary = advanced.querySelector("summary") as HTMLElement;
    expect(summary).toHaveTextContent("更多选项");
    expect(summary).toHaveTextContent(/「可以说话」提示音 [开关]/);
    await user.click(summary);
    expect(advanced).toHaveAttribute("open");
    await user.click(within(advanced).getByRole("switch", { name: "「可以说话」提示音" }));
    await waitFor(() => {
      expect(summary).toHaveTextContent("「可以说话」提示音 开");
    });
    await user.click(summary);
    expect(advanced).not.toHaveAttribute("open");
  });

  it("regression: unfolds by itself when the shell cannot listen for the shortcut", async () => {
    const { backend } = renderApp({ path: "/settings/speak" });
    const advanced = await screen.findByTestId("keys-advanced");
    expect(advanced).not.toHaveAttribute("open");
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        error: "快捷键已被占用",
      });
    });
    await waitFor(() => {
      expect(advanced).toHaveAttribute("open");
    });
  });

  it("unfolds in 写入方式 while 跟随之后的修改 is on without what it needs", async () => {
    const quiet = renderApp({ path: "/settings/speak" });
    expect(await screen.findByTestId("insert-advanced")).not.toHaveAttribute("open");
    quiet.unmount();
    renderApp({
      path: "/settings/speak",
      backend: new MockBackend({
        settings: {
          engines: { ...defaultEngineSettings(), follow_edits: true, insert_check: false },
        },
      }),
    });
    await waitFor(() => {
      expect(screen.getByTestId("insert-advanced")).toHaveAttribute("open");
    });
    expect(screen.getByTestId("follow-edits-needs")).toBeVisible();
  });
});
