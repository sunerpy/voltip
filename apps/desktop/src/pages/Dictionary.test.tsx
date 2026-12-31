import { type DictionaryEntry, type HistoryEntry, type ReplacementRule } from "@voltip/shared";
import { MockBackend, type MockBackendOptions, sampleDevices } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

/** Fixed pixel panel sizes and two-fixed-column grids broke the 1440 / 1920 px windows (Windows
 *  test 2026-09-24); `max-w-[…]` / `min-w-[…]` caps stay allowed (the root is `max-w-(--desktop-page-width)`). */
const FIXED_SIZE = /(?:^|\s)w-\[\d+px\]|(?:^|\s)h-\[604px\]|grid-cols-\[[^\]]*\d+px_\d+px[^\]]*\]/;

function fixedSizeOffenders(root: HTMLElement): string[] {
  return [...root.querySelectorAll("*")]
    .map((el) => el.getAttribute("class") ?? "")
    .filter((cls) => FIXED_SIZE.test(cls));
}

const NOW = 1_758_700_000_000;
const VOLTIP = "00000000-0000-4000-8000-000000000001";
const GOOD = "00000000-0000-4000-8000-000000000002";
const FETCH = "00000000-0000-4000-8000-000000000003";
const ROW = "00000000-0000-4000-8000-0000000000a1";

function entry(id: string, term: string, heardAs: string[], extra: Partial<DictionaryEntry> = {}) {
  return {
    id,
    term,
    heard_as: heardAs,
    enabled: true,
    source: { kind: "manual" as const },
    created_at_ms: NOW,
    updated_at_ms: NOW,
    ...extra,
  };
}

function dictionary(): DictionaryEntry[] {
  return [
    entry(VOLTIP, "Voltip", ["沃提普"]),
    entry(GOOD, "good idea", ["谷歌IDR"], { source: { kind: "history", history_id: ROW } }),
    entry(FETCH, "fetchUser", ["fetch user"], { enabled: false }),
  ];
}

function history(): HistoryEntry[] {
  const base = {
    refined: false,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    duration_ms: 1000,
    asr_ms: 300,
    outcome: { kind: "inserted" as const, via: "paste" as const },
    starred: false,
    mode: "whole_take" as const,
    kind: "dictation" as const,
  };
  return [
    {
      ...base,
      id: ROW,
      at_ms: NOW - 1000,
      raw_text: "用沃提普写一个谷歌IDR",
      text: "用Voltip写一个good idea",
      vocabulary: {
        corrections: [
          { id: VOLTIP, count: 2 },
          { id: GOOD, count: 1 },
        ],
        rules: [],
      },
    },
    {
      ...base,
      id: "00000000-0000-4000-8000-0000000000a2",
      at_ms: NOW - 60_000,
      raw_text: "沃提普",
      text: "Voltip",
      vocabulary: { corrections: [{ id: VOLTIP, count: 1 }], rules: [] },
    },
  ];
}

function seeded(rules: ReplacementRule[] = []) {
  return new MockBackend({
    devices: sampleDevices(1_758_700_000),
    now: () => NOW,
    dictionary: dictionary(),
    history: history(),
    rules,
  });
}

/** Waits for the core's state on the page. The page, its heading and its table render before the
 *  core answers `core_state`, with no entries (「0 条」), so finding them does not wait for the
 *  entries. */
async function entriesShown(count: number) {
  expect(await screen.findByText(`${count} 条`)).toBeInTheDocument();
}

