import { type DictionaryEntry, type HistoryEntry, type ReplacementRule } from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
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
const GIT = "00000000-0000-4000-9000-000000000001";
const PR = "00000000-0000-4000-9000-000000000002";
const OFF = "00000000-0000-4000-9000-000000000003";

function rule(
  id: string,
  name: string,
  pattern: string,
  replacement: string,
  extra: Partial<ReplacementRule> = {},
) {
  return {
    id,
    name,
    kind: "literal" as const,
    pattern,
    replacement,
    case_sensitive: true,
    enabled: true,
    created_at_ms: NOW,
    updated_at_ms: NOW,
    source: { kind: "manual" } as ReplacementRule["source"],
    pending: false,
    ...extra,
  };
}

function rules(): ReplacementRule[] {
  return [
    rule(GIT, "git push", "给他push", "git push"),
    rule(PR, "PR 编号", "\\bpr (\\d+)", "PR #$1", { kind: "regex", case_sensitive: false }),
    rule(OFF, "filler", "嗯，", "", { enabled: false }),
  ];
}

function history(): HistoryEntry[] {
  return [
    {
      id: "00000000-0000-4000-8000-0000000000a1",
      at_ms: NOW - 1000,
      raw_text: "给他push 然后看 pr 7",
      text: "git push 然后看 PR #7",
      refined: false,
      asr_model: "Qwen/Qwen3-ASR-1.7B",
      duration_ms: 1000,
      asr_ms: 300,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
      mode: "whole_take",
      kind: "dictation",
      vocabulary: {
        corrections: [],
        rules: [
          { id: GIT, count: 1 },
          { id: PR, count: 1 },
        ],
      },
    },
  ];
}

function seeded(dictionary: DictionaryEntry[] = []) {
  return new MockBackend({
    devices: sampleDevices(1_758_700_000),
    now: () => NOW,
    rules: rules(),
    history: history(),
    dictionary,
  });
}

