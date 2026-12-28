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
    // Off here, where a new install records a moment longer.
    expect(keys.querySelector("summary")).toHaveTextContent(
      /^其他快捷键与录音时间停止后继续录音：0 毫秒$/,
    );
    const advanced = screen.getByTestId("recording-advanced");
    expect(advanced).not.toHaveAttribute("open");
    const summary = advanced.querySelector("summary") as HTMLElement;
    expect(summary).toHaveTextContent(/^「可以说话」提示音关闭$/);
    await user.click(summary);
    expect(advanced).toHaveAttribute("open");
    await user.click(within(advanced).getByRole("radio", { name: "开启" }));
    await waitFor(() => {
      expect(summary).toHaveTextContent(/^「可以说话」提示音开启$/);
    });
    await user.click(within(advanced).getByRole("radio", { name: "开且静音" }));
    await waitFor(() => {
      expect(summary).toHaveTextContent(/^「可以说话」提示音开且静音$/);
    });
    await user.click(summary);
    expect(advanced).not.toHaveAttribute("open");
  });

  it("regression: names only what differs from the defaults, the name muted and its value plain", async () => {
    renderApp({
      path: "/settings/speak",
      backend: new MockBackend({
        settings: {
          extra_recording_ms: 200,
          engines: { ...defaultEngineSettings(), insert_check: false },
        },
      }),
    });
    const keys = (await screen.findByTestId("keys-advanced")).querySelector("summary");
    expect(keys).toHaveTextContent(/^其他快捷键与录音时间停止后继续录音：200 毫秒$/);
    const insert = screen.getByTestId("insert-advanced").querySelector("summary") as HTMLElement;
    expect(insert).toHaveTextContent(/^剪贴板、写入检查与提示检查文字是否写入：关$/);
    expect(within(insert).getByText("检查文字是否写入：")).toHaveClass("text-fg-muted");
    expect(within(insert).getByText("关")).toHaveClass("text-fg");
  });

  it("regression: single controls show their current value, a group names its non-default recording limit", async () => {
    const user = userEvent.setup();
    const general = renderApp({ path: "/settings/general" });
    const looks = await screen.findByTestId("interface-advanced");
    const colours = looks.querySelector("summary");
    const display = screen.getByTestId("display-advanced").querySelector("summary") as HTMLElement;
    expect(colours).toHaveTextContent(/^强调色跟随主题$/);
    expect(display).toHaveTextContent(/^减少动效关$/);
    await user.click(within(looks).getByRole("radio", { name: "绿色" }));
    await user.click(screen.getByRole("switch", { name: "减少动效" }));
    expect(colours).toHaveTextContent(/^强调色绿色$/);
    expect(display).toHaveTextContent(/^减少动效开$/);
    general.unmount();
    renderApp({
      path: "/settings/data",
      backend: new MockBackend({
        settings: { audio_cache: { enabled: true, keep: 20, max_mb: 500 } },
      }),
    });
    const recordings = (await screen.findByTestId("recordings-advanced")).querySelector("summary");
    expect(recordings).toHaveTextContent(/^存储空间与清理[^：]+：500 MB$/);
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

  // The shell reports each shortcut on its own (`hotkey.rs`: taken by another program, or the same
  // as the dictation's); why, and the button that changes it, are in the row that is folded away.
  it.each([
    ["复制上一条结果", { copy_last_error: "快捷键已被占用" }],
    ["从选中文字学习", { learn_error: "快捷键已被占用" }],
    ["家居", { home_error: "快捷键已被占用" }],
  ])("regression: unfolds when the shortcut of %s does not work", async (_, failed) => {
    const { backend } = renderApp({ path: "/settings/speak" });
    const advanced = await screen.findByTestId("keys-advanced");
    expect(advanced).not.toHaveAttribute("open");
    act(() => {
      backend.publish({ type: "hotkey", ...backend.peek().hotkey, ...failed });
    });
    await waitFor(() => {
      expect(advanced).toHaveAttribute("open");
    });
    expect(within(advanced).getByText("快捷键已被占用")).toBeVisible();
  });

  it("stays folded when the shortcut of a voice edit does not work: its row, outside, says so", async () => {
    const { backend } = renderApp({ path: "/settings/speak" });
    const advanced = await screen.findByTestId("keys-advanced");
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        edit_error: "快捷键已被占用",
      });
    });
    expect(await within(screen.getByTestId("modes")).findByText("快捷键已被占用")).toBeVisible();
    expect(advanced).not.toHaveAttribute("open");
  });

  it("sums up what is set inside, which the shortcut of a voice edit is not", async () => {
    renderApp({
      path: "/settings/speak",
      backend: new MockBackend({ settings: { edit_hotkey: null, extra_recording_ms: 200 } }),
    });
    const keys = (await screen.findByTestId("keys-advanced")).querySelector("summary");
    expect(keys).toHaveTextContent(/^其他快捷键与录音时间停止后继续录音：200 毫秒$/);
    expect(screen.getByTestId("edit-hotkey-status")).toHaveTextContent("已关闭");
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