describe("Dictionary page", () => {
  it("regression: the R3 search focuses from the keyboard and never moves a term past hidden entries", async () => {
    // R3 2026-12-28. A move in a filtered table used to change the order of hidden entries.
    const user = userEvent.setup();
    const backend = seeded();
    renderApp({ path: "/dictionary", backend });
    const search = await screen.findByLabelText("搜索词条");
    await user.keyboard("{Control>}f{/Control}");
    expect(search).toHaveFocus();
    await user.keyboard("谷歌");
    // The grip opens both move actions now. Neither the menu nor a drag may bypass filtering.
    expect(screen.getByRole("button", { name: "调整顺序 good idea" })).toBeDisabled();
    expect(screen.queryByRole("menu", { name: /调整顺序/ })).toBeNull();
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(screen.getByRole("button", { name: "调整顺序 good idea" })).toBeEnabled();
    await user.selectOptions(screen.getByRole("combobox", { name: "词条筛选" }), "disabled");
    expect(screen.getByRole("button", { name: "调整顺序 fetchUser" })).toBeDisabled();
    expect(backend.peek().dictionary.map((item) => item.id)).toEqual([VOLTIP, GOOD, FETCH]);
  });

  it("regression: the R3 trial marks corrections and links the next processing step", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: seeded() });
    await entriesShown(3);
    const trial = screen.getByRole("region", { name: "试运行" });
    await user.click(within(trial).getByRole("button", { name: "用最近一次听写" }));
    const result = await within(trial).findByTestId("corrected");
    expect([...result.querySelectorAll("ins")].map((item) => item.textContent)).toEqual([
      "Voltip",
      "good idea",
    ]);
    await user.click(within(trial).getByRole("button", { name: "查看规则" }));
    expect(await screen.findByTestId("page-rules")).toBeInTheDocument();
  });

  it("regression: searching after a delete request never leaves a hidden confirmation locking the book", async () => {
    // The R3 table scrolls independently. A filtered-out row cannot keep the picker disabled.
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: seeded() });
    await entriesShown(3);
    await user.click(screen.getByRole("button", { name: "删除 Voltip" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Voltip");
    expect(screen.getByRole("button", { name: "管理当前词典" })).toBeEnabled();
    expect(screen.queryByText(/先保存或取消/)).toBeNull();
    await user.type(screen.getByLabelText("搜索词条"), "fetch");
    expect(screen.getByRole("button", { name: "管理当前词典" })).toBeEnabled();
    await user.clear(screen.getByLabelText("搜索词条"));
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });

  it("regression: dictionary is fluid (no fixed-width panels)", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: seeded() });
    const page = await screen.findByTestId("page-dictionary");
    await entriesShown(3);
    expect(page).toHaveClass("mx-auto", "w-full", "max-w-(--desktop-page-width)", "p-6");
    // Allow-list: none (the search Input keeps a spacing width; the table stretches).
    expect(fixedSizeOffenders(page)).toEqual([]);
    // The approved R3 layout keeps the trial below the full-width table at all widths.
    const table = within(page).getByRole("table", { name: "词条表" });
    expect(table.closest(".vocab-scroll")).toBeInTheDocument();
    const trial = within(page).getByRole("region", { name: "试运行" });
    expect(trial.closest(".vocab-scroll")).toBeNull();
    expect(table.compareDocumentPosition(trial)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(trial.querySelectorAll(".vocab-stage")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: /添加词条/ }));
    expect(fixedSizeOffenders(screen.getByTestId("add-row"))).toEqual([]);
    await user.click(within(screen.getByTestId("add-row")).getByRole("button", { name: "取消" }));
    await user.click(screen.getByRole("button", { name: "编辑 Voltip" }));
    expect(fixedSizeOffenders(screen.getByTestId("edit-row"))).toEqual([]);
    expect(fixedSizeOffenders(page)).toEqual([]);
  });

  it("regression: the dictionary page renders the core entries with counts and history hits and no sample data or deferred controls", async () => {
    renderApp({ path: "/dictionary", backend: seeded() });
    expect(await screen.findByRole("heading", { name: "词典", level: 1 })).toBeInTheDocument();
    await entriesShown(3);
    expect(screen.getByText("2 条启用")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "匹配说明" }));
    const explanation = screen.getByRole("dialog", { name: "匹配说明" });
    expect(explanation).toBeVisible();
    expect(explanation).toHaveTextContent("每本最多 500 条");
    expect(explanation).toHaveTextContent("每条最多 10 个误听写法");
    // docs/dictation.md §30.6: what the recognition service in use does with the glossary.
    expect(screen.getByTestId("dictionary-explain")).not.toHaveTextContent("发给云端识别");
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("glossary-note")).toHaveTextContent("当前识别服务会收到术语表。");
    const table = screen.getByRole("table", { name: "词条表" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[1]?.textContent)).toEqual([
      "Voltip",
      "good idea",
      "fetchUser",
    ]);
    expect(within(rows[1] ?? table).getByText("来自历史")).toBeInTheDocument();
    expect(within(rows[0] ?? table).getByText("手动")).toBeInTheDocument();
    // Hits: summed over the retained history rows, strongest first. They are the core's
    // `history_hits`, a separate answer from the entries.
    expect(await within(rows[0] ?? table).findByText("3")).toBeInTheDocument();
    const chips = screen.getByTestId("dictionary-hits");
    expect(chips.textContent).toBe("历史记录里的命中Voltip×3good idea×1");
    expect(
      within(table)
        .getAllByRole("switch")
        .map((s) => s.getAttribute("aria-checked")),
    ).toEqual(["true", "true", "false"]);
    // Nothing fixture-shaped or deferred is left.
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
    expect(screen.queryByRole("button", { name: /CSV/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/热词|尚未接入|score|示例/);
    expect(screen.getByText("输入文本后，这里会显示词典纠正后的结果。")).toBeInTheDocument();
  });

  it("regression: add edit enable reorder and delete go through the dictionary commands and the list follows the core", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    renderApp({ path: "/dictionary", backend });
    await entriesShown(3);
    // Add: the separators split the misheard forms; a duplicate term is caught while typing.
    await user.click(screen.getByRole("button", { name: /添加词条/ }));
    const add = screen.getByTestId("add-row");
    const term = within(add).getByLabelText("正确写法");
    await user.type(term, "voltip");
    expect(within(add).getByText("词典里已有这个写法")).toBeInTheDocument();
    expect(within(add).getByRole("button", { name: "保存" })).toBeDisabled();
    await user.clear(term);
    await user.type(term, "Teams");
    await user.type(within(add).getByLabelText("可能被听成"), "听写，teems · 听 写");
    await user.click(within(add).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(backend.peek().dictionary.at(-1)).toMatchObject({
        term: "Teams",
        heard_as: ["听写", "teems", "听 写"],
        enabled: true,
        source: { kind: "manual" },
      });
    });
    expect(screen.queryByTestId("add-row")).toBeNull();
    // A draft the core refuses on its own keeps the editor open with the core's words.
    await user.click(screen.getByRole("button", { name: /添加词条/ }));
    await user.type(screen.getByLabelText("正确写法"), "World");
    await user.type(screen.getByLabelText("可能被听成"), "World");
    await user.click(within(screen.getByTestId("add-row")).getByRole("button", { name: "保存" }));
    expect(await screen.findByText("误识别写法「World」和正确写法相同")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByTestId("add-row")).toBeNull();
    // An entry clash stays visible in the draft. The stored list does not change.
    await user.click(screen.getByRole("button", { name: /添加词条/ }));
    await user.type(screen.getByLabelText("正确写法"), "Planet");
    await user.type(screen.getByLabelText("可能被听成"), "沃提普{Enter}");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText(/出错了 · 「沃提普」已是「Voltip」的误识别写法/),
    ).toBeInTheDocument();
    expect(backend.peek().dictionary.map((e) => e.term)).not.toContain("Planet");
    await user.click(within(screen.getByTestId("add-row")).getByRole("button", { name: "取消" }));
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    // Enter confirms a form and Ctrl Enter saves the draft.
    await user.click(screen.getByRole("button", { name: "编辑 Voltip" }));
    await user.click(screen.getByRole("button", { name: "修改写法 沃提普" }));
    const heard = screen.getByLabelText("可能被听成");
    await user.clear(heard);
    await user.type(heard, "沃提普, volt ip{Control>}{Enter}{/Control}");
    await waitFor(() => {
      expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普", "volt ip"]);
    });
    // Enable, reorder, delete.
    await user.click(screen.getByRole("switch", { name: "启用 fetchUser" }));
    await waitFor(() => {
      expect(backend.peek().dictionary.find((e) => e.id === FETCH)?.enabled).toBe(true);
    });
    await user.click(screen.getByRole("button", { name: "调整顺序 Voltip" }));
    expect(screen.getByRole("button", { name: "上移 Voltip" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "下移 Voltip" }));
    await waitFor(() => {
      expect(
        backend
          .peek()
          .dictionary.map((e) => e.term)
          .slice(0, 2),
      ).toEqual(["good idea", "Voltip"]);
    });
    await user.click(screen.getByRole("button", { name: "删除 good idea" }));
    await user.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(backend.peek().dictionary.map((e) => e.term)).toEqual([
        "Voltip",
        "fetchUser",
        "Teams",
      ]);
    });
    // Search and the filter.
    await user.type(screen.getByLabelText("搜索词条"), "volt ip");
    const table = screen.getByRole("table", { name: "词条表" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    await user.clear(screen.getByLabelText("搜索词条"));
    await user.selectOptions(screen.getByRole("combobox", { name: "词条筛选" }), "已停用");
    expect(screen.getByText("没有匹配的词条")).toBeInTheDocument();
  });

  it("regression: the test panel corrects through the core preview and shows what fired including the rules after the dictionary", async () => {
    const user = userEvent.setup();
    const rule: ReplacementRule = {
      id: "00000000-0000-4000-9000-000000000001",
      name: "idea",
      kind: "literal",
      pattern: "good idea",
      replacement: "好主意",
      case_sensitive: true,
      enabled: true,
      created_at_ms: NOW,
      updated_at_ms: NOW,
      source: { kind: "manual" },
      pending: false,
    };
    renderApp({ path: "/dictionary", backend: seeded([rule]) });
    // 用最近一次听写 takes the newest history row of the core's state: wait for it to be there.
    const useLast = screen.getByRole("button", { name: "用最近一次听写" });
    await waitFor(() => {
      expect(useLast).toBeEnabled();
    });
    await user.click(useLast);
    expect(screen.getByLabelText("识别文本")).toHaveValue("用沃提普写一个谷歌IDR");
    expect(await screen.findByTestId("corrected")).toHaveTextContent("用Voltip写一个good idea");
    expect(screen.getByTestId("dictionary-test-summary")).toHaveTextContent("命中 2 处");
    const hits = screen.getByRole("list", { name: "命中列表" });
    expect(
      within(hits)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Voltip×1", "good idea×1"]);
    expect(screen.getByTestId("corrected-rules")).toHaveTextContent("用Voltip写一个好主意");
    await user.click(screen.getByRole("button", { name: "清空" }));
    await user.type(screen.getByLabelText("识别文本"), "没有要改的");
    expect(await screen.findByText("没有命中任何词条。")).toBeInTheDocument();
    expect(screen.queryByTestId("corrected-rules")).toBeNull();
  });

  it("regression: an empty dictionary shows its empty state and Ctrl N opens a new entry", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", mock: { history: [] } });
    expect(await screen.findByText("暂无词条")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "用最近一次听写" })).toBeDisabled();
    expect(screen.queryByTestId("dictionary-hits")).toBeNull();
    await user.keyboard("{Control>}n{/Control}");
    expect(screen.getByTestId("add-row")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "添加词条" }));
    expect(screen.getByTestId("add-row")).toBeInTheDocument();
  });

  it("regression: one title and one sentence; an empty dictionary gives an example and one main button, and no lamp for 0 entries", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", mock: { history: [] } });
    const page = await screen.findByTestId("page-dictionary");
    expect(await within(page).findByText("暂无词条")).toBeInTheDocument();
    expect(within(page).getByText("例如：听成「扣子」→ 写成「Coze」")).toBeInTheDocument();
    // The title is the page's; the list and the badges do not repeat it.
    expect(within(page).queryAllByRole("heading")).toHaveLength(0);
    // The shelf always identifies where the first entry goes, including on an empty install.
    expect(within(page).getByRole("radio", { name: "个人词典" })).toBeChecked();
    expect(within(page).getAllByText("个人词典")).toHaveLength(1);
    expect(within(page).queryByText(/^0 条/)).toBeNull();
    expect(page.querySelectorAll('[data-tone="ok"]')).toHaveLength(0);
    // Nothing to search or filter; one main button, which gives way to the editor's own.
    expect(within(page).queryByLabelText("搜索词条")).toBeNull();
    expect(within(page).queryByRole("combobox", { name: "词条筛选" })).toBeNull();
    const main = () =>
      [...page.querySelectorAll("button")].filter((b) => b.className.includes("bg-primary"));
    expect(main().map((b) => b.textContent)).toEqual(["添加词条"]);
    await user.click(within(page).getByRole("button", { name: "添加词条" }));
    expect(main()).toHaveLength(0);
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "保存" })).toHaveClass(
      "bg-primary",
    );
  });

  it("regression: the list's tools are the search on the left and the filter on the right", async () => {
    renderApp({ path: "/dictionary", backend: seeded() });
    await entriesShown(3);
    const search = screen.getByLabelText("搜索词条");
    const filter = screen.getByRole("combobox", { name: "词条筛选" });
    expect(search.compareDocumentPosition(filter)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("regression: a failed preview or a failed toggle is reported and not swallowed", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    const preview = vi
      .spyOn(backend, "vocabularyPreview")
      .mockRejectedValue("rules: 试写文本最多 64 KiB");
    renderApp({ path: "/dictionary", backend });
    await entriesShown(3);
    await user.type(screen.getByLabelText("识别文本"), "x");
    expect(await screen.findByTestId("dictionary-test-error")).toHaveTextContent(
      "试运行失败：试写文本最多 64 KiB",
    );
    expect(preview).toHaveBeenCalled();
    vi.spyOn(backend, "invoke").mockRejectedValueOnce(new Error("dictionary: 没有 id"));
    await user.click(screen.getByRole("switch", { name: "启用 Voltip" }));
    expect(await screen.findByText("出错了 · 没有 id")).toBeInTheDocument();
    act(() => {
      backend.publish({ type: "dictionary", entries: [] });
    });
    expect(await screen.findByText("暂无词条")).toBeInTheDocument();
  });
});