describe("Rules page", () => {
  it("regression: the R3 table finds replacement text and locks ordering until the search is cleared", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/rules", backend: seeded() });
    const search = await screen.findByLabelText("搜索规则");
    await user.keyboard("{Control>}f{/Control}");
    expect(search).toHaveFocus();
    await user.keyboard("#$1");
    expect(within(screen.getByRole("table", { name: "规则" })).getAllByRole("row")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "上移 PR 编号" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "上移 PR 编号" })).toBeEnabled();
    await user.click(screen.getByRole("radio", { name: "正则表达式" }));
    expect(screen.getByRole("button", { name: "上移 PR 编号" })).toBeDisabled();
  });

  it("regression: the R3 trial switches the active dictionary and does not present obsolete results", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    await backend.dictionaryManage(null, { kind: "create", name: "工作" });
    await backend.dictionaryManage(backend.peek().dictionary_profiles?.target ?? null, {
      kind: "add",
      entry: { term: "给他", heard_as: ["给它"], enabled: true },
    });
    renderApp({ path: "/rules", backend });
    const trial = await screen.findByRole("region", { name: "试运行" });
    const input = within(trial).getByLabelText("识别原文");
    await user.type(input, "给它push{Control>}{Enter}{/Control}");
    expect(await within(trial).findByTestId("dry-run-after")).toHaveTextContent("git push");
    expect(within(trial).getByTestId("dry-run-corrected").querySelector("ins")).toHaveTextContent(
      "给他",
    );
    await user.selectOptions(within(trial).getByRole("combobox", { name: "当前词典" }), "个人词典");
    expect(input).toHaveValue("给它push");
    expect(within(trial).queryByTestId("dry-run-result")).toBeNull();
    await user.click(within(trial).getByRole("button", { name: /^运行/ }));
    expect(await within(trial).findByTestId("dry-run-after")).toHaveTextContent("给它push");
    await user.type(input, "更新");
    expect(within(trial).queryByTestId("dry-run-result")).toBeNull();
    await user.click(within(trial).getByRole("button", { name: "查看词典" }));
    expect(await screen.findByTestId("page-dictionary")).toBeInTheDocument();
  });

  it("regression: an R3 rule edit keeps the selected book until the draft is saved or cancelled", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    await backend.dictionaryManage(null, { kind: "create", name: "来宾" });
    renderApp({ path: "/rules", backend });
    const picker = await screen.findByRole("combobox", { name: "当前词典" });
    await user.click(screen.getByRole("button", { name: "编辑 PR 编号" }));
    expect(picker).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(picker).toBeEnabled();
    expect(picker).toHaveDisplayValue("来宾");
  });

  it("regression: rules is fluid (no fixed-width panels)", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/rules", backend: seeded() });
    const page = await screen.findByTestId("page-rules");
    expect(page).toHaveClass("mx-auto", "w-full", "max-w-(--desktop-page-width)", "p-6");
    // Allow-list: none (the search Input keeps a spacing width).
    expect(fixedSizeOffenders(page)).toEqual([]);
    // R3 replaces the former two-panel breakpoint with a full-width table above three stages.
    const table = await within(page).findByRole("table", { name: "规则" });
    const trial = within(page).getByRole("region", { name: "试运行" });
    expect(table.closest(".vocab-scroll")).toBeInTheDocument();
    expect(trial.closest(".vocab-scroll")).toBeNull();
    expect(table.compareDocumentPosition(trial)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(trial.querySelectorAll(".vocab-stage")).toHaveLength(3);
    // A rule's name, its pattern and its replacement keep a readable width.
    for (const [name, width] of [
      ["名称", "96px"],
      ["匹配", "96px"],
      ["替换", "72px"],
    ] as const)
      expect(screen.getByRole("columnheader", { name }).style.minWidth).toBe(width);
    await user.click(screen.getByRole("button", { name: /新建规则/ }));
    await user.click(screen.getByRole("button", { name: /运行/ }));
    expect(fixedSizeOffenders(page)).toEqual([]);
    expect(page.textContent).not.toMatch(/bridge|Bridge|MCP/);
  });

  it("regression: the rules page renders the core rules in execution order with hits and no sample data or deferred controls", async () => {
    renderApp({ path: "/rules", backend: seeded() });
    expect(await screen.findByRole("heading", { name: "规则", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("3 条")).toBeInTheDocument();
    expect(screen.getByText("2 条启用")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "规则" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((r) => [...within(r).getAllByRole("cell")].slice(0, 6).map((c) => c.textContent)),
    ).toEqual([
      ["1", "git push", "普通文字", "给他push", "git push", "1"],
      ["2", "PR 编号", "正则表达式", "\\bpr (\\d+)Aa", "PR #$1", "1"],
      ["3", "filler", "普通文字", "嗯，", "（删除）", "—"],
    ]);
    expect(screen.getByText("3 / 200 条 · 按此顺序执行")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "更多规则操作" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "导入规则",
      "导出规则",
    ]);
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
    expect(document.body.textContent).not.toMatch(/尚未接入|示例|规则集|timeout_ms|作用域/);
  });

  it("regression: the editor has the core check the draft and saves through rules_add and rules_update while toggles reorder and delete follow the core", async () => {
    const user = userEvent.setup();
    const backend = seeded();
    renderApp({ path: "/rules", backend });
    await screen.findByRole("table", { name: "规则" });
    await user.click(screen.getByRole("button", { name: /新建规则/ }));
    const editor = screen.getByTestId("rule-editor");
    expect(within(editor).getByTestId("draft-status")).toHaveTextContent("名称不能为空");
    await user.type(within(editor).getByLabelText("名称"), "git push");
    expect(within(editor).getByTestId("draft-status")).toHaveTextContent("已有同名规则");
    await user.clear(within(editor).getByLabelText("名称"));
    await user.type(within(editor).getByLabelText("名称"), "ticket");
    await user.click(within(editor).getByRole("radio", { name: "正则表达式" }));
    await user.click(within(editor).getByLabelText("匹配"));
    await user.paste("(ticket");
    // The core compiles the pattern: its refusal is shown and saving is blocked.
    await waitFor(() => {
      expect(within(editor).getByTestId("draft-status")).toHaveTextContent(/正则无法编译/);
    });
    expect(within(editor).getByRole("button", { name: /保存/ })).toBeDisabled();
    await user.clear(within(editor).getByLabelText("匹配"));
    await user.paste("ticket (\\d+)");
    await user.type(within(editor).getByLabelText("替换"), "#$1");
    await waitFor(() => {
      expect(within(editor).getByTestId("draft-status")).toHaveTextContent("✓ 规则有效");
    });
    await user.click(within(editor).getByRole("button", { name: /保存/ }));
    await waitFor(() => {
      expect(backend.peek().rules.at(-1)).toMatchObject({
        name: "ticket",
        kind: "regex",
        pattern: "ticket (\\d+)",
        replacement: "#$1",
        case_sensitive: true,
        enabled: true,
      });
    });
    expect(screen.queryByTestId("rule-editor")).toBeNull();
    // Edit in place, Ctrl S saves.
    await user.click(screen.getByRole("button", { name: "编辑 git push" }));
    const to = within(screen.getByTestId("rule-editor")).getByLabelText("替换");
    await user.clear(to);
    await user.type(to, "git push --force-with-lease");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(backend.peek().rules[0]?.replacement).toBe("git push --force-with-lease");
    });
    // Esc cancels an open editor.
    await user.click(screen.getByRole("button", { name: "编辑 filler" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("rule-editor")).toBeNull();
    // Enable, reorder, delete (with a confirm).
    await user.click(screen.getByRole("switch", { name: "启用 filler" }));
    await waitFor(() => {
      expect(backend.peek().rules.find((r) => r.id === OFF)?.enabled).toBe(true);
    });
    await user.click(screen.getByRole("button", { name: "上移 PR 编号" }));
    await waitFor(() => {
      expect(
        backend
          .peek()
          .rules.map((r) => r.name)
          .slice(0, 2),
      ).toEqual(["PR 编号", "git push"]);
    });
    expect(screen.getByRole("button", { name: "上移 PR 编号" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "删除 filler" }));
    const confirm = screen.getByRole("dialog", { name: "删除规则 filler？" });
    await user.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(backend.peek().rules.map((r) => r.name)).toEqual(["PR 编号", "git push", "ticket"]);
    });
    // Kind filter and search.
    await user.click(screen.getByRole("radio", { name: "普通文字" }));
    expect(within(screen.getByRole("table", { name: "规则" })).getAllByRole("row")).toHaveLength(2);
    await user.type(screen.getByLabelText("搜索规则"), "zzz");
    expect(screen.getByText("没有匹配的规则")).toBeInTheDocument();
  });

  it("regression: the dry run is the core preview of the dictionary and every enabled rule with the last dictation and the draft being edited", async () => {
    const user = userEvent.setup();
    const dictionary: DictionaryEntry[] = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        term: "给他",
        heard_as: ["给它"],
        enabled: true,
        source: { kind: "manual" },
        created_at_ms: NOW,
        updated_at_ms: NOW,
      },
    ];
    renderApp({ path: "/rules", backend: seeded(dictionary) });
    await screen.findByRole("table", { name: "规则" });
    expect(screen.getByText("运行后在这里看到前后差异")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "用最近一次听写" }));
    expect(screen.getByLabelText("识别原文")).toHaveValue("给他push 然后看 pr 7");
    await user.clear(screen.getByLabelText("识别原文"));
    await user.type(
      screen.getByLabelText("识别原文"),
      "嗯，给它push 看 PR 12{Control>}{Enter}{/Control}",
    );
    expect(await screen.findByTestId("dry-run-corrected")).toHaveTextContent(
      "嗯，给他push 看 PR 12",
    );
    expect(screen.getByTestId("dry-run-after")).toHaveTextContent("嗯，git push 看 PR #12");
    expect(screen.getByText("2 条规则命中 · 替换 2 处")).toBeInTheDocument();
    const hits = screen.getByRole("list", { name: "命中的规则" });
    expect(
      within(hits)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["1git push×1", "2PR 编号×1"]);
    // A draft being edited takes part while the switch is on, named as unsaved.
    await user.click(screen.getByRole("button", { name: /新建规则/ }));
    const editor = screen.getByTestId("rule-editor");
    await user.type(within(editor).getByLabelText("名称"), "嗯");
    await user.type(within(editor).getByLabelText("匹配"), "嗯，");
    await waitFor(() => {
      expect(within(editor).getByTestId("draft-status")).toHaveTextContent("✓ 规则有效");
    });
    await user.click(screen.getByRole("button", { name: /^运行/ }));
    await waitFor(() => {
      expect(screen.getByTestId("dry-run-after")).toHaveTextContent(/^git push 看 PR #12$/);
    });
    expect(
      within(screen.getByRole("list", { name: "命中的规则" })).getByText("嗯（未保存）"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "包含正在编辑的规则" }));
    await user.click(screen.getByRole("button", { name: /^运行/ }));
    await waitFor(() => {
      expect(screen.getByTestId("dry-run-after")).toHaveTextContent("嗯，git push 看 PR #12");
    });
    // Nothing to change: the summary says so.
    await user.clear(screen.getByLabelText("识别原文"));
    await user.type(screen.getByLabelText("识别原文"), "无关的句子");
    await user.click(screen.getByRole("button", { name: /^运行/ }));
    expect(await screen.findByText("没有规则命中 · 文本未改变")).toBeInTheDocument();
  });

  it("regression: TOML export shows the core text and import merges or replaces refusing a bad file with its position", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const backend = seeded();
    renderApp({ path: "/rules", backend });
    await screen.findByRole("table", { name: "规则" });
    await user.click(screen.getByRole("button", { name: "更多规则操作" }));
    await user.click(screen.getByRole("menuitem", { name: "导出规则" }));
    const exportDialog = await screen.findByRole("dialog", { name: "导出规则" });
    const text = within(exportDialog).getByTestId("rules-export-text");
    expect(text).toHaveValue(await backend.rulesExport());
    expect((text as HTMLTextAreaElement).value).toContain("pattern = '\\bpr (\\d+)'");
    await user.click(within(exportDialog).getByRole("button", { name: "复制" }));
    expect(writeText).toHaveBeenCalledWith(await backend.rulesExport());
    await user.click(within(exportDialog).getByRole("button", { name: "关闭" }));
    // Import: a bad file is refused whole, with the core's words; the list stays.
    await user.click(screen.getByRole("button", { name: "更多规则操作" }));
    await user.click(screen.getByRole("menuitem", { name: "导入规则" }));
    const importDialog = screen.getByRole("dialog", { name: "导入规则" });
    const area = within(importDialog).getByLabelText("TOML 文本");
    await user.click(area);
    await user.paste('version = 1\n[[rule]]\nname = "x"\npatern = "y"\n');
    await user.click(within(importDialog).getByRole("button", { name: "导入" }));
    expect(await within(importDialog).findByTestId("rules-import-error")).toHaveTextContent(
      /TOML 无法解析.*line 4.*unknown field `patern`/,
    );
    expect(backend.peek().rules).toHaveLength(3);
    // Merge: same-name rules are updated in place, the rest appended.
    await user.clear(area);
    await user.paste(
      'version = 1\n[[rule]]\nname = "git push"\npattern = "推"\nreplacement = "push"\n[[rule]]\nname = "new"\npattern = "n"\n',
    );
    await user.click(within(importDialog).getByRole("button", { name: "导入" }));
    await waitFor(() => {
      expect(backend.peek().rules.map((r) => [r.name, r.pattern])).toEqual([
        ["git push", "推"],
        ["PR 编号", "\\bpr (\\d+)"],
        ["filler", "嗯，"],
        ["new", "n"],
      ]);
    });
    expect(screen.getByText("已导入 · 合并")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "导入规则" })).toBeNull();
    // Replace: the file becomes the whole list.
    await user.click(screen.getByRole("button", { name: "更多规则操作" }));
    await user.click(screen.getByRole("menuitem", { name: "导入规则" }));
    const again = screen.getByRole("dialog", { name: "导入规则" });
    await user.click(within(again).getByRole("radio", { name: "替换" }));
    expect(within(again).getByText("文件里的规则成为全部规则")).toBeInTheDocument();
    await user.click(within(again).getByLabelText("TOML 文本"));
    await user.paste('version = 1\n[[rule]]\nname = "only"\npattern = "o"\n');
    await user.click(within(again).getByRole("button", { name: "导入" }));
    await waitFor(() => {
      expect(backend.peek().rules.map((r) => r.name)).toEqual(["only"]);
    });
  });

  it("regression: one title and one sentence; the file format and the variables are under 高级, an empty page has one main button", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/rules", mock: { history: [] } });
    const page = await screen.findByTestId("page-rules");
    expect(await within(page).findByText("暂无规则")).toBeInTheDocument();
    expect(within(page).queryByRole("heading", { name: /规则/ })).toBeNull();
    expect(within(page).queryByText(/^0 条/)).toBeNull();
    const advanced = within(page).getByTestId("rules-advanced");
    expect(advanced).not.toHaveAttribute("open");
    expect(advanced).toHaveTextContent(/TOML/);
    expect(advanced).toHaveTextContent("${name}");
    advanced.remove();
    expect(page.textContent).not.toMatch(/TOML|\$1|\$\{name\}|字面/);
    const main = () =>
      [...page.querySelectorAll("button")].filter((b) => b.className.includes("bg-primary"));
    expect(main().map((b) => b.textContent)).toEqual(["新建规则"]);
    // The editor names the variables only for a regular expression, which can use them.
    await user.click(within(page).getByRole("button", { name: "新建规则" }));
    const editor = screen.getByTestId("rule-editor");
    expect(main().map((b) => b.textContent)).toEqual(["保存CtrlS"]);
    expect(editor).toHaveTextContent("留空表示删除匹配的文字。");
    expect(editor).not.toHaveTextContent("$1");
    await user.click(within(editor).getByRole("radio", { name: "正则表达式" }));
    expect(editor).toHaveTextContent("$1");
  });

  it("regression: the list's tools are the search on the left and the filter on the right", async () => {
    renderApp({ path: "/rules", backend: seeded() });
    const search = await screen.findByLabelText("搜索规则");
    const filter = screen.getByRole("radiogroup", { name: "规则类型" });
    expect(search.compareDocumentPosition(filter)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("regression: no rules shows the empty state and Ctrl N opens the editor and export failures are reported", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => NOW, history: [] });
    vi.spyOn(backend, "rulesExport").mockRejectedValueOnce("rules: 无法导出 TOML");
    renderApp({ path: "/rules", backend });
    expect(await screen.findByText("暂无规则")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "用最近一次听写" })).toBeDisabled();
    await user.keyboard("{Control>}n{/Control}");
    expect(screen.getByTestId("rule-editor")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /取消/ }));
    await user.click(screen.getByRole("button", { name: "新建规则" }));
    expect(screen.getByTestId("rule-editor")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多规则操作" }));
    await user.click(screen.getByRole("menuitem", { name: "导出规则" }));
    expect(await screen.findByText("导出失败：无法导出 TOML")).toBeInTheDocument();
    vi.spyOn(backend, "vocabularyPreview").mockRejectedValueOnce(
      new Error("rules: 试写文本最多 64 KiB"),
    );
    await user.click(screen.getByRole("button", { name: /^运行/ }));
    expect(await screen.findByTestId("dry-run-error")).toHaveTextContent(
      "试运行失败：试写文本最多 64 KiB",
    );
  });
});

