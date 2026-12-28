import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type CommandItem, CommandPalette, filterCommands } from "./CommandPalette";

function items(run = vi.fn()): CommandItem[] {
  return [
    { id: "theme-light", group: "主题", label: "主题 › 明亮", hint: "当前", run },
    { id: "theme-dark", group: "主题", label: "主题 › 暗黑", run, icon: "settings" },
    { id: "dictate", group: "动作", label: "开始听写", keys: "Ctrl Alt Space", run },
    {
      id: "clear",
      group: "动作",
      label: "删除全部历史…",
      disabled: true,
      disabledHint: "历史记录已关闭",
      run,
    },
    { id: "settings", group: "导航", label: "打开设置 › 外观", keys: "Ctrl ,", run },
  ];
}

describe("CommandPalette", () => {
  it("filters by query and groups", () => {
    expect(filterCommands(items(), "暗").map((i) => i.id)).toEqual(["theme-dark"]);
    expect(filterCommands(items(), "  ")).toHaveLength(5);
    expect(filterCommands(items(), "当前").map((i) => i.id)).toEqual(["theme-light"]);
  });

  it("sets what it says in the interface's font: the right of a row, the foot and the hint", async () => {
    const user = userEvent.setup();
    const { container } = render(<CommandPalette open items={items()} onClose={vi.fn()} />);
    expect(screen.getByText("当前")).toBeInTheDocument();
    expect(screen.getByText("历史记录已关闭")).toBeInTheDocument();
    expect(container.querySelector(".mono")).toBeNull();
    // The options stand in groups a screen reader names, too.
    expect(
      within(screen.getByRole("group", { name: "动作" }))
        .getAllByRole("option")
        .map((option) => option.id),
    ).toEqual(["vt-cmd-dictate", "vt-cmd-clear"]);
    await user.keyboard("zzz");
    expect(screen.getByText("没有匹配的命令")).toBeInTheDocument();
    expect(container.querySelector(".mono")).toBeNull();
  });

  it("shows a key by its whole name and the other way to press it after it, without caps", () => {
    const talk: CommandItem = {
      id: "dictate",
      group: "动作",
      label: "开始听写",
      keys: ["右 Alt"],
      otherKeys: ["Ctrl", "Alt", "Space"],
      run: vi.fn(),
    };
    render(<CommandPalette open items={[talk]} onClose={vi.fn()} />);
    const row = screen.getByRole("option", { name: /开始听写/ });
    expect([...row.querySelectorAll("kbd")].map((cap) => cap.textContent)).toEqual(["右 Alt"]);
    expect(within(row).getByTestId("palette-other-keys")).toHaveTextContent("或 Ctrl Alt Space");
    // One order for the eye and the ear.
    expect(row).toHaveTextContent(/右 Alt或 Ctrl Alt Space$/);
  });

  it("navigates with arrows, tab, enter; runs and closes; previews highlight", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const onClose = vi.fn();
    const onHighlight = vi.fn();
    render(<CommandPalette open items={items(run)} onClose={onClose} onHighlight={onHighlight} />);
    const input = screen.getByRole("combobox");
    expect(input).toHaveFocus();
    expect(onHighlight).toHaveBeenLastCalledWith(expect.objectContaining({ id: "theme-light" }));
    expect(screen.getByText("5 条结果")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /暗黑/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: /暗黑/ })).toHaveClass("row-selected");
    expect(screen.getByRole("option", { name: /明亮/ })).not.toHaveClass("row-selected");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(screen.getByRole("option", { name: /打开设置/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Tab}");
    expect(screen.getByRole("option", { name: /明亮/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Tab}");
    expect(screen.getByRole("option", { name: /开始听写/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("highlights matches, refuses disabled items, closes on Esc and scrim", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open items={items(run)} onClose={onClose} />);
    await user.type(screen.getByRole("combobox"), "历史");
    expect(screen.getByText("1 条结果")).toBeInTheDocument();
    expect(screen.getByText("历史记录已关闭")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(run).not.toHaveBeenCalled();
    await user.click(screen.getByRole("option", { name: /删除全部历史/ }));
    expect(run).not.toHaveBeenCalled();
    await user.clear(screen.getByRole("combobox"));
    await user.type(screen.getByRole("combobox"), "zzz");
    expect(screen.getByText("没有匹配的命令")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}{Tab}");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("palette-scrim"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("mouse hover moves the cursor and click runs", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(<CommandPalette open items={items(run)} onClose={vi.fn()} />);
    await user.hover(screen.getByRole("option", { name: /开始听写/ }));
    expect(screen.getByRole("option", { name: /开始听写/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(screen.getByRole("option", { name: /开始听写/ }));
    expect(run).toHaveBeenCalled();
    const { container } = render(<CommandPalette open={false} items={[]} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("adds what a search finds after the commands, with where it is, and asks for nothing while the field is blank", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const search = vi.fn((query: string): CommandItem[] => [
      {
        id: "setting-theme",
        group: "设置",
        label: "主题",
        detail: "通用与外观",
        hint: `找到 ${query}`,
        run: open,
      },
    ]);
    render(<CommandPalette open items={items()} search={search} onClose={vi.fn()} />);
    expect(search).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option")).toHaveLength(5);
    await user.type(screen.getByRole("combobox"), "  ");
    expect(search).not.toHaveBeenCalled();
    await user.type(screen.getByRole("combobox"), "主题");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.id)).toEqual([
      "vt-cmd-theme-light",
      "vt-cmd-theme-dark",
      "vt-cmd-setting-theme",
    ]);
    expect(options[2]).toHaveTextContent("主题通用与外观找到");
    expect(screen.getByText("3 条结果")).toBeInTheDocument();
    await user.keyboard("{ArrowUp}{Enter}");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("an item with a list of its own opens it in place, and Esc or an empty Backspace leads back", async () => {
    const user = userEvent.setup();
    const pick = vi.fn();
    const onClose = vi.fn();
    const onHighlight = vi.fn();
    const themes: CommandItem = {
      id: "themes",
      group: "设置",
      label: "更换主题…",
      hint: "明亮",
      run: vi.fn(),
      children: [
        {
          id: "theme-light",
          group: "主题",
          label: "明亮",
          swatch: "light",
          hint: "当前",
          run: vi.fn(),
        },
        { id: "theme-dark", group: "主题", label: "暗黑", swatch: "dark", run: pick },
      ],
    };
    render(
      <CommandPalette
        open
        items={[...items(), themes].slice(2)}
        onClose={onClose}
        onHighlight={onHighlight}
      />,
    );
    const options = () => screen.getAllByRole("option").map((o) => o.id.slice("vt-cmd-".length));
    // Folded, it takes one row, and names the choice made.
    expect(options()).toEqual(["dictate", "clear", "settings", "themes"]);
    expect(screen.getByRole("option", { name: /更换主题/ })).toHaveTextContent("明亮");
    await user.click(screen.getByRole("option", { name: /更换主题/ }));
    expect(onClose).not.toHaveBeenCalled();
    expect(options()).toEqual(["theme-light", "theme-dark"]);
    expect(screen.getByRole("combobox")).toHaveFocus();
    expect(screen.getByTestId("palette-inside")).toHaveTextContent("更换主题");
    // Each with its own colours, and the one under the cursor is shown at once.
    const dark = screen.getByRole("option", { name: "暗黑" });
    expect(dark.querySelector("[data-theme='dark']")).not.toBeNull();
    await user.keyboard("{ArrowDown}");
    expect(onHighlight).toHaveBeenLastCalledWith(expect.objectContaining({ id: "theme-dark" }));
    // Back, and in again from the keyboard; the cursor is where it was.
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(options()).toHaveLength(4);
    expect(screen.getByRole("option", { name: /更换主题/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Enter}{Backspace}");
    expect(options()).toHaveLength(4);
    await user.keyboard("{Enter}");
    await user.type(screen.getByRole("combobox"), "暗");
    expect(options()).toEqual(["theme-dark"]);
    await user.keyboard("{Enter}");
    expect(pick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a word finds an item by its other names and what is inside a list, without listing all of it", () => {
    const list: CommandItem[] = [
      { id: "guide", group: "动作", label: "使用教程", keywords: "帮助 help", run: vi.fn() },
      {
        id: "themes",
        group: "设置",
        label: "更换主题…",
        run: vi.fn(),
        children: [
          { id: "theme-dark", group: "主题", label: "暗黑", path: "主题 › 暗黑", run: vi.fn() },
        ],
      },
    ];
    expect(filterCommands(list, "帮助").map((i) => i.id)).toEqual(["guide"]);
    expect(filterCommands(list, "主题").map((i) => i.id)).toEqual(["themes"]);
    // Outside its list a theme says what it is, among the items of the one that holds it.
    expect(filterCommands(list, "暗黑")).toMatchObject([
      { id: "theme-dark", label: "主题 › 暗黑", group: "设置" },
    ]);
  });

  it("adds what a slower search finds when it arrives, and never what an older word found", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
      const answers = new Map<string, (found: CommandItem[]) => void>();
      const searchLater = vi.fn(
        (query: string) =>
          new Promise<CommandItem[]>((resolve) => {
            answers.set(query, resolve);
          }),
      );
      const found = (id: string): CommandItem => ({
        id,
        group: "历史记录",
        label: id,
        run: vi.fn(),
      });
      render(<CommandPalette open items={items()} searchLater={searchLater} onClose={vi.fn()} />);
      const input = screen.getByRole("combobox");
      await user.type(input, "he");
      await act(() => vi.advanceTimersByTimeAsync(300));
      await user.type(input, "lp");
      await act(() => vi.advanceTimersByTimeAsync(300));
      // One question per pause, and the later answer stands whichever comes first.
      expect(searchLater.mock.calls.map(([query]) => query)).toEqual(["he", "help"]);
      await act(async () => {
        answers.get("help")?.([found("new")]);
        answers.get("he")?.([found("old")]);
        await Promise.resolve();
      });
      expect(screen.getAllByRole("option").map((o) => o.id)).toEqual(["vt-cmd-new"]);
      await user.clear(input);
      expect(screen.queryByRole("option", { name: "new" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("an input method that is still composing keeps its arrows, its Enter and its Esc", () => {
    const run = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open items={items(run)} onClose={onClose} />);
    const input = screen.getByRole("combobox");
    for (const key of ["ArrowDown", "Enter", "Escape", "Tab"])
      fireEvent.keyDown(input, { key, isComposing: true });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("option", { name: /明亮/ })).toHaveAttribute("aria-selected", "true");
  });
});