describe("Dictionary page · entries an AI tool wrote (docs/dictation.md §25)", () => {
  it("their source names the tool, 外部工具 shows only them, and the filter goes once none is left", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    renderApp({ path: "/dictionary", backend });
    await entriesShown(3);
    const table = screen.getByRole("table", { name: "词条表" });
    // No such entry yet: no such filter.
    expect(screen.queryByRole("option", { name: "外部工具" })).toBeNull();
    let id = "";
    act(() => {
      id = backend.simulateMcpEntry("Claude Code", {
        term: "Paseo",
        heard_as: ["帕赛欧"],
        enabled: true,
      });
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    const source = within(rows[3] ?? table).getByText("外部工具 · Claude Code");
    expect(source).toHaveAttribute("data-user-text");
    expect(source.closest("[title]")).toHaveAttribute("title", "外部工具 · Claude Code");
    const filter = screen.getByRole("combobox", { name: "词条筛选" });
    await user.selectOptions(filter, "外部工具");
    expect(filter).toHaveDisplayValue("外部工具");
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) => within(r).getAllByRole("cell")[1]?.textContent),
    ).toEqual(["Paseo"]);
    // Undone from the settings (or deleted here): the whole list shows again.
    await act(async () => {
      await backend.invoke("dictionary_remove", { id });
    });
    expect(screen.queryByRole("option", { name: "外部工具" })).toBeNull();
    expect(filter).toHaveDisplayValue("全部");
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it("the English source reads the same", async () => {
    const backend = seeded();
    backend.simulateMcpEntry("Codex", { term: "Paseo", heard_as: ["帕赛欧"], enabled: true });
    renderApp({ path: "/dictionary", backend, systemLanguage: "en-US" });
    const table = await screen.findByRole("table", { name: "Entries" });
    // Regression (make verify 2026-10-13): the table can render before the core's lists arrive,
    // so the entry and its filter are waited for, not read at once.
    expect(await within(table).findByText("External tool · Codex")).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "External tools" })).toBeInTheDocument();
  });
});