describe("Rules page · rules an AI tool created (docs/dictation.md §25)", () => {
  /** The seeded rules plus one Claude Code created, waiting for approval; a clock that runs, so
   *  its line reads 「刚刚」. */
  function withTools() {
    const backend = new MockBackend({
      devices: sampleDevices(1_758_700_000),
      rules: rules(),
      history: history(),
    });
    backend.simulateMcpRule("Claude Code", {
      name: "非书 → 飞书",
      kind: "literal",
      pattern: "非书",
      replacement: "飞书",
      case_sensitive: true,
      enabled: true,
    });
    return backend;
  }

  it("a waiting rule has a banner, a filter, its own row, the sidebar dot and the dry-run note; 启用 approves it", async () => {
    const user = userEvent.setup();
    const backend = withTools();
    renderApp({ path: "/rules", backend });
    const page = await screen.findByTestId("page-rules");
    expect(within(page).getByTestId("rules-pending-banner")).toHaveTextContent(
      "Claude Code 新建了 1 条规则，确认后才会生效。",
    );
    expect(within(page).getByText("4 条")).toBeInTheDocument();
    expect(within(page).getByText("2 条启用")).toBeInTheDocument();
    const table = within(page).getByRole("table", { name: "规则" });
    const waiting = within(table).getByTestId("rule-pending");
    expect(waiting).toHaveTextContent("非书 → 飞书待确认Claude Code · 刚刚");
    const row = waiting.closest("tr") as HTMLElement;
    expect(row.className).toContain("bg-warning-soft");
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(within(row).queryByRole("button", { name: "编辑 非书 → 飞书" })).toBeNull();
    expect(within(row).getByRole("button", { name: "删除 非书 → 飞书" })).toBeInTheDocument();
    // The sidebar's 规则 carries an amber dot.
    expect(screen.getByRole("img", { name: "有待确认的规则" })).toBeInTheDocument();
    // It does not take part in the dry run.
    expect(within(page).getByTestId("dry-run-pending")).toHaveTextContent(
      "待确认的规则不参与试运行，启用后才会生效。",
    );
    await user.type(screen.getByLabelText("识别原文"), "看非书{Control>}{Enter}{/Control}");
    expect(await screen.findByTestId("dry-run-after")).toHaveTextContent(/^看非书$/);

    // Only the waiting rules, and back.
    await user.click(within(page).getByRole("button", { name: "只看待确认" }));
    expect(within(page).getByRole("radio", { name: "待确认 1" })).toBeChecked();
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    await user.click(within(page).getByRole("button", { name: "显示全部" }));
    expect(within(page).getByRole("radio", { name: "全部" })).toBeChecked();
    await user.click(within(page).getByRole("radio", { name: "待确认 1" }));

    await user.click(within(row).getByRole("button", { name: "启用 非书 → 飞书" }));
    await waitFor(() => {
      expect(backend.peek().rules.at(-1)).toMatchObject({
        name: "非书 → 飞书",
        enabled: true,
        pending: false,
        source: { kind: "mcp", client: "Claude Code" },
      });
    });
    expect(await screen.findByText("已启用规则 · 非书 → 飞书")).toBeInTheDocument();
    expect(within(page).queryByTestId("rules-pending-banner")).toBeNull();
    expect(within(page).queryByRole("radio", { name: /待确认/ })).toBeNull();
    expect(within(page).getByRole("radio", { name: "全部" })).toBeChecked();
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(within(page).getByText("3 条启用")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "有待确认的规则" })).toBeNull();
    expect(within(page).queryByTestId("dry-run-pending")).toBeNull();
    await user.click(within(page).getByRole("button", { name: /^运行/ }));
    await waitFor(() => {
      expect(screen.getByTestId("dry-run-after")).toHaveTextContent(/^看飞书$/);
    });
    // The next rule a tool writes leaves the whole list showing.
    act(() => {
      backend.simulateMcpRule("Claude Code", {
        name: "推送",
        kind: "literal",
        pattern: "推送",
        replacement: "push",
        case_sensitive: true,
        enabled: true,
      });
    });
    expect(within(page).getByRole("radio", { name: "全部" })).toBeChecked();
    expect(within(table).getAllByRole("row")).toHaveLength(6);
  });

  it("rules from several tools: the banner names none, and deleting a waiting rule asks first", async () => {
    const user = userEvent.setup();
    const backend = withTools();
    backend.simulateMcpRule("Codex", {
      name: "推送",
      kind: "literal",
      pattern: "推送",
      replacement: "push",
      case_sensitive: true,
      enabled: true,
    });
    renderApp({ path: "/rules", backend });
    const page = await screen.findByTestId("page-rules");
    expect(within(page).getByTestId("rules-pending-banner")).toHaveTextContent(
      "外部工具新建了 2 条规则，确认后才会生效。",
    );
    expect(within(page).getByRole("radio", { name: "待确认 2" })).toBeInTheDocument();
    await user.click(within(page).getByRole("button", { name: "删除 推送" }));
    const confirm = screen.getByRole("dialog", { name: "删除规则 推送？" });
    await user.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(backend.peek().rules.map((r) => r.name)).not.toContain("推送");
    });
    expect(within(page).getByTestId("rules-pending-banner")).toHaveTextContent(
      "Claude Code 新建了 1 条规则，确认后才会生效。",
    );
  });

  it("the English banner and row read the same", async () => {
    renderApp({ path: "/rules", backend: withTools(), systemLanguage: "en-US" });
    const page = await screen.findByTestId("page-rules");
    expect(within(page).getByTestId("rules-pending-banner")).toHaveTextContent(
      "Claude Code created 1 rule; it applies once you approve it.",
    );
    expect(within(page).getByTestId("rule-pending")).toHaveTextContent("Needs approval");
    expect(within(page).getByRole("radio", { name: "Needs approval 1" })).toBeInTheDocument();
    expect(within(page).getByTestId("rule-approve")).toHaveTextContent("Enable");
    expect(within(page).getByRole("button", { name: "Enable 非书 → 飞书" })).toBeInTheDocument();
  });
});

