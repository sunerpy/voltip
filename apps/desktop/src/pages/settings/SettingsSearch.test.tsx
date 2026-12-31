// The search over the settings' groups (docs/frontend.md §4): typed at once, moved with ↑/↓, opened
// with Enter, cleared with Esc before Esc closes; what it opens is in view, focused and tinted.
import { MockBackend } from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SHOWN_MS } from "../../app/setting-anchor";
import { renderApp } from "../../test/render";

const field = () => screen.getByRole("combobox", { name: "搜索设置" });
const results = () =>
  within(screen.getByRole("listbox", { name: "搜索结果" })).getAllByRole("option");
const picked = () => results().find((r) => r.getAttribute("aria-selected") === "true");
const row = (anchor: string) =>
  screen.getByTestId("settings-content").querySelector<HTMLElement>(`[data-setting="${anchor}"]`);

async function openSettings(path = "/settings/general", backend = new MockBackend()) {
  renderApp({ path, backend });
  await screen.findByRole("dialog", { name: "设置" });
  return backend;
}

describe("Settings · 搜索", () => {
  // In the settings preview a search for 翻译 returned five identical keyboard
  // icons. Use the same cue as the destination row for each kind of translation.
  it("regression: distinguishes spoken text, selected text and the target language in search", async () => {
    await openSettings("/settings/speak");
    const cases = [
      ["translate", "translate_combo", "translate_hotkey"],
      ["translate-selection", "translate_selection_combo", "translate_selection_hotkey"],
    ] as const;
    const icon = (element: Element | null) =>
      element?.querySelector("svg")?.getAttribute("data-icon");
    const destinations = cases.map(([id]) =>
      icon(screen.getByTestId("mode-" + id).querySelector("summary")),
    );
    expect(destinations).toEqual(["mic", "text"]);
    fireEvent.change(field(), { target: { value: "翻译" } });
    const hit = (id: string) =>
      document.querySelector('[role="option"][data-setting-id="' + id + '"]');
    for (const [index, [, combo, key]] of cases.entries()) {
      expect(icon(hit(combo))).toBe(destinations[index]);
      expect(icon(hit(key))).toBe(destinations[index]);
    }
    expect(icon(hit("translate_targets"))).toBe("globe");
    fireEvent.change(field(), { target: { value: "AI 助手" } });
    expect(icon(hit("ask_combo"))).toBe("ask");
    expect(icon(hit("ask_hotkey"))).toBe("ask");
    fireEvent.change(field(), { target: { value: "语音编辑" } });
    expect(icon(hit("edit_hotkey"))).toBe("edit");
  });

  it("shows each hit's name, place and value now as it is typed, and takes the group's place", async () => {
    const user = userEvent.setup();
    const backend = await openSettings();
    await user.click(field());
    expect(field()).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("写入位置");
    expect(field()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("搜索结果");
    expect(screen.queryByTestId("settings-content")).toBeNull();
    // No group is lit while the results are shown.
    expect(screen.queryByRole("tab", { selected: true })).toBeNull();
    const [first] = results();
    expect(first).toHaveTextContent("写入位置");
    expect(first).toHaveTextContent("说话 › 写入方式");
    expect(first).toHaveTextContent("粘贴到光标处");
    expect(screen.getByTestId("settings-search-count")).toHaveTextContent(`${results().length} 项`);
    // The value follows the core.
    await act(() =>
      backend.invoke("settings_patch_engines", { patch: { inject: "clipboard_only" } }),
    );
    expect(results()[0]).toHaveTextContent("仅复制到剪贴板");
    await user.clear(field());
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("通用与外观");
    expect(screen.getByTestId("settings-content")).toBeInTheDocument();
  });

  it("↑ and ↓ move through the hits and wrap; Enter opens one: its group, scrolled to, focused and tinted for a moment", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const scrolled: { row: string | null; block: unknown }[] = [];
    const scrollIntoView = vi.fn(function scroll(this: HTMLElement, options?: unknown) {
      scrolled.push({
        row: this.getAttribute("data-setting"),
        block: (options as ScrollIntoViewOptions | undefined)?.block,
      });
    });
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      value: scrollIntoView,
      configurable: true,
    });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
      await openSettings();
      await user.click(field());
      await user.keyboard("语言");
      const names = results().map((r) => r.getAttribute("data-setting-id"));
      expect(names.length).toBeGreaterThan(2);
      expect(picked()).toBe(results()[0]);
      expect(field()).toHaveAttribute("aria-activedescendant", results()[0]?.id);
      await user.keyboard("{ArrowDown}{ArrowDown}");
      expect(picked()).toBe(results()[2]);
      expect(field()).toHaveAttribute("aria-activedescendant", results()[2]?.id);
      await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
      expect(picked()).toBe(results().at(-1));
      await user.keyboard("{ArrowDown}");
      expect(picked()).toBe(results()[0]);
      // The focus never left the field.
      expect(field()).toHaveFocus();
      await user.keyboard(`{ArrowDown>${names.indexOf("output_language")}/}`);
      await user.keyboard("{Enter}");

      expect(field()).toHaveValue("");
      expect(screen.getByRole("tab", { name: "AI 与模型", selected: true })).toBeInTheDocument();
      await waitFor(() => {
        expect(row("output_language")).toHaveAttribute("data-setting-shown");
      });
      expect(within(row("output_language") as HTMLElement).getByRole("combobox")).toHaveFocus();
      expect(scrolled).toContainEqual({ row: "output_language", block: "center" });
      act(() => {
        vi.advanceTimersByTime(SHOWN_MS);
      });
      expect(row("output_language")).not.toHaveAttribute("data-setting-shown");
    } finally {
      vi.useRealTimers();
      if (original === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    }
  });

  it("a click opens a hit, too; a setting folded into 更多选项 is unfolded, one on a second-level page opens that page, one of the main window's opens it", async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.type(field(), "停止后继续录音");
    await user.click(results()[0] as HTMLElement);
    expect(screen.getByRole("tab", { name: "说话", selected: true })).toBeInTheDocument();
    await waitFor(() => {
      expect(row("extra_recording")).toHaveAttribute("data-setting-shown");
    });
    expect(screen.getByTestId("keys-advanced")).toHaveAttribute("open");
    // The same setting again, by the name it had before, shows it again.
    act(() => {
      delete (row("extra_recording") as HTMLElement).dataset.settingShown;
    });
    await user.type(field(), "松开后继续录音{Enter}");
    await waitFor(() => {
      expect(row("extra_recording")).toHaveAttribute("data-setting-shown");
    });

    await user.type(field(), "智能家居{Enter}");
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("智能家居");
    expect(await screen.findByTestId("smart-home-pane")).toBeInTheDocument();

    await user.type(field(), "静音裁剪{Enter}");
    expect(await screen.findByTestId("vad-trim")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
  });

  it("docs/dictation.md section 2: 写入后保留提示 is found by its name and by 立即关闭, says it is off, and opens its switch in 更多选项", async () => {
    const user = userEvent.setup();
    const backend = await openSettings();
    await user.type(field(), "立即关闭");
    const hit = results().find((r) => r.getAttribute("data-setting-id") === "done_dwell");
    expect(hit).toHaveTextContent("写入后保留提示");
    expect(hit).toHaveTextContent("说话 › 写入方式");
    expect(hit).toHaveTextContent("关");
    await user.clear(field());
    await user.type(field(), "写入后保留提示");
    expect(results()[0]).toHaveAttribute("data-setting-id", "done_dwell");
    // The value follows the core.
    await act(() => backend.invoke("settings_patch_engines", { patch: { done_dwell_ms: 1200 } }));
    expect(results()[0]).toHaveTextContent("1.2 秒");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(row("done_dwell")).toHaveAttribute("data-setting-shown");
    });
    expect(screen.getByTestId("insert-advanced")).toHaveAttribute("open");
    expect(within(row("done_dwell") as HTMLElement).getByRole("switch")).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("Esc clears what is typed first and closes the settings next", async () => {
    const user = userEvent.setup();
    await openSettings("/settings/ai");
    await user.type(field(), "剪贴板");
    expect(results().length).toBeGreaterThan(0);
    await user.keyboard("{Escape}");
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("AI 与模型");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });

  it("the × in the field and a click on a group clear it as well", async () => {
    const user = userEvent.setup();
    await openSettings();
    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
    await user.type(field(), "主题");
    await user.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    await user.type(field(), "主题");
    await user.click(screen.getByRole("tab", { name: "连接" }));
    expect(field()).toHaveValue("");
    expect(screen.getByTestId("part-phones")).toBeInTheDocument();
  });

  it("regression: 设置… of the tray ends a search in the dialog, on the page that is open as well", async () => {
    const user = userEvent.setup();
    let fire: (payload: unknown) => void = () => undefined;
    renderApp({
      path: "/settings/general",
      traySource: {
        available: () => true,
        listen: (handler) => {
          fire = handler;
          return Promise.resolve(() => undefined);
        },
      },
    });
    await screen.findByRole("dialog", { name: "设置" });
    // Reopening General also reads the local login item. Wait for the row so that
    // the test observes a usable page, including the reply from the host.
    const tray = async () => {
      await act(async () => {
        fire({ action: "settings" });
        await Promise.resolve();
      });
      expect(await screen.findByRole("switch", { name: "登录时启动 Voltip" })).toBeEnabled();
    };
    await user.type(field(), "主题");
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("搜索结果");
    await tray();
    expect(field()).toHaveValue("");
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("通用与外观");
    await user.click(screen.getByRole("tab", { name: "连接" }));
    await user.type(field(), "主题");
    await tray();
    expect(field()).toHaveValue("");
    expect(screen.getByTestId("settings-heading")).toHaveTextContent("通用与外观");
  });

  it("Ctrl+F and typing on a group go to the field; ↓ in an empty field goes back to the groups", async () => {
    const user = userEvent.setup();
    await openSettings();
    const tab = screen.getByRole("tab", { name: "通用与外观" });
    expect(tab).toHaveFocus();
    await user.keyboard("{Control>}f{/Control}");
    expect(field()).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(field()).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(tab).toHaveFocus();
    await user.keyboard("mcp");
    expect(field()).toHaveValue("mcp");
    expect(results()[0]).toHaveTextContent("AI 工具接入");
  });

  it("an input method that is still composing keeps its arrows, its Enter and its Esc", async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.type(field(), "语言");
    fireEvent.keyDown(field(), { key: "ArrowDown", isComposing: true });
    expect(picked()).toBe(results()[0]);
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
    expect(field()).toHaveValue("语言");
    expect(results().length).toBeGreaterThan(0);
  });

  it("says so when nothing fits, and Enter does nothing then", async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.type(field(), "不存在的设置{Enter}{ArrowDown}");
    expect(screen.getByRole("status")).toHaveTextContent("没有找到「不存在的设置」");
    expect(screen.queryByRole("listbox", { name: "搜索结果" })).toBeNull();
    expect(field()).toHaveValue("不存在的设置");
    expect(screen.getByTestId("settings-search-count")).toHaveTextContent("0 项");
  });

  it("the pointer moves the choice without taking the focus", async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.type(field(), "快捷键");
    await user.hover(results()[1] as HTMLElement);
    expect(picked()).toBe(results()[1]);
    expect(field()).toHaveFocus();
  });

  it("Ctrl K finds the settings, too, with where they are and what they are set to, and opens them", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    const palette = screen.getByRole("dialog", { name: "命令菜单" });
    // Nothing typed: the commands alone, among which the group 设置 has the themes and the guide.
    expect(within(palette).queryByRole("option", { name: /写入方式/ })).toBeNull();
    const group = within(palette).getByText("设置", { selector: ".eyebrow" }).closest("li");
    expect(within(group ?? palette).getAllByRole("option")).toHaveLength(2);
    await user.keyboard("切换窗口");
    const hit = within(palette).getByRole("option", { name: /切换/ });
    expect(hit).toHaveTextContent("说话 › 写入方式");
    expect(hit).toHaveTextContent("只复制");
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(row("switched_window")).toHaveAttribute("data-setting-shown");
    });
  });
});