describe("Dictionary page · learning suggestions (docs/dictation.md §16.10)", () => {
  // The history's times are relative to the real clock: the page reads 「2 小时前」 from `useNow`.
  const AT = Date.now();
  const HOUR = 3_600_000;
  const SA = "00000000-0000-4000-8000-0000000000b1";
  const SB = "00000000-0000-4000-8000-0000000000b2";
  const SC = "00000000-0000-4000-8000-0000000000b3";
  const SD = "00000000-0000-4000-8000-0000000000b4";
  const SE = "00000000-0000-4000-8000-0000000000b5";
  const SF = "00000000-0000-4000-8000-0000000000b6";
  const FEI = "00000000-0000-4000-8000-000000000004";
  const BACK = "00000000-0000-4000-9000-0000000000c1";

  function take(id: string, atMs: number, raw: string, text: string, refined = true): HistoryEntry {
    return {
      id,
      at_ms: atMs,
      raw_text: raw,
      text,
      refined,
      asr_model: "Qwen/Qwen3-ASR-1.7B",
      duration_ms: 1000,
      asr_ms: 300,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
      mode: "whole_take",
      kind: "dictation",
    };
  }

  /** Newest first: 非书 → 飞书 twice, 维他命 → Voltip (an entry already has that spelling), 库伯内特斯 →
   *  Kubernetes, and a take not polished whose final text keeps 「非」. */
  function takes(): HistoryEntry[] {
    return [
      take(SA, AT - 2 * HOUR, "发到非书群", "发到飞书群。"),
      take(SB, AT - 3 * HOUR, "又是非书", "又是飞书。"),
      take(SE, AT - 4 * HOUR, "这个非常好", "这个非常好", false),
      take(SC, AT - 5 * HOUR, "用维他命测了一下", "用 Voltip 测了一下。"),
      take(SD, AT - 72 * HOUR, "库伯内特斯部署", "Kubernetes 部署"),
    ];
  }

  function learning(options: Partial<MockBackendOptions> = {}) {
    return new MockBackend({
      devices: sampleDevices(1_758_700_000),
      now: () => NOW,
      dictionary: dictionary(),
      history: takes(),
      ...options,
    });
  }

  function suggestionTable(): HTMLElement {
    return screen.getByRole("table", { name: "学习建议" });
  }

  it("regression: searching learning suggestions limits both select-all and ignore-all to the visible pairs", async () => {
    // R3 keeps the batch actions. A hidden pair must never enter a batch.
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning() });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    const search = screen.getByLabelText("搜索学习建议");
    await user.click(screen.getByRole("checkbox", { name: "全选" }));
    await user.type(search, "VOLTIP");
    expect(shownPairs()).toEqual([["维他命→Voltip", "1", "5 小时前"]]);
    expect(screen.getByText("已选 1 组")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全部忽略（1）" })).toBeInTheDocument();
    await user.clear(search);
    expect(screen.getByText("已选 1 组")).toBeInTheDocument();
    await user.type(search, "不在建议里");
    await user.click(screen.getByRole("button", { name: "清除搜索和筛选" }));
    expect(search).toHaveValue("");
    expect(screen.queryByTestId("suggestions-selection")).toBeNull();
  });

  /** The table's suggestion rows (not the detail rows under them): pair, count, last time, the
   *  source has its own column after the pair. */
  function shownPairs(): string[][] {
    return within(suggestionTable())
      .getAllByRole("row")
      .slice(1)
      .filter((r) => r.querySelector("[data-testid='suggestion-pair']") !== null)
      .map((r) =>
        within(r)
          .getAllByRole("cell")
          .filter((_, index) => index === 1 || index === 3 || index === 4)
          .map(
            (c, i) =>
              (i === 0 ? c.querySelector("[data-testid='suggestion-pair']") : c)?.textContent ?? "",
          ),
      );
  }

  function rowOf(heard: string): HTMLElement {
    const row = within(suggestionTable())
      .getAllByRole("row")
      .find((r) =>
        r.querySelector("[data-testid='suggestion-pair']")?.textContent?.startsWith(`${heard}→`),
      );
    if (row === undefined) throw new Error(`no row for ${heard}`);
    return row;
  }

  async function openSuggestions(user: ReturnType<typeof userEvent.setup>, name = /^学习建议/) {
    await user.click(await screen.findByRole("tab", { name }));
  }

  /** The list shows the suggestions seen twice or more until 全部 is chosen. */
  async function showAll(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("radio", { name: "全部" }));
  }

  /** The rows of 已忽略: pair and when it was ignored. */
  function ignoredRows(name = "已忽略"): string[][] {
    return within(screen.getByRole("table", { name }))
      .getAllByRole("row")
      .slice(1)
      .filter((r) => r.querySelector("[data-testid='ignored-pair']") !== null)
      .map((r) =>
        within(r)
          .getAllByRole("cell")
          .slice(0, 2)
          .map((c) => c.textContent ?? ""),
      );
  }

  it("docs/dictation.md §35: a correction made in another app is a suggestion of its own, shown once, with its source", async () => {
    const user = userEvent.setup();
    const corrected: HistoryEntry = {
      ...take(SF, AT - HOUR, "我在用 Quinn for max 做测试", "我在用 Quinn for max 做测试", false),
      corrected: { text: "我在用 Qwen 4 max 做测试", at_ms: AT - HOUR + 60_000, via: "selection" },
    };
    const backend = learning({ history: [corrected, ...takes()] });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user);
    // 推荐: seen twice or more, and corrected by the user even once.
    expect(shownPairs().map((p) => p[0])).toEqual(["非书→飞书", "Quinn for→Qwen 4"]);
    expect(within(rowOf("Quinn for")).getByTestId("suggestion-sources")).toHaveTextContent(
      "你的修改",
    );
    expect(within(rowOf("非书")).getByTestId("suggestion-sources")).toHaveTextContent("润色");
    expect(screen.getByTestId("suggestions-footer")).toHaveTextContent("1 条有你的修改");
    await user.click(screen.getByRole("button", { name: "建议从哪里来" }));
    expect(screen.getByTestId("suggestions-explain")).toHaveTextContent(
      "「推荐」列出出现 2 次及以上的写法",
    );
    // No shortcut yet: the card says how corrections get here and leads to the shortcut.
    const hint = screen.getByTestId("suggestions-learn-hint");
    await user.click(within(hint).getByRole("button", { name: "设置快捷键" }));
    expect(await screen.findByTestId("learn-hotkey-recorder")).toBeInTheDocument();
  });

  it("regression (§35.10): a pair only 自动跟踪 read is marked 自动跟踪, not 润色, and is suggested once", async () => {
    // The polish mark showed whenever `count > from_edits`: a pair the follow alone read in the
    // field was marked 润色, which it never was.
    const user = userEvent.setup();
    const fixed = (
      id: string,
      atMs: number,
      raw: string,
      to: string,
      via: "selection" | "follow",
    ): HistoryEntry => ({
      ...take(id, atMs, raw, raw, false),
      corrected: { text: to, at_ms: atMs + 60_000, via },
    });
    const followed = [
      fixed(SF, AT - HOUR, "我在用 Quinn for max 做测试", "我在用 Qwen 4 max 做测试", "follow"),
      fixed(
        "00000000-0000-4000-8000-0000000000b7",
        AT - HOUR - 1,
        "又说非书",
        "又说飞书",
        "follow",
      ),
      fixed(
        "00000000-0000-4000-8000-0000000000b8",
        AT - HOUR - 2,
        "提成在 Teams 里",
        "集成在 Teams 里",
        "selection",
      ),
      fixed(
        "00000000-0000-4000-8000-0000000000b9",
        AT - HOUR - 3,
        "提成方案",
        "集成方案",
        "follow",
      ),
      ...takes(),
    ];
    renderApp({ path: "/dictionary", backend: learning({ history: followed }) });
    await openSuggestions(user);
    expect(shownPairs().map((p) => p[0])).toEqual(["非书→飞书", "提成→集成", "Quinn for→Qwen 4"]);
    const sources = (heard: string) =>
      within(rowOf(heard)).getByTestId("suggestion-sources").textContent;
    expect(sources("Quinn for")).toBe("自动跟踪");
    expect(sources("提成")).toBe("你的修改自动跟踪");
    expect(sources("非书")).toBe("润色自动跟踪");
    await showAll(user);
    expect(sources("库伯内特斯")).toBe("润色");
  });

  it("docs/dictation.md §35: with the shortcut set there is no hint, and /dictionary/suggestions opens the suggestions", async () => {
    const backend = learning({ settings: { learn_hotkey: "Ctrl+Alt+L" } });
    renderApp({ path: "/dictionary/suggestions", backend });
    expect(
      await screen.findByRole("tab", { name: /^学习建议/, selected: true }),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "建议从哪里来" }));
    expect(screen.getByTestId("suggestions-explain")).toBeVisible();
    expect(screen.queryByTestId("suggestions-learn-hint")).toBeNull();
  });

  it("the page has two views; 学习建议 counts what the clean-up changed and lists it, most frequent first", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning() });
    const tabs = await screen.findByRole("tablist", { name: "词典视图" });
    const entries = within(tabs).getByRole("tab", { name: "词条" });
    expect(entries).toHaveAttribute("aria-selected", "true");
    // The count is of the suggestions the list shows by default: those seen twice or more.
    const suggestions = await within(tabs).findByRole("tab", { name: "学习建议（1）" });
    expect(suggestions).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "词条" })).toContainElement(
      screen.getByRole("table", { name: "词条表" }),
    );
    // The arrow keys move between the views, as a tab list's do.
    entries.focus();
    await user.keyboard("{ArrowRight}");
    expect(suggestions).toHaveFocus();
    expect(suggestions).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("table", { name: "词条表" })).toBeNull();
    expect(screen.getByRole("tabpanel", { name: "学习建议（1）" })).toContainElement(
      suggestionTable(),
    );
    expect(shownPairs()).toEqual([["非书→飞书", "2", "2 小时前"]]);
    await showAll(user);
    expect(suggestions).toHaveAccessibleName("学习建议（3）");
    const panel = screen.getByRole("tabpanel", { name: "学习建议（3）" });
    expect(panel).toContainElement(suggestionTable());
    expect(shownPairs()).toEqual([
      ["非书→飞书", "2", "2 小时前"],
      ["维他命→Voltip", "1", "5 小时前"],
      ["库伯内特斯→Kubernetes", "1", "3 天前"],
    ]);
    await user.click(screen.getByRole("button", { name: "建议从哪里来" }));
    expect(screen.getByTestId("suggestions-explain")).toHaveTextContent("只逐字比较，不调用 AI");
    expect(screen.getByTestId("suggestions-explain")).toHaveTextContent(
      "加入或忽略后可以立即撤销。离开词典页后，加入词典不能再撤销，忽略的写法可以在「已忽略」中取消忽略。",
    );
    expect(screen.getByTestId("suggestions-footer")).toHaveTextContent(
      "最近 5 条记录 · 4 条经过 AI 润色",
    );
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "建议从哪里来" })).toHaveFocus();
    suggestions.focus();
    await user.keyboard("{Home}");
    expect(entries).toHaveFocus();
    await user.keyboard("{End}");
    expect(suggestions).toHaveFocus();
    // 添加词条 (and Ctrl N) goes back to the entries.
    await user.click(screen.getByRole("button", { name: /添加词条/ }));
    expect(entries).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("add-row")).toBeInTheDocument();
  });

  it("regression: 学习建议 takes the page's whole width above the shared trial", async () => {
    // The real app at its default 1152 × 720 window (2026-10-30): beside the test panel the pair
    // column was cut to 「维… → Vol…」 and its header ran into 次数.
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning() });
    await user.type(await screen.findByLabelText("识别文本"), "又是非书");
    await openSuggestions(user, /^学习建议（1）$/);
    const page = screen.getByTestId("page-dictionary");
    const trial = within(page).getByRole("region", { name: "试运行" });
    expect(within(trial).getByLabelText("识别文本")).toHaveValue("又是非书");
    expect(trial.closest(".vocab-list")).toBeNull();
    expect(suggestionTable().closest(".vocab-list")).toBeInTheDocument();
    expect(suggestionTable().compareDocumentPosition(trial)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(fixedSizeOffenders(page)).toEqual([]);
    const header = within(suggestionTable()).getByRole("columnheader", {
      name: "识别结果 → 正确写法",
    });
    expect(header.style.minWidth).toBe("160px");
    await user.click(screen.getByRole("tab", { name: "词条" }));
    expect(screen.getByLabelText("识别文本")).toHaveValue("又是非书");
    expect(within(page).getByRole("region", { name: "试运行" })).toBe(trial);
    expect(
      screen.getByRole("table", { name: "词条表" }).closest(".vocab-list"),
    ).toBeInTheDocument();
  });

  it("加入词典 saves the pair, the row stays in place with 撤销, and 撤销 takes it back even after switching views", async () => {
    const user = userEvent.setup();
    const backend = learning();
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    // Into the entry with that spelling.
    await user.click(screen.getByRole("button", { name: "加入词典：维他命 → Voltip" }));
    await waitFor(() => {
      expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普", "维他命"]);
    });
    expect(within(rowOf("维他命")).getByText("已加入词典")).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "学习建议（2）" })).toBeInTheDocument();
    // A new entry, from the take the pair was first seen in.
    await user.click(screen.getByRole("button", { name: "加入词典：库伯内特斯 → Kubernetes" }));
    await waitFor(() => {
      expect(backend.peek().dictionary.at(-1)).toMatchObject({
        term: "Kubernetes",
        heard_as: ["库伯内特斯"],
        enabled: true,
        source: { kind: "history", history_id: SD },
      });
    });
    expect(await screen.findByRole("tab", { name: "学习建议（1）" })).toBeInTheDocument();
    // The rows stay where they were while the page is open.
    expect(shownPairs().map((r) => r[0])).toEqual([
      "非书→飞书",
      "维他命→Voltip",
      "库伯内特斯→Kubernetes",
    ]);
    // 撤销 still works after a look at the entries.
    await user.click(screen.getByRole("tab", { name: "词条" }));
    expect(
      within(screen.getByRole("table", { name: "词条表" })).getByText("Kubernetes"),
    ).toBeInTheDocument();
    await openSuggestions(user, /^学习建议（1）$/);
    await user.click(screen.getByRole("button", { name: "撤销：维他命 → Voltip" }));
    await waitFor(() => {
      expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普"]);
    });
    expect(
      await within(rowOf("维他命")).findByRole("button", { name: "加入词典：维他命 → Voltip" }),
    ).toBeEnabled();
    expect(await screen.findByRole("tab", { name: "学习建议（2）" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "撤销：库伯内特斯 → Kubernetes" }));
    await waitFor(() => {
      expect(backend.peek().dictionary.map((e) => e.term)).toEqual([
        "Voltip",
        "good idea",
        "fetchUser",
      ]);
    });
    expect(await screen.findByRole("tab", { name: "学习建议（3）" })).toBeInTheDocument();
  });

  it("撤销 that comes too late says why and leaves the entry", async () => {
    const user = userEvent.setup();
    const backend = learning();
    vi.spyOn(backend, "vocabularySuggestionUndo").mockResolvedValueOnce({ kind: "changed" });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    await user.click(screen.getByRole("button", { name: "加入词典：维他命 → Voltip" }));
    await user.click(await screen.findByRole("button", { name: "撤销：维他命 → Voltip" }));
    expect(await screen.findByText("无法撤销：词条已被修改。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "撤销：维他命 → Voltip" })).toBeNull();
    expect(within(rowOf("维他命")).getByText("已加入词典")).toBeInTheDocument();
    expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普", "维他命"]);
  });

  it("忽略 leaves a pair out for good, and 撤销 brings it back", async () => {
    const user = userEvent.setup();
    const backend = learning();
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    await user.click(screen.getByRole("button", { name: "忽略：非书 → 飞书" }));
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored).toMatchObject([
        { heard: "非书", polished: "飞书" },
      ]);
    });
    expect(within(rowOf("非书")).getByText("已忽略")).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "学习建议（2）" })).toBeInTheDocument();
    expect(shownPairs().map((r) => r[0])).toEqual([
      "非书→飞书",
      "维他命→Voltip",
      "库伯内特斯→Kubernetes",
    ]);
    await user.click(screen.getByRole("button", { name: "撤销：非书 → 飞书" }));
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored).toEqual([]);
    });
    expect(
      await within(rowOf("非书")).findByRole("button", { name: "忽略：非书 → 飞书" }),
    ).toBeEnabled();
    expect(await screen.findByRole("tab", { name: "学习建议（3）" })).toBeInTheDocument();
  });

  it("a row's details show the takes it came from and what the entry would change before it is saved", async () => {
    const user = userEvent.setup();
    const backend = learning();
    const backtest = vi.spyOn(backend, "vocabularyBacktest");
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    const details = screen.getByRole("button", { name: "详情：非书 → 飞书" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    await user.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    const box = screen.getByTestId("suggestion-details");
    expect(
      within(within(box).getByRole("list", { name: "识别原文中的例子" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["发到非书群", "又是非书"]);
    for (const lit of within(
      within(box).getByRole("list", { name: "识别原文中的例子" }),
    ).getAllByText("非书"))
      expect(lit).toHaveClass("bg-mark");
    // 非 → 飞 is offered with its neighbour (§16.10): two characters, so 「这个非常好」 is not
    // changed and there is no warning about a one-character spelling.
    expect(box).toHaveTextContent("将新建词条「飞书」，可能被听成「非书」。");
    expect(box).not.toHaveTextContent("容易误改");
    // The backtest the history page's card runs, over the recent takes, none left out.
    expect(
      await within(box).findByText("加入后，最近 5 条记录中有 2 条会被改动。"),
    ).toBeInTheDocument();
    expect(within(box).queryByText(/可能是正确用法/)).toBeNull();
    expect(backtest).toHaveBeenLastCalledWith({
      draft: {
        kind: "dictionary",
        id: null,
        entry: { term: "飞书", heard_as: ["非书"], enabled: true },
      },
    });
    // One row's details at a time; this one merges into the entry with that spelling.
    await user.click(screen.getByRole("button", { name: "详情：维他命 → Voltip" }));
    expect(details).toHaveAttribute("aria-expanded", "false");
    const other = screen.getByTestId("suggestion-details");
    expect(other).toHaveTextContent("将把「维他命」加入词条「Voltip」的误识别写法（现有 1 个）。");
    expect(
      await within(other).findByText("加入后，最近 5 条记录中有 1 条会被改动。"),
    ).toBeInTheDocument();
    expect(other).not.toHaveTextContent("容易误改");
    await user.click(screen.getByRole("button", { name: "详情：维他命 → Voltip" }));
    expect(screen.queryByTestId("suggestion-details")).toBeNull();
  });

  it("a pair the dictionary or a rule refuses says why and leads to what is in the way", async () => {
    const user = userEvent.setup();
    const back: ReplacementRule = {
      id: BACK,
      name: "改回去",
      kind: "literal",
      pattern: "Kubernetes",
      replacement: "库伯内特斯",
      case_sensitive: true,
      enabled: true,
      created_at_ms: NOW,
      updated_at_ms: NOW,
      source: { kind: "manual" },
      pending: false,
    };
    const backend = learning({
      dictionary: [...dictionary(), entry(FEI, "飞书", [], { enabled: false })],
      rules: [back],
    });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    await user.click(screen.getByRole("button", { name: "加入词典：非书 → 飞书" }));
    expect(await screen.findByText("词条「飞书」已停用，启用后才能加入。")).toBeInTheDocument();
    expect(backend.peek().dictionary.find((e) => e.id === FEI)?.heard_as).toEqual([]);
    // The row keeps its buttons: 忽略 is still a way out.
    expect(within(rowOf("非书")).getByRole("button", { name: "忽略：非书 → 飞书" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "查看词条" }));
    expect(screen.getByRole("tab", { name: "词条" })).toHaveAttribute("aria-selected", "true");
    const table = screen.getByRole("table", { name: "词条表" });
    const selected = within(table)
      .getAllByRole("row")
      .find((r) => r.getAttribute("aria-selected") === "true");
    expect(selected).toHaveTextContent("飞");
    await openSuggestions(user, /^学习建议（3）$/);
    await user.click(screen.getByRole("button", { name: "加入词典：库伯内特斯 → Kubernetes" }));
    expect(
      await screen.findByText(
        "替换规则「改回去」会把「Kubernetes」改成「库伯内特斯」，加入词典后也不会生效。",
      ),
    ).toBeInTheDocument();
    expect(backend.peek().dictionary.map((e) => e.term)).not.toContain("Kubernetes");
    await user.click(screen.getByRole("button", { name: "打开替换规则" }));
    expect(await screen.findByTestId("page-rules")).toBeInTheDocument();
  });

  it("regression: a failed answer, a failed action or a failed backtest is reported and not swallowed", async () => {
    const user = userEvent.setup();
    const backend = learning();
    const answers = vi
      .spyOn(backend, "vocabularySuggestions")
      .mockRejectedValue(new Error("core down"));
    vi.spyOn(backend, "vocabularySuggestionAccept").mockRejectedValueOnce(new Error("not now"));
    vi.spyOn(backend, "vocabularyBacktest").mockRejectedValue(new Error("busy"));
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议$/);
    expect(await screen.findByText("无法读取学习建议：core down")).toBeInTheDocument();
    // The next change asks again.
    answers.mockRestore();
    await act(async () => {
      await backend.invoke("vocabulary_suggestion_ignore", { heard: "无", polished: "关" });
    });
    await user.click(await screen.findByRole("button", { name: "加入词典：非书 → 飞书" }));
    expect(await screen.findByText("操作失败：not now")).toBeInTheDocument();
    expect(
      within(rowOf("非书")).getByRole("button", { name: "加入词典：非书 → 飞书" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "详情：非书 → 飞书" }));
    expect(await screen.findByText("无法计算影响范围：busy")).toBeInTheDocument();
  });

  it("with history recording off, 学习建议 says it needs the history and leads to its setting", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/dictionary",
      backend: learning({ settings: { history: { enabled: false, keep: 2000 } } }),
    });
    await openSuggestions(user, /^学习建议$/);
    // The tab is there before the core answers `vocabulary_suggestions`.
    expect(await screen.findByText("需要开启历史记录")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "学习建议" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "打开隐私设置" }));
    expect(await screen.findByTestId("settings-content")).toHaveAttribute("data-section", "data");
  });

  it("without polished takes, 学习建议 says the clean-up is what it learns from", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/dictionary",
      backend: learning({ history: [take(SA, AT - HOUR, "发到非书群", "发到非书群", false)] }),
    });
    await openSuggestions(user, /^学习建议$/);
    expect(
      await screen.findByText("最近的记录里没有经过 AI 润色或你改正过的听写"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "学习建议" })).toBeNull();
  });

  it("when the dictionary already corrects everything polished, 学习建议 says there is nothing new", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/dictionary",
      backend: learning({
        dictionary: [entry(VOLTIP, "Voltip", ["沃提普", "维他命"])],
        history: [take(SC, AT - HOUR, "用维他命测了一下", "用 Voltip 测了一下。")],
      }),
    });
    await openSuggestions(user, /^学习建议$/);
    expect(await screen.findByText("暂无学习建议")).toBeInTheDocument();
    expect(
      screen.getByText("最近 1 条经过 AI 润色的记录里，没有新的写法可以加入词典。"),
    ).toBeInTheDocument();
  });

  it("regression: with only corrected takes and nothing new, 学习建议 names the corrections, not 0 polished takes", async () => {
    // Goal review of PR #260 (2026-11-18): the empty state counted the polished takes only and read
    // 「最近 0 条经过 AI 润色的记录里」 although the takes it compared were the user's corrections.
    const user = userEvent.setup();
    renderApp({
      path: "/dictionary",
      backend: learning({
        dictionary: [entry(VOLTIP, "Qwen 4", ["Quinn for"])],
        history: [
          {
            ...take(
              SC,
              AT - HOUR,
              "我在用 Quinn for max 做测试",
              "我在用 Quinn for max 做测试",
              false,
            ),
            corrected: { text: "我在用 Qwen 4 max 做测试", at_ms: AT - HOUR, via: "selection" },
          },
        ],
      }),
    });
    await openSuggestions(user, /^学习建议$/);
    expect(await screen.findByText("暂无学习建议")).toBeInTheDocument();
    expect(
      screen.getByText("最近 1 条有你修改的记录里，没有新的写法可以加入词典。"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/最近 0 条经过 AI 润色/)).toBeNull();
  });

  it("忽略 puts the pair on 已忽略（n） with when it was ignored, and 取消忽略 there makes it a suggestion again", async () => {
    const user = userEvent.setup();
    const backend = learning({ now: () => Date.now() });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user);
    await showAll(user);
    await screen.findByRole("table", { name: "学习建议" });
    expect(screen.queryByRole("table", { name: "已忽略" })).toBeNull();

    await user.click(within(rowOf("非书")).getByRole("button", { name: "忽略：非书 → 飞书" }));
    const ignored = await screen.findByRole("table", { name: "已忽略" });
    expect(screen.getByRole("tabpanel", { name: /^学习建议/ })).toContainElement(ignored);
    expect(screen.getByText("已忽略（1）")).toBeInTheDocument();
    expect(ignoredRows()).toEqual([["非书→飞书", "刚刚"]]);
    expect(within(rowOf("非书")).getByRole("button", { name: "撤销：非书 → 飞书" })).toBeEnabled();

    await user.click(within(ignored).getByRole("button", { name: "取消忽略：非书 → 飞书" }));
    await waitFor(() => {
      expect(screen.queryByRole("table", { name: "已忽略" })).toBeNull();
    });
    expect(backend.peek().vocabulary_ignored).toEqual([]);
    // The row offers 加入词典 and 忽略 again, not a 撤销 that has nothing left to undo.
    expect(
      await within(rowOf("非书")).findByRole("button", { name: "加入词典：非书 → 飞书" }),
    ).toBeEnabled();
    expect(within(rowOf("非书")).queryByRole("button", { name: "撤销：非书 → 飞书" })).toBeNull();
    expect(shownPairs().map((p) => p[0])).toEqual([
      "非书→飞书",
      "维他命→Voltip",
      "库伯内特斯→Kubernetes",
    ]);
  });

  it("pairs ignored earlier are listed newest first, five until 显示全部, and stay out of the suggestions", async () => {
    const user = userEvent.setup();
    const pairs = [
      { heard: "非", polished: "飞", at_ms: AT - 50 * HOUR },
      ...[1, 2, 3, 4, 5, 6].map((i) => ({
        heard: `听成${i}`,
        polished: `写成${i}`,
        at_ms: AT - (7 - i) * HOUR,
      })),
    ];
    renderApp({ path: "/dictionary", backend: learning({ vocabularyIgnored: pairs }) });
    await openSuggestions(user, /^学习建议$/);
    await showAll(user);
    expect(screen.getByRole("tab", { name: "学习建议（2）" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(shownPairs().map((p) => p[0])).toEqual(["维他命→Voltip", "库伯内特斯→Kubernetes"]);
    expect(screen.getByText("已忽略（7）")).toBeInTheDocument();
    const five = [
      ["听成6→写成6", "1 小时前"],
      ["听成5→写成5", "2 小时前"],
      ["听成4→写成4", "3 小时前"],
      ["听成3→写成3", "4 小时前"],
      ["听成2→写成2", "5 小时前"],
    ];
    expect(ignoredRows()).toEqual(five);
    const all = screen.getByRole("button", { name: "显示全部（7）" });
    expect(all).toHaveAttribute("aria-expanded", "false");
    await user.click(all);
    // Ignored before the widening: listed as it was ignored, and it still hides 非书 → 飞书.
    expect(ignoredRows()).toEqual([...five, ["听成1→写成1", "6 小时前"], ["非→飞", "2 天前"]]);
    const less = screen.getByRole("button", { name: "收起" });
    expect(less).toHaveAttribute("aria-expanded", "true");
    await user.click(less);
    expect(ignoredRows()).toEqual(five);
  });

  it("a 取消忽略 that fails says why and leaves the pair on 已忽略", async () => {
    const user = userEvent.setup();
    const backend = learning({
      vocabularyIgnored: [{ heard: "非", polished: "飞", at_ms: AT - HOUR }],
    });
    const invoke = backend.invoke.bind(backend);
    vi.spyOn(backend, "invoke").mockImplementation(async (name, ...args) => {
      if (name === "vocabulary_suggestion_unignore") throw new Error("disk full");
      await invoke(name, ...args);
    });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user);
    const ignored = await screen.findByRole("table", { name: "已忽略" });
    await user.click(within(ignored).getByRole("button", { name: "取消忽略：非 → 飞" }));
    expect(await within(ignored).findByRole("status")).toHaveTextContent("无法取消忽略：disk full");
    expect(ignoredRows()).toEqual([["非→飞", "1 小时前"]]);
    expect(within(ignored).getByRole("button", { name: "取消忽略：非 → 飞" })).toBeEnabled();
    expect(backend.peek().vocabulary_ignored).toHaveLength(1);
  });

  it("the English view reads the same", async () => {
    const user = userEvent.setup();
    const backend = learning({
      vocabularyIgnored: [{ heard: "集成", polished: "继承", at_ms: AT - HOUR }],
    });
    renderApp({ path: "/dictionary", backend, systemLanguage: "en-US" });
    await user.click(await screen.findByRole("tab", { name: "Suggestions (1)" }));
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(screen.getByRole("tab", { name: "Suggestions (3)" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Suggestions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add to dictionary: 非书 → 飞书" })).toBeEnabled();
    expect(screen.getByTestId("suggestions-footer")).toHaveTextContent(
      "Last 5 entries · 4 polished",
    );
    await user.click(screen.getByRole("button", { name: "Where suggestions come from" }));
    expect(screen.getByTestId("suggestions-explain")).toHaveTextContent(
      "Once you leave the dictionary page, adding can no longer be undone; ignored pairs can be brought back from Ignored.",
    );
    expect(screen.getByText("Ignored (1)")).toBeInTheDocument();
    expect(ignoredRows("Ignored")).toEqual([["集成→继承", "1 hour ago"]]);
    expect(screen.getByRole("button", { name: "Stop ignoring: 集成 → 继承" })).toBeEnabled();
  });

  /** The notices over the list: what each batch did, newest first. */
  function notices(): string[] {
    return screen.queryAllByTestId("suggestions-batch").map((n) => n.textContent ?? "");
  }

  it("lists the suggestions seen twice or more until 全部; the tab and the footer say what is shown and what is hidden", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning() });
    await openSuggestions(user, /^学习建议（1）$/);
    const filter = screen.getByRole("radiogroup", { name: "显示范围" });
    expect(within(filter).getByRole("radio", { name: "推荐" })).toBeChecked();
    expect(shownPairs().map((p) => p[0])).toEqual(["非书→飞书"]);
    const footer = screen.getByTestId("suggestions-footer");
    expect(footer).toHaveTextContent("显示 1 组 · 隐藏 2 组只出现 1 次的建议");
    await showAll(user);
    expect(within(filter).getByRole("radio", { name: "全部" })).toBeChecked();
    expect(screen.getByRole("tab", { name: "学习建议（3）" })).toBeInTheDocument();
    expect(shownPairs()).toHaveLength(3);
    expect(footer).toHaveTextContent("显示 3 组");
    expect(footer).not.toHaveTextContent("隐藏");
    await user.click(within(filter).getByRole("radio", { name: "推荐" }));
    expect(shownPairs().map((p) => p[0])).toEqual(["非书→飞书"]);
    expect(screen.getByRole("tab", { name: "学习建议（1）" })).toBeInTheDocument();
  });

  it("with no suggestion seen twice, the list says how many were seen once and offers them all", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/dictionary",
      backend: learning({ history: takes().filter((t) => t.id !== SB) }),
    });
    await openSuggestions(user, /^学习建议$/);
    expect(await screen.findByText("没有推荐的建议")).toBeInTheDocument();
    expect(screen.getByText("另有 3 组只出现 1 次。")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "学习建议" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "显示全部" }));
    expect(shownPairs()).toHaveLength(3);
    expect(screen.getByRole("radio", { name: "全部" })).toBeChecked();
    expect(screen.getByRole("tab", { name: "学习建议（3）" })).toBeInTheDocument();
  });

  it("rows are checked one by one or all at once, also from the keyboard, and 全选 covers the rows shown", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning() });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    const all = within(suggestionTable()).getByRole("checkbox", { name: "全选" });
    expect(all).not.toBeChecked();
    expect(screen.queryByText(/^已选/)).toBeNull();
    // Tab reaches a row's box and Space checks it.
    const fei = within(rowOf("非书")).getByRole("checkbox", { name: "选择：非书 → 飞书" });
    fei.focus();
    await user.keyboard(" ");
    expect(fei).toBeChecked();
    expect(screen.getByText("已选 1 组")).toBeInTheDocument();
    expect(all).toBePartiallyChecked();
    await user.click(all);
    expect(
      within(suggestionTable())
        .getAllByRole("checkbox", { name: /^选择：/ })
        .every((box) => (box as HTMLInputElement).checked),
    ).toBe(true);
    expect(screen.getByText("已选 3 组")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "将所选的 3 组加入词典" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "忽略所选的 3 组" })).toBeEnabled();
    // Rows the filter hides are no longer selected.
    await user.click(screen.getByRole("radio", { name: "推荐" }));
    expect(screen.getByText("已选 1 组")).toBeInTheDocument();
    expect(all).toBeChecked();
    await user.click(all);
    expect(screen.queryByText(/^已选/)).toBeNull();
    await showAll(user);
    await user.click(
      within(rowOf("维他命")).getByRole("checkbox", { name: "选择：维他命 → Voltip" }),
    );
    await user.click(screen.getByRole("button", { name: "取消选择" }));
    expect(screen.queryByText(/^已选/)).toBeNull();
    expect(
      within(suggestionTable()).getByRole("checkbox", { name: "选择：维他命 → Voltip" }),
    ).not.toBeChecked();
  });

  it("加入词典 for the checked rows adds them in one go, says which could not be added and why, and 撤销 takes the whole batch back", async () => {
    const user = userEvent.setup();
    const back: ReplacementRule = {
      id: BACK,
      name: "改回去",
      kind: "literal",
      pattern: "Kubernetes",
      replacement: "库伯内特斯",
      case_sensitive: true,
      enabled: true,
      created_at_ms: NOW,
      updated_at_ms: NOW,
      source: { kind: "manual" },
      pending: false,
    };
    const backend = learning({ rules: [back] });
    const batch = vi.spyOn(backend, "vocabularySuggestionsAccept");
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await showAll(user);
    await user.click(within(suggestionTable()).getByRole("checkbox", { name: "全选" }));
    // The preview says which two will be added, and sends the original ordered picks atomically.
    const apply = screen.getByRole("button", { name: "加入 2 组建议" });
    expect(apply).toBeEnabled();
    await user.click(apply);
    await waitFor(() => {
      expect(backend.peek().dictionary.map((e) => [e.term, e.heard_as])).toEqual([
        ["Voltip", ["沃提普", "维他命"]],
        ["good idea", ["谷歌IDR"]],
        ["fetchUser", ["fetch user"]],
        ["飞书", ["非书"]],
      ]);
    });
    // In the order the list shows them, each with the take of its first example.
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith([
      { heard: "非书", polished: "飞书", history_id: SA },
      { heard: "维他命", polished: "Voltip", history_id: SC },
      { heard: "库伯内特斯", polished: "Kubernetes", history_id: SD },
    ]);
    expect(within(rowOf("非书")).getByText("已加入词典")).toBeInTheDocument();
    expect(within(rowOf("维他命")).getByText("已加入词典")).toBeInTheDocument();
    // A row of a batch has no 撤销 of its own: the batch's is over the list.
    expect(screen.queryByRole("button", { name: "撤销：非书 → 飞书" })).toBeNull();
    expect(
      screen.getByText(
        "替换规则「改回去」会把「Kubernetes」改成「库伯内特斯」，加入词典后也不会生效。",
      ),
    ).toBeInTheDocument();
    expect(notices()).toEqual(["已将 2 组加入词典，1 组无法加入，原因见对应的行。撤销"]);
    expect(screen.queryByText(/^已选/)).toBeNull();
    expect(await screen.findByRole("tab", { name: "学习建议（1）" })).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "撤销：已将 2 组加入词典，1 组无法加入，原因见对应的行。",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().dictionary).toEqual(dictionary());
    });
    expect(notices()).toEqual([]);
    expect(
      await within(rowOf("非书")).findByRole("button", { name: "加入词典：非书 → 飞书" }),
    ).toBeEnabled();
    expect(
      within(rowOf("维他命")).getByRole("button", { name: "加入词典：维他命 → Voltip" }),
    ).toBeEnabled();
    expect(await screen.findByRole("tab", { name: "学习建议（3）" })).toBeInTheDocument();
  });

  it("a batch nothing could go in from says so, and a 撤销 that comes too late says why and keeps the entries", async () => {
    const user = userEvent.setup();
    const backend = learning({
      dictionary: [...dictionary(), entry(FEI, "飞书", [], { enabled: false })],
    });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await user.click(within(rowOf("非书")).getByRole("checkbox", { name: "选择：非书 → 飞书" }));
    // Known conflicts disable the action before a round trip. Also exercise the same
    // refusal arriving *after* preview when the core is newer than the currently shown data.
    const accept = vi.spyOn(backend, "vocabularySuggestionsAccept");
    expect(screen.getByRole("button", { name: "暂时无法加入" })).toBeDisabled();
    expect(await screen.findByText("词条「飞书」已停用，启用后才能加入。")).toBeInTheDocument();
    expect(accept).not.toHaveBeenCalled();
    await act(() =>
      backend.invoke("dictionary_update", {
        id: FEI,
        entry: { term: "飞书", heard_as: [], enabled: true },
      }),
    );
    accept.mockResolvedValueOnce({
      items: [
        {
          kind: "refused",
          refusal: { kind: "entry", entry_id: FEI, term: "飞书", clash: "disabled" },
        },
      ],
      undo: null,
    });
    await user.click(await screen.findByRole("button", { name: "将所选的 1 组加入词典" }));
    expect(accept).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("词条「飞书」已停用，启用后才能加入。")).toBeInTheDocument();
    expect(notices()).toEqual(["所选的 1 组都无法加入词典，原因见对应的行。"]);
    expect(screen.queryByRole("button", { name: /^撤销：所选的/ })).toBeNull();

    vi.spyOn(backend, "vocabularySuggestionsUndo").mockResolvedValueOnce({
      kind: "changed",
      term: "Voltip",
    });
    await showAll(user);
    await user.click(
      within(rowOf("维他命")).getByRole("checkbox", { name: "选择：维他命 → Voltip" }),
    );
    await user.click(screen.getByRole("button", { name: "将所选的 1 组加入词典" }));
    await user.click(await screen.findByRole("button", { name: "撤销：已将 1 组加入词典。" }));
    expect(await screen.findByText("无法撤销：词条「Voltip」已被修改。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "撤销：已将 1 组加入词典。" })).toBeNull();
    expect(within(rowOf("维他命")).getByText("已加入词典")).toBeInTheDocument();
    expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普", "维他命"]);
  });

  it("忽略 for the checked rows and 全部忽略 for the rows shown put them on 已忽略, and 撤销 takes each batch back", async () => {
    const user = userEvent.setup();
    const backend = learning({ now: () => Date.now() });
    const ignore = vi.spyOn(backend, "vocabularySuggestionsIgnore");
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    expect(screen.getByRole("button", { name: "全部忽略（1）" })).toBeEnabled();
    await showAll(user);
    await user.click(
      within(rowOf("维他命")).getByRole("checkbox", { name: "选择：维他命 → Voltip" }),
    );
    await user.click(screen.getByRole("button", { name: "忽略所选的 1 组" }));
    expect(await within(rowOf("维他命")).findByText("已忽略")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "撤销：维他命 → Voltip" })).toBeNull();
    expect(ignoredRows()).toEqual([["维他命→Voltip", "刚刚"]]);
    // 全部忽略 takes the rows the list shows and has not decided yet, from the keyboard too.
    const rest = screen.getByRole("button", { name: "全部忽略（2）" });
    rest.focus();
    await user.keyboard("{Enter}");
    const confirm = await screen.findByRole("dialog", { name: "忽略这 2 组建议？" });
    expect(within(confirm).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(ignore).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(rest).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(
      within(await screen.findByRole("dialog", { name: "忽略这 2 组建议？" })).getByRole("button", {
        name: "忽略",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored.map((p) => p.heard)).toEqual([
        "维他命",
        "非书",
        "库伯内特斯",
      ]);
    });
    expect(ignore).toHaveBeenLastCalledWith([
      { heard: "非书", polished: "飞书" },
      { heard: "库伯内特斯", polished: "Kubernetes" },
    ]);
    expect(notices()).toEqual(["已忽略 2 组。撤销", "已忽略 1 组。撤销"]);
    expect(screen.queryByRole("button", { name: /^全部忽略/ })).toBeNull();
    expect(await screen.findByRole("tab", { name: "学习建议" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "撤销：已忽略 2 组。" }));
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored.map((p) => p.heard)).toEqual(["维他命"]);
    });
    expect(notices()).toEqual(["已忽略 1 组。撤销"]);
    expect(
      await within(rowOf("非书")).findByRole("button", { name: "忽略：非书 → 飞书" }),
    ).toBeEnabled();
    expect(within(rowOf("维他命")).getByText("已忽略")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "撤销：已忽略 1 组。" }));
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored).toEqual([]);
    });
    expect(notices()).toEqual([]);
    expect(
      await within(rowOf("维他命")).findByRole("button", { name: "忽略：维他命 → Voltip" }),
    ).toBeEnabled();

    // In the default view, 全部忽略 leaves the rows the filter hides alone.
    await user.click(screen.getByRole("radio", { name: "推荐" }));
    await user.click(screen.getByRole("button", { name: "全部忽略（1）" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "忽略这 1 组建议？" })).getByRole("button", {
        name: "忽略",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().vocabulary_ignored.map((p) => p.heard)).toEqual(["非书"]);
    });
  });

  it("取消忽略 on 已忽略 takes a row of a batch back, and the batch's notice goes with its last row", async () => {
    const user = userEvent.setup();
    const backend = learning({ now: () => Date.now() });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await user.click(screen.getByRole("button", { name: "全部忽略（1）" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "忽略这 1 组建议？" })).getByRole("button", {
        name: "忽略",
      }),
    );
    const ignored = await screen.findByRole("table", { name: "已忽略" });
    expect(notices()).toEqual(["已忽略 1 组。撤销"]);
    await user.click(within(ignored).getByRole("button", { name: "取消忽略：非书 → 飞书" }));
    expect(
      await within(rowOf("非书")).findByRole("button", { name: "忽略：非书 → 飞书" }),
    ).toBeEnabled();
    expect(notices()).toEqual([]);
  });

  it("a batch that fails says why, and its rows can be tried again", async () => {
    const user = userEvent.setup();
    const backend = learning();
    vi.spyOn(backend, "vocabularySuggestionsAccept").mockRejectedValueOnce(new Error("not now"));
    vi.spyOn(backend, "vocabularySuggestionsIgnore").mockResolvedValueOnce({
      kind: "failed",
      message: "disk full",
    });
    renderApp({ path: "/dictionary", backend });
    await openSuggestions(user, /^学习建议（1）$/);
    await user.click(within(rowOf("非书")).getByRole("checkbox", { name: "选择：非书 → 飞书" }));
    await user.click(screen.getByRole("button", { name: "将所选的 1 组加入词典" }));
    expect(await screen.findByText("操作失败：not now")).toBeInTheDocument();
    expect(
      within(rowOf("非书")).getByRole("button", { name: "加入词典：非书 → 飞书" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "全部忽略（1）" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "忽略这 1 组建议？" })).getByRole("button", {
        name: "忽略",
      }),
    );
    expect(await screen.findByText("操作失败：disk full")).toBeInTheDocument();
    expect(within(rowOf("非书")).getByRole("button", { name: "忽略：非书 → 飞书" })).toBeEnabled();
    expect(backend.peek().dictionary).toEqual(dictionary());
    expect(backend.peek().vocabulary_ignored).toEqual([]);
  });

  it("the batches read the same in English", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/dictionary", backend: learning(), systemLanguage: "en-US" });
    await user.click(await screen.findByRole("tab", { name: "Suggestions (1)" }));
    expect(screen.getByRole("radio", { name: "Suggested" })).toBeChecked();
    expect(screen.getByTestId("suggestions-footer")).toHaveTextContent(
      "Showing 1 pair · 2 pairs seen once are hidden",
    );
    await user.click(screen.getByRole("radio", { name: "All" }));
    const table = screen.getByRole("table", { name: "Suggestions" });
    await user.click(within(table).getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Add the 3 selected pairs to the dictionary" }),
    );
    expect(await screen.findByText("Added 3 pairs to the dictionary.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Undo: Added 3 pairs to the dictionary." }),
    ).toBeEnabled();
  });
});