describe("Rules page · hints (docs/dictation.md §16.10)", () => {
  const A = "00000000-0000-4000-9000-0000000000d1";
  const B = "00000000-0000-4000-9000-0000000000d2";
  const C = "00000000-0000-4000-9000-0000000000d3";
  const D = "00000000-0000-4000-9000-0000000000d4";
  const VOLTIP = "00000000-0000-4000-8000-0000000000e1";

  function hintsOf(name: string): string[] {
    return within(screen.getByRole("list", { name: `规则提示：${name}` }))
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "");
  }

  it("name a duplicate, two rules that turn each other back and a rule that undoes an entry, and follow the lists", async () => {
    const backend = new MockBackend({
      devices: sampleDevices(1_758_700_000),
      now: () => NOW,
      rules: [
        rule(A, "飞书", "非书", "飞书"),
        rule(B, "飞书 2", "非书", "飞书 Lark"),
        rule(C, "改回非书", "飞书", "非书"),
        rule(D, "Voltip", "Voltip", "维他命"),
      ],
      dictionary: [
        {
          id: VOLTIP,
          term: "Voltip",
          heard_as: ["维他命"],
          enabled: true,
          source: { kind: "manual" },
          created_at_ms: NOW,
          updated_at_ms: NOW,
        },
      ],
      history: [],
    });
    renderApp({ path: "/rules", backend });
    expect(await screen.findByRole("list", { name: "规则提示：飞书" })).toBeInTheDocument();
    expect(hintsOf("飞书")).toEqual([
      "与规则「飞书 2」重复：匹配内容相同，只有排在前面的一条会命中。",
      "与规则「改回非书」互为反向替换，文字可能被改回原样。",
    ]);
    expect(hintsOf("飞书 2")).toEqual([
      "与规则「飞书」重复：匹配内容相同，只有排在前面的一条会命中。",
    ]);
    expect(hintsOf("改回非书")).toEqual(["与规则「飞书」互为反向替换，文字可能被改回原样。"]);
    expect(hintsOf("Voltip")).toEqual([
      "会把词条「Voltip」的正确写法改回「维他命」，抵消词典的纠正。",
    ]);
    // The hints follow the lists: the duplicate deleted, the entry turned off.
    await act(async () => {
      await backend.invoke("rules_remove", { id: B });
    });
    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "规则提示：飞书 2" })).toBeNull();
    });
    expect(hintsOf("飞书")).toEqual(["与规则「改回非书」互为反向替换，文字可能被改回原样。"]);
    await act(async () => {
      await backend.invoke("dictionary_update", {
        id: VOLTIP,
        entry: { term: "Voltip", heard_as: ["维他命"], enabled: false },
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "规则提示：Voltip" })).toBeNull();
    });
  });

  it("rules without a problem have no hints", async () => {
    const backend = seeded();
    const asked = vi.spyOn(backend, "rulesWarnings");
    renderApp({ path: "/rules", backend });
    await screen.findByRole("table", { name: "规则" });
    // The answer is in before nothing is checked for.
    await waitFor(() => {
      expect(asked).toHaveBeenCalled();
    });
    await act(async () => {
      await asked.mock.results.at(-1)?.value;
    });
    expect(screen.queryAllByTestId("rule-warnings")).toEqual([]);
  });
});

