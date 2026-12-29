import type { HistoryEntry } from "@voltip/shared";
import { MOCK_APP_ICONS, type MockBackendOptions } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const now = Date.now();

function entry(id: string, over: Partial<HistoryEntry>): HistoryEntry {
  return {
    id,
    at_ms: now - 60_000,
    raw_text: "嗯那个今天的会议改到三点",
    text: "今天的会议改到三点。",
    refined: true,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    refine_model: "qwen/qwen3.8-27b",
    duration_ms: 3000,
    asr_ms: 412,
    refine_ms: 210,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
    preset: { id: "proofread", name: "校对" },
    ...over,
  };
}

const app = (history: HistoryEntry[], more: MockBackendOptions = {}) =>
  renderApp({ mock: { now: () => Date.now(), history, ...more } });

async function rows(): Promise<HTMLElement[]> {
  const card = await screen.findByTestId("home-recent");
  await within(card).findAllByTestId("home-row-open");
  return [...card.querySelectorAll<HTMLElement>("[data-recent-row]")];
}

async function row(at = 0): Promise<HTMLElement> {
  const found = (await rows())[at];
  if (found === undefined) throw new Error("no row");
  return found;
}

describe("a recent entry", () => {
  // The History import fixture uses the clipboard transport although no text was inserted.
  // Marking all successful records as written on Home would give it a false destination.
  it("regression: file imports keep their source, and phone text has no recording", async () => {
    const user = userEvent.setup();
    app([
      entry("file", {
        file: { name: "team-sync.mp4", duration_ms: 24_000 },
        outcome: { kind: "inserted", via: "clipboard" },
      }),
      entry("text", {
        at_ms: now - 120_000,
        origin: { device: "Pixel 8", kind: "typed" },
        duration_ms: 0,
        asr_ms: 0,
      }),
    ]);
    const file = await row(0);
    expect(file).toHaveTextContent("team-sync.mp4");
    expect(file).toHaveTextContent("24.0 s");
    expect(file).toHaveTextContent("从文件导入");
    expect(file).not.toHaveTextContent("已写入");
    await user.click(within(file).getByTestId("home-row-open"));
    expect(screen.getByTestId("home-row-meta")).toHaveTextContent("从文件导入");
    const text = await row(1);
    expect(text).toHaveTextContent("手机输入 · Pixel 8");
    expect(text).not.toHaveTextContent("0.0 s");
    await user.click(within(text).getByTestId("home-row-open"));
    expect(screen.getByTestId("home-row-meta")).not.toHaveTextContent(/录音时长|识别耗时|识别模型/);
  });

  // User report: a click on the text went straight to History. Keep the destination and
  // outcome on the disclosure, with a separate shortcut to the exact entry, even on a failed paste.
  it("regression: recent text expands in place and the separate history button opens this take", async () => {
    const user = userEvent.setup();
    const first = entry("00000000-0000-4000-8000-000000000001", { text: "第一条。" });
    const missed = entry("00000000-0000-4000-8000-000000000002", {
      app: { id: "code", name: "Visual Studio Code" },
      at_ms: now - 120_000,
      outcome: { kind: "inserted", via: "paste", check: "not_written" },
    });
    app([first, missed]);
    const missedRow = await row(1);
    const target = within(missedRow).getByTestId("home-entry");
    expect(target).toHaveAccessibleName(/今天的会议改到三点。.*Visual Studio Code.*未写入/);
    expect(target).toHaveTextContent("今天的会议改到三点。");
    expect(target).toHaveTextContent("3.0 s");
    expect(target).toHaveTextContent("未写入");
    expect(target).toContainElement(screen.getByTestId("home-row-app"));
    expect(within(await row()).getByText("已写入")).toBeVisible();
    await user.click(within(target).getByText(missed.text));
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    expect(screen.getByTestId("home-row-text")).toHaveTextContent(missed.text);
    expect(within(missedRow).queryByTestId("home-entry-history")).toBeNull();
    expect(
      within(screen.getByTestId("home-row-detail")).getByRole("button", {
        name: "在历史记录中打开",
      }),
    ).toBeVisible();
    await user.click(target);
    expect(screen.queryByTestId("home-row-detail")).toBeNull();
    const history = within(missedRow).getByRole("button", { name: "在历史记录中打开" });
    expect(history).toBeVisible();
    expect(history).toBeEnabled();
    expect(history.tabIndex).toBe(0);
    expect(history).toHaveAttribute("title", "在历史记录中打开");
    expect(history).toHaveAccessibleDescription(/Visual Studio Code.*未写入/);
    expect(history.closest(".home-row-actions")).toBeNull();
    expect(history.querySelector('[data-icon="history"]')).not.toBeNull();
    expect(missedRow.querySelector("button button")).toBeNull();
    history.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByTestId("entry-text")).toHaveTextContent(missed.text);
  });

  // The app icon was part of the old History shortcut too. It must toggle the same
  // detail as the text, the keyboard and the arrow without leaving Home or losing focus.
  it("regression: the recent app icon and keyboard toggle the same detail as the arrow", async () => {
    const user = userEvent.setup();
    app([entry("a", { app: { id: "code", name: "VS Code" } })], { appIcons: MOCK_APP_ICONS });
    const current = await row();
    const target = within(current).getByTestId("home-entry");
    const arrow = within(current).getByTestId("home-row-open");
    const icon = await within(target).findByTestId("app-icon");
    expect(icon).toHaveAttribute("src", MOCK_APP_ICONS["code"]);
    const expanded = () => {
      expect(screen.getByTestId("page-home")).toBeInTheDocument();
      const detail = screen.getByTestId("home-row-detail");
      const id = detail.parentElement?.id;
      expect(id).toBeTruthy();
      for (const control of [target, arrow]) {
        expect(control).toHaveAttribute("aria-expanded", "true");
        expect(control).toHaveAttribute("aria-controls", id);
      }
    };
    const collapsed = () => {
      expect(screen.getByTestId("page-home")).toBeInTheDocument();
      expect(screen.queryByTestId("home-row-detail")).toBeNull();
      for (const control of [target, arrow]) {
        expect(control).toHaveAttribute("aria-expanded", "false");
        expect(control).not.toHaveAttribute("aria-controls");
      }
    };
    await user.click(icon);
    expanded();
    await user.click(arrow);
    collapsed();
    target.focus();
    await user.keyboard("{Enter}");
    expanded();
    expect(target).toHaveFocus();
    await user.keyboard(" ");
    collapsed();
    expect(target).toHaveFocus();
    await user.click(within(target).getByText("VS Code"));
    expanded();
    await user.click(icon);
    collapsed();
  });

  it("opens in place with what was recognised beside what was written, one at a time", async () => {
    const user = userEvent.setup();
    app([
      entry("a", {}),
      entry("b", { at_ms: now - 120_000, raw_text: "谢谢。", text: "谢谢。", refined: false }),
    ]);
    const first = await row(0);
    await user.click(within(first).getByTestId("home-row-open"));
    expect(screen.getByTestId("home-row-raw")).toHaveTextContent("嗯那个今天的会议改到三点");
    expect(screen.getByTestId("home-row-text")).toHaveTextContent("今天的会议改到三点。");
    // A second one takes its place; a text the polish did not touch stands there once.
    await user.click(within(await row(1)).getByTestId("home-row-open"));
    expect(within(first).getByTestId("home-row-open")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByTestId("home-row-detail")).toHaveLength(1);
    expect(screen.queryByTestId("home-row-raw")).toBeNull();
    expect(screen.getByTestId("home-row-text")).toHaveTextContent("谢谢。");
    // Pressed again, it closes.
    await user.click(within(await row(1)).getByTestId("home-row-open"));
    expect(screen.queryByTestId("home-row-detail")).toBeNull();
  });

  it("a text that did not get into the field says so and is pasted again in one press", async () => {
    const user = userEvent.setup();
    const { backend } = app([
      entry("a", { outcome: { kind: "clipboard", reason: "目标窗口没有焦点" } }),
      entry("b", { at_ms: now - 120_000 }),
    ]);
    const missed = await row(0);
    expect(within(missed).getByTestId("home-outcome")).toHaveTextContent("已复制到剪贴板");
    expect(within(missed).getByTestId("home-outcome")).toHaveAttribute("data-tone", "warn");
    await user.click(within(missed).getByRole("button", { name: "再次粘贴" }));
    expect(backend.pastes).toEqual(["今天的会议改到三点。"]);
    expect(await screen.findByText("已粘贴到上一个窗口")).toBeInTheDocument();
    // One that did get there offers nothing of the kind.
    expect(within(await row(1)).queryByTestId("home-paste-again")).toBeNull();
    const written = within(await row(1)).getByTestId("home-outcome");
    expect(written).toHaveAttribute("data-tone", "ok");
    expect(written).toHaveTextContent("已写入");
  });

  it("a translation shows what it was written as, a question what was asked and its answer", async () => {
    const user = userEvent.setup();
    app([
      entry("t", {
        kind: "translate",
        raw_text: "明天见",
        text: "See you tomorrow.",
      }),
      entry("q", {
        at_ms: now - 120_000,
        kind: "ask",
        raw_text: "这句话有没有语病",
        text: "没有语病。",
        refined: false,
      }),
    ]);
    const [translation, question] = await rows();
    if (translation === undefined || question === undefined) throw new Error("rows");
    expect(within(translation).getByRole("img", { name: "翻译" })).toBeInTheDocument();
    expect(translation).toHaveTextContent("See you tomorrow.");
    expect(translation).not.toHaveTextContent("明天见");
    expect(within(question).getByRole("img", { name: "AI 助手" })).toBeInTheDocument();
    expect(question).toHaveTextContent("这句话有没有语病");
    expect(question).toHaveTextContent("没有语病。");
    // An answer is not polished: no 重新润色 for it.
    expect(within(translation).getByRole("button", { name: "重新润色" })).toBeInTheDocument();
    expect(within(question).queryByRole("button", { name: "重新润色" })).toBeNull();
    await user.click(within(translation).getByTestId("home-row-open"));
    expect(screen.getByTestId("home-row-raw").parentElement).toHaveTextContent(/原文/);
    expect(screen.getByTestId("home-row-text").parentElement).toHaveTextContent(/^译文/);
  });

  // An opened question read 「润色耗时」 and 「润色模型」 for the model that had answered it.
  it("regression: an opened entry names what the AI model did with it", async () => {
    const user = userEvent.setup();
    app([
      entry("q", { kind: "ask", raw_text: "这句话有没有语病", text: "没有语病。" }),
      entry("t", { at_ms: now - 120_000, kind: "translate", text: "See you tomorrow." }),
      entry("f", {
        at_ms: now - 180_000,
        kind: "translate",
        refined: false,
        refine_failure: "failed",
      }),
    ]);
    const names = () =>
      [...screen.getByTestId("home-row-meta").querySelectorAll("dt")].map((dt) => dt.textContent);
    await user.click(within(await row(0)).getByTestId("home-row-open"));
    expect(names()).toEqual(expect.arrayContaining(["回答耗时", "回答模型"]));
    expect(names().filter((name) => name?.includes("润色"))).toEqual([]);
    await user.click(within(await row(1)).getByTestId("home-row-open"));
    expect(names()).toEqual(expect.arrayContaining(["翻译耗时", "翻译模型"]));
    await user.click(within(await row(2)).getByTestId("home-row-open"));
    expect(screen.getByTestId("home-row-detail")).toHaveTextContent("未翻译 · 请求失败");
  });

  it("regression: an opened entry draws its text in the colour of what was done with it", async () => {
    // An answer and a translation stood on the clean-up's indigo.
    const user = userEvent.setup();
    const colours: string[] = [];
    for (const over of [
      { kind: "ask", raw_text: "几点了", text: "现在三点。" },
      { kind: "ask", text: "现在四点。", refined: false },
      { kind: "translate", text: "See you tomorrow." },
      {},
      { kind: "translate", refined: false },
      { kind: "edit", edit: { selection: "会改到周四", instruction: "写得正式一点" } },
      { kind: "ask", edit: { selection: "周四见", instruction: "译成英文" } },
    ] satisfies Partial<HistoryEntry>[]) {
      const { unmount } = app([entry("a", over)]);
      await user.click(within(await row()).getByTestId("home-row-open"));
      const box = screen.getByTestId("home-row-text").parentElement;
      const label = box?.querySelector("span");
      const used = `${box?.className ?? ""} ${label?.className ?? ""}`;
      colours.push([...new Set(used.match(/(?<=(bg|text)-fn-)\w+/g) ?? ["plain"])].join());
      unmount();
    }
    expect(colours).toEqual(["ask", "ask", "translate", "polish", "plain", "ask", "ask"]);
  });

  it("regression: 再次粘贴 is a button in the theme's accent, not in the blue of 说话", async () => {
    const user = userEvent.setup();
    app([entry("a", { outcome: { kind: "clipboard", reason: "目标窗口没有焦点" } })]);
    const first = await row();
    const plain = within(first).getByRole("button", { name: "再次粘贴" });
    expect(plain).toHaveAttribute("data-variant", "soft");
    expect(plain.className).not.toMatch(/-fn-/);
    await user.click(within(first).getByTestId("home-row-open"));
    const opened = within(screen.getByTestId("home-row-detail")).getByRole("button", {
      name: "再次粘贴",
    });
    expect(opened).toHaveAttribute("data-variant", "soft");
    expect(opened.className).not.toMatch(/-fn-/);
  });

  // At 1440 px 「Visual Studio Code」 was cut although the row had room.
  it("regression: a long app name can use the available width beside the entry metadata", async () => {
    app([entry("a", { app: { id: "com.microsoft.VSCode", name: "Visual Studio Code" } })]);
    const origin = within(await row(0)).getByTestId("home-row-app");
    // R3 gives the name the free space on the second line instead of fixed 7/10 rem columns.
    expect(origin).toHaveClass("min-w-0", "max-w-full");
    expect(origin).toHaveAttribute("title", "Visual Studio Code");
    expect(within(origin).getByText("Visual Studio Code")).toHaveClass("truncate");
    expect(origin).not.toHaveClass("hidden");
  });

  it("regression: an answer shows its words in the row, and its formatting once the row is open", async () => {
    // The row read 「**没有**语病，见 `的`」.
    const user = userEvent.setup();
    app([
      entry("q", {
        kind: "ask",
        raw_text: "这句话有没有语病",
        text: "## 结论\n\n**没有**语病，见 `的`",
        refined: false,
      }),
    ]);
    const question = await row();
    expect(question).toHaveTextContent("结论 没有语病，见 的");
    expect(question).not.toHaveTextContent(/[*#`]/);
    await user.click(within(question).getByTestId("home-row-open"));
    const answer = screen.getByTestId("home-row-text");
    expect(within(answer).getByText("没有").tagName).toBe("STRONG");
    expect(answer).not.toHaveTextContent(/[*#`]/);
  });

  it("regression: an opened entry has one set of actions, under its text", async () => {
    // 复制, 收藏, 重新润色 and 再次粘贴 stood both at the end of the row and under the opened text.
    const user = userEvent.setup();
    app([
      entry("a", { outcome: { kind: "clipboard", reason: "目标窗口没有焦点" } }),
      entry("b", { at_ms: now - 120_000 }),
    ]);
    const first = await row();
    await user.click(within(first).getByTestId("home-row-open"));
    expect(within(first).queryByTestId("home-row-actions")).toBeNull();
    expect(within(first).queryByTestId("home-paste-again")).toBeNull();
    // How the take ended stays in the row.
    expect(within(first).getByTestId("home-outcome")).toHaveTextContent("已复制到剪贴板");
    // Everything the row and its menu offer is there once.
    const card = screen.getByTestId("home-recent");
    const item = first.closest("li") ?? card;
    for (const name of [
      "复制这条结果",
      "再次粘贴",
      "收藏",
      "重新润色（校对）",
      "在历史记录中打开",
      "删除",
    ])
      expect(within(item).getAllByRole("button", { name })).toHaveLength(1);
    // The others keep theirs, and the row has its own again once it is closed.
    expect(within(await row(1)).getByTestId("home-row-actions")).toBeInTheDocument();
    await user.click(within(first).getByTestId("home-row-open"));
    expect(within(first).getByTestId("home-row-actions")).toBeInTheDocument();
    expect(within(first).getByTestId("home-paste-again")).toBeInTheDocument();
  });

  it("重新润色 from the row leaves the keyboard on the row it opens", async () => {
    const user = userEvent.setup();
    app([entry("a", {})]);
    const first = await row();
    within(first).getByRole("button", { name: "重新润色" }).focus();
    await user.keyboard("{Enter}");
    expect(within(first).getByTestId("home-row-open")).toHaveFocus();
  });

  it("stars an entry from the row, and the star stays in sight", async () => {
    const user = userEvent.setup();
    const { backend } = app([entry("a", {})]);
    const first = await row();
    await user.click(within(first).getByRole("button", { name: "收藏" }));
    await waitFor(() => {
      expect(backend.peek().history_recent[0]?.starred).toBe(true);
    });
    expect(within(first).getByRole("button", { name: "取消收藏" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("重新润色 opens the entry, runs the preset in use and shows its result under the text it leaves alone", async () => {
    const user = userEvent.setup();
    const { backend } = app([entry("a", {})]);
    await user.click(within(await row()).getByRole("button", { name: "重新润色" }));
    expect(screen.getByTestId("home-row-detail")).toBeInTheDocument();
    const again = await screen.findByTestId("home-row-processed", {}, { timeout: 4000 });
    expect(again.parentElement).toHaveTextContent(/^重新润色的结果 · 校对/);
    expect(screen.getByTestId("home-row-text")).toHaveTextContent("今天的会议改到三点。");
    expect(backend.peek().history_recent[0]?.text).toBe("今天的会议改到三点。");
  });

  it("重新润色 without an AI service says what it needs and leads there", async () => {
    const user = userEvent.setup();
    app([entry("a", {})], { builtinRefine: false });
    await user.click(within(await row()).getByRole("button", { name: "重新润色" }));
    expect(await screen.findByText("重新润色需要 AI 服务。")).toBeInTheDocument();
    await user.click(screen.getByTestId("home-row-polish-setup"));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
  });

  it("where nothing hovers the actions are in sight, and the menu holds every one of them", async () => {
    const user = userEvent.setup();
    app([entry("a", {})]);
    const first = await row();
    await user.click(within(first).getByTestId("home-row-more"));
    expect(
      within(first)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["复制这条结果", "粘贴到上一个窗口", "收藏", "重新润色", "在历史记录中打开", "删除"]);
  });

  it("the column of applications is there only when an entry names one", async () => {
    const { backend } = app([entry("a", {})]);
    const first = await row();
    expect(within(first).queryByTestId("home-row-app")).toBeNull();
    act(() => {
      backend.publish({
        type: "history",
        total: 1,
        recent: [entry("a", { app: { id: "code", name: "VS Code" } })],
      } as never);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("home-row-app")).toHaveTextContent("VS Code");
    });
  });
});