describe("Dictionary profiles", () => {
  it("regression: switches a complete, independent dictionary in one click and previews only that one", async () => {
    // Windows 0.3.3 feedback 06a34883. One spelling may point to different answers across profiles.
    const user = userEvent.setup();
    const backend = seeded();
    renderApp({ path: "/dictionary", backend });
    await user.click(await screen.findByRole("button", { name: "新建词典" }));
    const name = await screen.findByRole("textbox", { name: "词典名称" });
    await user.type(name, "内容制作");
    await user.click(screen.getByRole("button", { name: "创建并启用" }));
    expect(await screen.findByRole("radio", { name: "内容制作" })).toBeChecked();
    expect(backend.peek().dictionary).toHaveLength(0);
    const scope = backend.peek().dictionary_profiles?.target;
    await act(() =>
      backend.dictionaryManage(scope ?? null, {
        kind: "add",
        entry: { term: "维他命", heard_as: ["沃提普"], enabled: true },
      }),
    );
    const input = screen.getByRole("textbox", { name: "识别文本" });
    await user.type(input, "沃提普");
    await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("维他命"));
    await user.click(screen.getByRole("radio", { name: "个人词典" }));
    await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("Voltip"));
    expect(backend.peek().dictionary[0]?.id).toBe(VOLTIP);
    expect(backend.peek().dictionary.map((d) => d.term)).not.toContain("维他命");
    await expect(
      backend.dictionaryManage(scope ?? null, { kind: "remove", id: VOLTIP }),
    ).rejects.toThrow("profile_stale");
  });
});