it("regression: rules show other enabled dictionaries' corrections and discard a trial if another window edits that book", async () => {
  const backend = seeded();
  const user = userEvent.setup();
  const target = () => backend.peek().dictionary_profiles?.target ?? null;
  await backend.dictionaryManage(null, { kind: "create_inactive", name: "设计" });
  const active = target();
  const other = backend.peek().dictionary_profiles?.profiles.find((d) => d.name === "设计");
  if (!active || !other) throw Error("test requires two profiles");
  await backend.dictionaryManage(target(), {
    kind: "add_to",
    id: other.id,
    entry: { term: "Figma", heard_as: ["飞格玛"], enabled: true },
  });
  await backend.dictionaryManage(target(), { kind: "set_enabled", ids: [active.id, other.id] });
  renderApp({ path: "/rules", backend });
  const trial = within(await screen.findByRole("region", { name: "试运行" }));
  const input = trial.getByLabelText("识别原文");
  await user.type(input, "飞格玛{Control>}{Enter}{/Control}");
  expect(await trial.findByTestId("dry-run-corrected")).toHaveTextContent("Figma");
  expect(trial.getByTestId("dry-run-corrected").querySelector("ins")).toHaveTextContent("Figma");
  expect(trial.getByRole("combobox", { name: "当前词典" })).toHaveAttribute(
    "title",
    "个人词典 · 设计",
  );
  await act(() =>
    backend.dictionaryManage(target(), {
      kind: "add_to",
      id: other.id,
      entry: { term: "GitHub", heard_as: ["吉特哈布"], enabled: true },
    }),
  );
  expect(trial.queryByTestId("dry-run-result")).toBeNull();
  expect(input).toHaveValue("飞格玛");
});