it("copies entries with independent ids, validates renamed books and deletes only with a replacement", async () => {
  const user = userEvent.setup();
  const backend = seeded();
  renderApp({ path: "/dictionary", backend });
  const openMenu = async (name: string) => {
    await user.click(await screen.findByRole("button", { name: "管理当前词典" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  await openMenu("复制词典");
  const name = await screen.findByRole("textbox", { name: "词典名称" });
  await user.clear(name);
  await user.type(name, "个人词典");
  expect(screen.getByRole("button", { name: "复制并启用" })).toBeDisabled();
  await user.clear(name);
  await user.type(name, "客户 A");
  await user.click(screen.getByRole("button", { name: "复制并启用" }));
  expect(await screen.findByRole("radio", { name: "客户 A" })).toBeChecked();
  expect(backend.peek().dictionary.map((d) => d.term)).toEqual(dictionary().map((d) => d.term));
  expect(backend.peek().dictionary[0]?.id).not.toBe(VOLTIP);
  await user.click(screen.getByRole("switch", { name: "启用 Voltip" }));
  expect(backend.peek().dictionary[0]?.enabled).toBe(false);
  await openMenu("重命名词典");
  const rename = screen.getByRole("textbox", { name: "词典名称" });
  await user.clear(rename);
  await user.type(rename, "品牌设计");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("radio", { name: "品牌设计" })).toBeChecked();
  await openMenu("删除词典");
  const dialog = await screen.findByRole("dialog", { name: "删除「品牌设计」？" });
  expect(within(dialog).getByText("删除后使用")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "删除词典" }));
  await waitFor(() => expect(backend.peek().dictionary_profiles?.profiles).toHaveLength(1));
  expect(backend.peek().dictionary[0]).toMatchObject({ id: VOLTIP, enabled: true });
});

it("identifies the profile of a running take and keeps the editor from changing books", async () => {
  const backend = seeded();
  const user = userEvent.setup();
  renderApp({ path: "/dictionary", backend });
  await act(async () => {
    await backend.dictionaryManage(null, { kind: "create", name: "采访" });
    backend.publish({
      type: "dictation",
      ...backend.peek().dictation,
      session: 12,
      phase: { phase: "listening", started_at: NOW, ready: true, locked: false },
    });
  });
  await user.click(await screen.findByRole("radio", { name: "个人词典" }));
  expect(await screen.findByText(/本次仍用「采访」/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "编辑 Voltip" }));
  expect(screen.getByRole("radio", { name: "采访" })).toBeDisabled();
});
