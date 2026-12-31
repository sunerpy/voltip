import {
  type Backend,
  type HistoryEntry,
  createTranslator,
  defaultEngineSettings,
  defaultRecordingSettings,
  periodBoundaries,
  periodStats,
  zhT,
} from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_AUDIO_DEVICES,
  MOCK_COPY_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_DICTATION_FAILED_DWELL_MS,
  MOCK_EDIT_TEXT,
  MOCK_FINALIZE_MS,
  MOCK_DICTATION_TEXT,
  MOCK_HOME_ANSWER,
  MOCK_HOME_MS,
  MOCK_MIC_READY_MS,
  MOCK_METER_INTERVAL_MS,
  MOCK_REFINE_MS,
  MOCK_STREAMING_MODEL_ID,
  phoneIdentity,
} from "@voltip/shared/mock";
import { MockBackend } from "../test/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { SETUP_GUIDE_WAIT_MS } from "../app/setup-guide";
import { renderApp } from "../test/render";
import { MIC_TEST_MS } from "../features/audio/useMicrophoneTest";
import { appHue } from "../features/apps/AppTile";

/** Fixed pixel panel sizes and two-fixed-column grids are what broke the 1440 / 1920 px windows
 *  (Windows test 2026-09-24). `max-w-[…]` / `min-w-[…]` caps stay allowed: the page root itself is
 *  `max-w-(--desktop-page-width)`. */
const FIXED_SIZE = /(?:^|\s)w-\[\d+px\]|(?:^|\s)h-\[604px\]|grid-cols-\[[^\]]*\d+px_\d+px[^\]]*\]/;

function fixedSizeOffenders(root: HTMLElement): string[] {
  return [...root.querySelectorAll("*")]
    .map((el) => el.getAttribute("class") ?? "")
    .filter((cls) => FIXED_SIZE.test(cls));
}

/** The recent results' layout, which jsdom does not do: one row 60 px, a day heading 28 px, all
 *  other page content 500 px. */
const RECENT_ROW = 60;
const RECENT_HEADING = 28;
const RECENT_REST = 500;

/** Stubs the list viewport CSS assigns at each window size.
 *  `aside` is the height of the column of the statistics and the services, beside the list or,
 *  `stacked`, under it; `gained` is additional scrollable detail inside the list. */
function recentLayout({
  aside = 0,
  stacked = false,
  gained = 0,
}: { aside?: number; stacked?: boolean; gained?: number } = {}) {
  let area = 0;
  const observers = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        observers.add(this.callback);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
  const viewport = () =>
    Math.max(stacked ? 0 : aside - 40, area - RECENT_REST - (stacked ? aside : 0));
  const clientHeight = vi
    .spyOn(Element.prototype, "clientHeight", "get")
    .mockImplementation(function (this: Element) {
      return this.matches('[data-testid="home-recent-list"]') ? viewport() : 0;
    });
  const scrollHeight = vi
    .spyOn(Element.prototype, "scrollHeight", "get")
    .mockImplementation(function (this: Element) {
      return this.matches('[data-testid="home-recent-list"]') ? viewport() + gained : 0;
    });
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.hasAttribute("data-recent-row")) return new DOMRect(0, 0, 1000, RECENT_ROW);
    return new DOMRect(0, 0, 1000, this.hasAttribute("data-recent-day") ? RECENT_HEADING : 0);
  });
  return {
    resize(height: number) {
      area = height;
      act(() => {
        for (const measure of observers) measure();
      });
    },
    restore() {
      clientHeight.mockRestore();
      scrollHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

/** `count` dictations a minute apart, the newest at `at`; ids from `from`. */
function takes(at: number, count: number, from = 0): HistoryEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`,
    at_ms: at - i * 60_000,
    raw_text: `第${from + i}句`,
    text: `第${from + i}句。`,
    refined: false,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    duration_ms: 1000,
    asr_ms: 100,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
  }));
}

/** The home statistics are "today / this week" by the real clock, so the sample history must be
 *  dated relative to the same clock as the page. */
function liveClock() {
  return { now: () => Date.now() };
}

/** The whole history's numbers, as the core counts them and the statistics show them first. */
async function totalOf(backend: Backend) {
  const boundaries = periodBoundaries("all", Date.now());
  return periodStats("all", await backend.historyStats(boundaries), boundaries).total;
}

/** The page once the core has reported and nothing keeps a take from starting. */
async function untilReady(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^可以开始听写/);
  });
}

/** Opens one of the three services in place and answers its panel. */
async function openService(user: UserEvent, id: "speech" | "polish" | "microphone") {
  await user.click(await screen.findByTestId(`home-${id}-open`));
  return screen.getByTestId(`home-${id}-open-panel`);
}

/** Each choice closes the source menu. Read the next set of options when it opens again. */
async function openSource(user: UserEvent) {
  await user.click(await screen.findByTestId("home-recording-source"));
  return within(await screen.findByTestId("home-recording-source-menu"));
}

/** The menu a row keeps its less frequent actions in. */
async function rowMenu(user: UserEvent, row: HTMLElement) {
  await user.click(within(row).getByTestId("home-row-more"));
  return within(row).getByRole("menu", { name: "更多操作" });
}

// CI 50765385541: the card rendered before core_state, and firstRow saw no rows.
// Wait for the contents that need the snapshot, including before measuring the list.
async function populatedRecentCard(): Promise<HTMLElement> {
  const card = await screen.findByTestId("home-recent");
  await within(card).findAllByTestId("home-row-open");
  return card;
}

/** The recent results card and its rows, newest first. */
async function recentRows(): Promise<HTMLElement[]> {
  const card = await populatedRecentCard();
  return [...card.querySelectorAll<HTMLElement>("[data-recent-row]")];
}

function firstRow(rows: readonly HTMLElement[]): HTMLElement {
  const row = rows[0];
  if (row === undefined) throw new Error("no recent row");
  return row;
}

describe("Home page", () => {
  // R3 review: the source and active dictionary belong with the microphone even with the
  // title bar shortcuts turned off. Starting a take must close an open source menu.
  it("regression: the recording card owns the source menu and dictionary choice", async () => {
    const user = userEvent.setup();
    localStorage.setItem("voltip.appearance", JSON.stringify({ titleBarSwitches: false }));
    onTestFinished(() => localStorage.removeItem("voltip.appearance"));
    const backend = new MockBackend();
    await backend.dictionaryManage(null, { kind: "create", name: "采访" });
    renderApp({ backend });
    await untilReady();
    const hero = within(screen.getByTestId("home-hero"));
    expect(screen.queryByTestId("title-bar-mic")).toBeNull();
    const books = hero.getByTestId("home-profiles");
    expect(books).toHaveTextContent("采访");
    await user.click(within(books).getByRole("button", { name: "切换词典" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: /个人词典/ }),
    );
    await waitFor(() => expect(books).toHaveTextContent("个人词典"));
    const source = hero.getByTestId("home-recording-source");
    expect(source).toHaveAccessibleName(/录音来源.*麦克风/);
    await user.click(source);
    expect(hero.getByRole("menuitemradio", { name: "麦克风" })).toBeChecked();
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    expect(hero.queryByRole("menu", { hidden: true })).toBeNull();
    expect(hero.getByTestId("home-recording-source")).toBeDisabled();
    expect(hero.getByTestId("home-live-source")).toHaveTextContent("麦克风");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    expect(hero.getByTestId("home-recording-source")).toBeEnabled();
  });

  // R3 review: the user can reach the model list without opening one of the inline panels first.
  it("regression: the current services heading leads to the model settings", async () => {
    const user = userEvent.setup();
    renderApp();
    await untilReady();
    await user.click(
      within(screen.getByTestId("home-engine")).getByRole("button", { name: "管理" }),
    );
    expect(await screen.findByTestId("page-speech")).toBeInTheDocument();
  });

  // With both choices in the guide, starting a take left the open dictionary dialog
  // under the inert instructions. Its Escape handler still consumed the first Escape.
  it("regression: a take keeps its own dictionary while the next one is chosen on Home", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    await backend.dictionaryManage(null, { kind: "create", name: "采访" });
    renderApp({ backend });
    await untilReady();
    await user.click(screen.getByRole("button", { name: "切换词典" }));
    const dialog = await screen.findByRole("dialog", { name: "切换词典" });
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    expect(dialog).toBeInTheDocument();
    expect(dialog.closest("[inert]")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /个人词典/ }));
    expect(await screen.findByText(/本次仍用「采访」/)).toBeVisible();
    expect(screen.getByTestId("home-profiles").closest("[inert]")).toBeNull();
    expect(screen.getByTestId("home-recording-source")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("home-live")).toBeNull();
    expect(screen.queryByText(/本次仍用/)).toBeNull();
    expect(screen.getByTestId("home-profiles")).toHaveTextContent("个人词典");
  });

  it("opens the dictionary page when the current book is the only one", async () => {
    const user = userEvent.setup();
    renderApp();
    await untilReady();
    const book = screen.getByTestId("home-dictionary");
    expect(book).toHaveTextContent("个人词典");
    await user.click(book);
    expect(await screen.findByTestId("page-dictionary")).toBeInTheDocument();
  });

  it("regression: a recent row copies and pastes without opening it, and a click on the row opens it in place", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { backend } = renderApp({ mock: liveClock() });
    const newest = backend.peek().history_recent[0];
    if (!newest) throw new Error("fixture");
    const row = firstRow(await recentRows());
    // Copy: the row's text, the usual toast, and the page stays.
    await user.click(within(row).getByRole("button", { name: "复制这条结果" }));
    expect(writeText).toHaveBeenCalledWith(newest.text);
    expect(
      await screen.findByText(`已复制到剪贴板 · ${Array.from(newest.text).length} 字`),
    ).toBeInTheDocument();
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    // Paste into the previous window: the text goes to paste_text, the answer becomes a toast.
    const paste = async () =>
      within(await rowMenu(user, row)).getByRole("menuitem", { name: "粘贴到上一个窗口" });
    await user.click(await paste());
    expect(backend.pastes).toEqual([newest.text]);
    expect(await screen.findByText("已粘贴到上一个窗口")).toBeInTheDocument();
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    // The keyboard reaches the button, not the row; a copy instead says why.
    backend.setPasteOutcome({ kind: "copied", reason: "target_changed" });
    (await paste()).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("前台窗口已变化 · 仅复制到剪贴板")).toBeInTheDocument();
    expect(backend.pastes).toHaveLength(2);
    expect(screen.queryByTestId("home-row-detail")).toBeNull();
    // The user wants a click on the entry to keep Home open. Its arrow follows the same state.
    await user.click(within(row).getByTestId("home-entry"));
    expect(within(row).getByTestId("home-entry")).toHaveAttribute("aria-expanded", "true");
    expect(within(row).getByTestId("home-row-open")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("home-row-detail")).toBeInTheDocument();
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    await user.click(screen.getByTestId("home-row-history"));
    expect(await screen.findByTestId("page-history")).toBeInTheDocument();
  });

  it("a recent row's actions come up with the pointer or the keyboard focus, and 删除 asks first", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: liveClock() });
    const before = backend.peek().history_recent.length;
    const row = firstRow(await recentRows());
    // Hidden at rest, shown on hover and on focus within the row; always where nothing hovers.
    expect(within(row).getByTestId("home-row-actions")).toHaveClass(
      "opacity-0",
      "group-hover:opacity-100",
      "group-focus-within:opacity-100",
      "pointer-coarse:opacity-100",
    );
    await user.click(within(await rowMenu(user, row)).getByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("dialog", { name: "删除这条记录？" });
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(backend.peek().history_recent).toHaveLength(before - 1);
    });
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
  });

  // On a tall window the rows left a large blank space under the list.
  it("regression: the recent results fill a tall window with more rows and give them back when the window shrinks", async () => {
    const layout = recentLayout();
    try {
      const now = new Date(2026, 9, 11, 12).getTime();
      renderApp({ mock: { now: () => now, history: takes(now, 30) } });
      const card = await populatedRecentCard();
      const rows = () => card.querySelectorAll("[data-recent-row]").length;
      // One day: its heading, then as many 60 px rows as the rest of the window holds.
      layout.resize(841);
      expect(rows()).toBe(5);
      layout.resize(1021);
      expect(rows()).toBe(8);
      // Taller than thirty rows need: all thirty, the most the core sends.
      layout.resize(2600);
      expect(rows()).toBe(30);
      // Back to a short window: the fewest rows, four, and the page scrolls as before.
      layout.resize(600);
      expect(rows()).toBe(4);
    } finally {
      layout.restore();
    }
  });

  // Coming back from another page left four rows and a large blank space under them: the list
  // measured before the page around it was there, and nothing measured it again.
  it("regression: the recent results fill the window again after another page and back", async () => {
    const user = userEvent.setup();
    const layout = recentLayout();
    try {
      const now = new Date(2026, 9, 11, 12).getTime();
      renderApp({ mock: { now: () => now, history: takes(now, 30) } });
      const rows = async () =>
        (await populatedRecentCard()).querySelectorAll("[data-recent-row]").length;
      await rows();
      layout.resize(1021);
      expect(await rows()).toBe(8);
      await user.click(screen.getByRole("button", { name: /^词典/ }));
      expect(screen.queryByTestId("home-recent")).toBeNull();
      await user.click(screen.getByRole("button", { name: "首页" }));
      expect(await rows()).toBe(8);
      // And it still follows the window.
      layout.resize(841);
      expect(await rows()).toBe(5);
    } finally {
      layout.restore();
    }
  });

  // At 2000 × 1203 a 277 px translation grew main by 266 px and left the
  // entire right column behind. A held pixel height also survived a resize.
  it("regression: the column beside the list keeps its height while an entry is open", async () => {
    const user = userEvent.setup();
    const layout = recentLayout({ aside: 640 });
    try {
      const now = new Date(2026, 9, 11, 12).getTime();
      renderApp({ mock: { now: () => now, history: takes(now, 30) } });
      await populatedRecentCard();
      const aside = screen.getByTestId("home-aside");
      const list = screen.getByTestId("home-recent-list");
      const area = screen.getByRole("main");
      const [first, second] = await recentRows();
      if (!first || !second) throw new Error("rows");
      expect(list).toHaveClass("home-recent-list", "min-h-0");
      const stayBeside = () => {
        expect(aside.style.getPropertyValue("--held-h")).toBe("");
        expect(aside).not.toHaveClass("@min-[48rem]:self-start");
        expect(aside).toHaveClass("home-aside");
        expect(area.scrollTop).toBe(0);
      };
      await user.click(within(first).getByTestId("home-row-open"));
      expect(list).toContainElement(screen.getByTestId("home-row-detail"));
      stayBeside();
      await user.click(within(second).getByTestId("home-entry"));
      expect(second.closest("li")).toContainElement(screen.getByTestId("home-row-detail"));
      layout.resize(1520);
      expect((await recentRows()).length).toBeGreaterThan(9);
      stayBeside();
      layout.resize(600);
      expect(await recentRows()).toHaveLength(9);
      await user.click(within(second).getByTestId("home-row-open"));
      expect(screen.queryByTestId("home-row-detail")).toBeNull();
      stayBeside();
    } finally {
      layout.restore();
    }
  });

  // At the maximum text size an expanded transcript added over 6,000 px
  // to a stacked page. A resize may now put the open entry outside the list.
  it("regression: a detail that leaves the list on resize stays closed on return", async () => {
    const layout = recentLayout({ stacked: true, aside: 420, gained: 6200 });
    const user = userEvent.setup();
    try {
      const now = new Date(2026, 9, 11, 12).getTime();
      renderApp({ mock: { now: () => now, history: takes(now, 30) } });
      await populatedRecentCard();
      layout.resize(1441);
      expect(await recentRows()).toHaveLength(8);
      const last = screen.getAllByTestId("home-entry")[7];
      if (!last) throw new Error("row");
      await user.click(last);
      expect(last).toHaveAttribute("aria-expanded", "true");
      layout.resize(600);
      expect(await recentRows()).toHaveLength(4);
      expect(screen.queryByTestId("home-row-detail")).toBeNull();
      layout.resize(1441);
      expect(await recentRows()).toHaveLength(8);
      expect(screen.queryByTestId("home-row-detail")).toBeNull();
    } finally {
      layout.restore();
    }
  });

  it("regression: the last disclosure reveals its detail by scrolling only recent records", async () => {
    // The last row used to open with its text entirely below the viewport.
    const user = userEvent.setup();
    const now = Date.now();
    renderApp({ mock: { history: takes(now, 4) } });
    await populatedRecentCard();
    const list = screen.getByTestId("home-recent-list");
    const main = screen.getByRole("main");
    const row = (await recentRows()).at(-1);
    if (!row) throw new Error("row");
    const item = row.closest("li");
    if (!item) throw new Error("item");
    Object.defineProperties(list, {
      clientHeight: { value: 400 },
      scrollHeight: { value: 820 },
    });
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 300, 800, 400));
    vi.spyOn(item, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 620, 800, 500));
    const target = within(row).getByTestId("home-entry");
    await user.click(target);
    expect(target).toHaveAttribute("aria-expanded", "true");
    expect(list.scrollTop).toBe(320);
    expect(main.scrollTop).toBe(0);
    expect(target).toHaveFocus();
  });

  it("in a low window the recent results reach down to the end of the column beside them, and only count the window when it moves under them", async () => {
    const now = new Date(2026, 9, 11, 12).getTime();
    for (const [stacked, gained, count] of [
      // 640 px beside a list that begins 40 px lower: the heading and nine rows end above it.
      [false, 0, 9],
      // Opening a long result changes scrollHeight, leaving the viewport and the count alone.
      [false, 600, 9],
      // Under the list it takes room away instead: the fewest rows.
      [true, 0, 4],
    ] as const) {
      const layout = recentLayout({ aside: 640, stacked, gained });
      const { unmount } = renderApp({ mock: { now: () => now, history: takes(now, 30) } });
      try {
        const card = await populatedRecentCard();
        layout.resize(600);
        expect(card.querySelectorAll("[data-recent-row]")).toHaveLength(count);
      } finally {
        unmount();
        layout.restore();
      }
    }
  });

  // A maximized window flickered for ever. With room for one row more, the
  // 17th row came in and opened 昨天; its heading took the page past the bottom, the row went, the
  // heading with it, and there was room again.
  it("regression: at a day boundary the recent results settle on one count instead of flickering", async () => {
    const layout = recentLayout();
    try {
      const now = new Date(2026, 9, 11, 12).getTime();
      const history = [...takes(now, 16), ...takes(now - 24 * 3_600_000, 14, 16)];
      renderApp({ mock: { now: () => now, history } });
      const card = await populatedRecentCard();
      const rows = () => card.querySelectorAll("[data-recent-row]").length;
      // Room for the heading, sixteen rows and 70 px: the 17th row would fit, 昨天 above it not.
      const area = RECENT_REST + 1 + RECENT_HEADING + 16 * RECENT_ROW + 70;
      const seen = new Set<number>();
      for (let i = 0; i < 6; i++) {
        // The browser measures again after every change of the page's height.
        layout.resize(area);
        seen.add(rows());
      }
      expect([...seen]).toEqual([16]);
      expect(card.querySelectorAll("[data-recent-day]")).toHaveLength(1);
      // With the heading's room too, the 17th row comes in under 昨天, and stays.
      seen.clear();
      for (let i = 0; i < 6; i++) {
        layout.resize(area + RECENT_HEADING);
        seen.add(rows());
      }
      expect([...seen]).toEqual([17]);
      expect(card.querySelectorAll("[data-recent-day]")).toHaveLength(2);
    } finally {
      layout.restore();
    }
  });

  // The real window under Xvfb (2026-10-01) showed 润色模型「关」 beside a title bar naming the
  // model, and the button's name (AI 润色模型：qwen3.8-27b) did not contain what it showed.
  it("regression: the engine card names the polish model while 润色 is off, as the title bar does, and its button is named by what it shows", async () => {
    const user = userEvent.setup();
    renderApp({
      mock: { settings: { engines: { ...defaultEngineSettings(), refine_enabled: false } } },
    });
    const model = await screen.findByTestId("home-refine-model");
    expect(model).toHaveTextContent("qwen3.8-27b");
    expect(screen.getByTestId("home-polish-state")).toHaveTextContent("已关闭");
    expect(screen.getByTestId("home-polish-open")).toHaveAccessibleName("AI 润色：已关闭，展开");
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    expect(screen.getByTestId("polish-model")).toHaveTextContent("qwen3.8-27b");
  });

  it("docs/dictation.md section 3.6: the built-in AI polish service's notice leads to 润色与问答模型 and closes", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: liveClock() });
    await screen.findByTestId("home-engine");
    expect(screen.queryByTestId("refine-notice")).toBeNull();
    act(() => {
      backend.simulateRefineNotice("rate_limited");
    });
    expect(await screen.findByText("内置 AI 润色服务当前繁忙")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-notice")).toBeNull();
    });
    act(() => {
      backend.simulateRefineNotice("quota");
    });
    expect(await screen.findByText("内置 AI 润色服务的额度已用完")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开 AI 与模型" }));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
  });

  it("docs/dictation.md section 4.6.1: a backup before the update that failed is named on home until closed, and leads to the backup settings", async () => {
    const user = userEvent.setup();
    const notice = {
      kind: "update" as const,
      at_ms: 1_758_700_000_000,
      detail: "Access is denied. (os error 5)",
    };
    const { backend } = renderApp({
      mock: { ...liveClock(), autoBackup: { notice, failure: notice } },
    });
    expect(await screen.findByText("更新前的自动备份未能完成")).toBeInTheDocument();
    expect(screen.getByTestId("backup-notice")).toHaveTextContent(
      "未能写入备份，更新仍照常进行。原因：Access is denied. (os error 5)",
    );
    await user.click(screen.getByRole("button", { name: "查看备份设置" }));
    expect(await screen.findByTestId("privacy-auto-backup")).toBeInTheDocument();
    expect(screen.getByTestId("auto-backup-failure")).toHaveTextContent("Access is denied.");
    await user.keyboard("{Escape}");
    expect(await screen.findByTestId("backup-notice")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByTestId("backup-notice")).toBeNull();
    });
    expect(backend.peek().auto_backup.notice).toBeNull();
    expect(backend.peek().auto_backup.failure).toEqual(notice);
  });

  it("a paste refused while a take runs says so, and a voice edit's row hands on its rewrite", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const now = Date.now();
    const base = {
      at_ms: now - 60_000,
      asr_model: "whisper-large-v3-turbo",
      duration_ms: 1400,
      asr_ms: 380,
      refined: true,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
      mode: "whole_take",
    } as const;
    const { backend } = renderApp({
      backend: new MockBackend({
        now: () => Date.now(),
        history: [
          {
            ...base,
            id: "edit",
            raw_text: "改得更正式",
            text: "各位同事：会议改至周四上午十点。",
            kind: "edit",
            edit: { instruction: "改得更正式", selection: "大家好，会议改到周四十点哈" },
          },
        ],
      }),
    });
    const row = firstRow(await recentRows());
    await user.click(within(row).getByRole("button", { name: "复制这条结果" }));
    expect(writeText).toHaveBeenCalledWith("各位同事：会议改至周四上午十点。");
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await user.click(
      within(await rowMenu(user, row)).getByRole("menuitem", { name: "粘贴到上一个窗口" }),
    );
    expect(await screen.findByText("正在听写 · 请结束后再粘贴")).toBeInTheDocument();
    expect(backend.pastes).toEqual([]);
  });

  it("regression: the guide's line reads whole on hover, a screen reader hears what is ready, and the model is the engine card's", async () => {
    // A ready line that named the model was cut at 1280 px in English (「Microphone, shortcut and
    // recognition ready · Qwen3-ASR-1.7B · Built-in…」): the guide names no model.
    renderApp({ mock: liveClock() });
    await untilReady();
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(
      /^可以开始听写 · 麦克风、快捷键和识别服务已就绪$/,
    );
    const phase = screen.getByTestId("home-phase");
    expect(phase).toHaveTextContent(/^松开即结束，文字会写到光标所在的位置。$/);
    expect(phase).toHaveAttribute("title", phase.textContent);
    expect(phase).not.toHaveClass("truncate");
    const engine = screen.getByTestId("home-engine");
    expect(within(engine).getByTestId("home-engine-model")).toHaveTextContent("Qwen3-ASR-1.7B");
    expect(within(engine).getByTestId("home-engine-detail")).toHaveTextContent(
      "· 内置服务 · 语言 自动",
    );
  });

  it("regression: the line under the dictation button wraps instead of being cut", async () => {
    // The 1440 px English capture (2026-10-11) cut 「Idle · microphone closed」 to 「Idle · microphone clos…」.
    renderApp({ mock: { settings: { locale: "en" } } });
    const line = await screen.findByTestId("home-mic-caption");
    await waitFor(() => expect(line).toHaveTextContent("Click or press Ctrl+Alt+Space"));
    expect(line).toHaveClass("flex-wrap", "text-center");
    expect(line).not.toHaveClass("truncate");
  });

  it("regression: a recent row names the time and the app, and opened each timing once", async () => {
    const user = userEvent.setup();
    // 2026-10-11: the first draft of the rows read 「识别 412 ms ms」.
    const now = Date.now();
    renderApp({
      backend: new MockBackend({
        now: () => now,
        history: [
          {
            id: "with-app",
            at_ms: now - 60_000,
            raw_text: "把这段逻辑抽成一个 helper",
            text: "把这段逻辑抽成一个 helper。",
            refined: true,
            asr_model: "Qwen/Qwen3-ASR-1.7B",
            refine_model: "qwen/qwen3.8-27b",
            duration_ms: 6800,
            asr_ms: 412,
            refine_ms: 210,
            outcome: { kind: "inserted", via: "paste" },
            starred: false,
            mode: "whole_take",
            kind: "dictation",
            app: { id: "com.microsoft.VSCode", name: "VS Code" },
          },
        ],
      }),
    });
    const row = firstRow(await recentRows());
    expect(within(row).getByTestId("home-row-app")).toHaveTextContent("VS Code");
    // The app's letter tile, in a hue that stays with the app.
    const tile = within(row).getByTestId("home-app");
    expect(tile).toHaveTextContent("V");
    for (const cls of appHue("com.microsoft.VSCode").split(" ")) expect(tile).toHaveClass(cls);
    expect(appHue("com.microsoft.VSCode")).toBe(appHue("com.microsoft.VSCode"));
    // R3 confirms a successful write next to the time, with the method only in the details.
    expect(within(row).getByTestId("home-outcome")).toHaveTextContent(/^已写入$/);
    expect(within(row).queryByTestId("home-paste-again")).toBeNull();
    await user.click(within(row).getByTestId("home-row-open"));
    const meta = screen.getByTestId("home-row-meta");
    expect(
      [...meta.querySelectorAll("dt")].map((name) => [
        name.textContent,
        name.nextElementSibling?.textContent,
      ]),
    ).toEqual([
      ["来源应用", "VS Code"],
      ["录音时长", "6.8 s"],
      ["识别耗时", "412 ms"],
      ["润色耗时", "210 ms"],
      ["识别模型", "Qwen3-ASR-1.7B"],
      ["润色模型", "qwen3.8-27b"],
      ["结果去向", "已写入 · 粘贴"],
    ]);
  });

  it("renders the guide, the services, the statistics and the recent results from the core's state", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: liveClock() });
    await untilReady();
    // The chord in keycaps, how it drives a take, and where the text goes.
    expect(screen.getByTestId("home-hotkey")).toHaveAccessibleName("Ctrl Alt Space");
    expect(
      screen.getByRole("heading", { level: 2, name: /^按住.+Space ?说话$/ }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("home-phase")).toHaveTextContent(
      /^松开即结束，文字会写到光标所在的位置。$/,
    );
    expect(screen.getByTestId("home-activation")).toHaveTextContent("更改说话方式");
    expect(screen.getByTestId("home-mic-state")).toHaveTextContent("空闲");
    // The services read state.engines, not a fixture.
    const engine = screen.getByTestId("home-engine");
    expect(within(engine).getByRole("heading", { name: "当前服务" })).toBeInTheDocument();
    expect(within(engine).getByText("Qwen3-ASR-1.7B")).toBeInTheDocument();
    expect(within(engine).getByText(/内置服务 · 语言 自动/)).toBeInTheDocument();
    expect(within(engine).getByText("qwen3.8-27b")).toBeInTheDocument();
    expect(within(engine).getByRole("switch", { name: /AI 润色 开/ })).toBeChecked();
    expect(screen.getByTestId("home-privacy")).toHaveTextContent("文本发送到内置服务");
    await waitFor(() => {
      expect(within(engine).getByTestId("home-mic-device")).toHaveTextContent(
        MOCK_AUDIO_DEVICES[0]?.name ?? "",
      );
    });
    expect(within(engine).getByText(/48 kHz/)).toBeInTheDocument();
    // Regression (public release, 2026-09-27): the home page never names the built-in host.
    expect(screen.getByTestId("page-home").textContent).not.toMatch(/voltip\.example|groq\.com/);
    expect(
      [...document.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).join(" "),
    ).not.toMatch(/voltip\.example/);
    for (const gone of ["home-mic", "home-devices", "home-session", "home-mic-source"])
      expect(screen.queryByTestId(gone)).toBeNull();
    expect(screen.queryByRole("meter", { name: "强度" })).toBeNull();

    // The statistics come from the core's history_stats: the whole history first.
    const total = await totalOf(backend);
    expect(total.count).toBe(backend.peek().history_total);
    await waitFor(() => {
      expect(screen.getByTestId("home-stat-count")).toHaveTextContent(`${total.count} 次`);
    });
    await user.click(screen.getByRole("radio", { name: "今日" }));
    await waitFor(() => {
      expect(screen.getByTestId("home-stat-count")).toHaveTextContent("2 次");
    });
    const card = screen.getByTestId("home-recent");
    const rows = await recentRows();
    expect(rows.length).toBeGreaterThanOrEqual(4);
    // Grouped by day, today first.
    expect(within(card).getAllByRole("heading", { level: 3 })[0]).toHaveTextContent(/^今天 · /);
    expect(within(card).getByText(/attach the latency report/)).toBeInTheDocument();
    // A clipboard fallback's chip is the short label; the reason is explained in the history entry.
    expect(within(card).getByText("已复制到剪贴板")).toBeInTheDocument();
    expect(within(card).queryByText(/目标窗口没有焦点/)).toBeNull();
    // Nothing on the page talks about sample data.
    expect(screen.getByTestId("page-home").textContent).not.toMatch(/示例数据/);
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
  });

  // The home device menu only switched microphones. Changing the
  // recording source required a trip to settings even for the very next take.
  it("regression: the home recording switch keeps the other recording preferences", async () => {
    const user = userEvent.setup();
    const recording = {
      ...defaultRecordingSettings(),
      output_device: "Sony WH-1000XM5",
      max_minutes: 60,
      echo_cancel: false,
      ready_sound: "on" as const,
    };
    const { backend } = renderApp({ mock: { settings: { recording } } });
    const control = await openSource(user);
    const mic = control.getByRole("menuitemradio", { name: "麦克风" });
    const system = control.getByRole("menuitemradio", { name: "系统音频" });
    expect(mic).toBeChecked();
    await waitFor(() => expect(system).toBeEnabled());
    await user.click(system);
    expect(screen.getByTestId("home-recording-source")).toHaveTextContent(/^系统音频$/);
    expect(backend.peek().settings.recording).toEqual({ ...recording, source: "system" });
    expect(screen.getByTestId("home-output-device")).toHaveTextContent("Sony WH-1000XM5");
    // Nothing to test without a microphone, and the ready line names what is recorded.
    const panel = await openService(user, "microphone");
    expect(within(panel).queryByTestId("home-mic-test")).toBeNull();
    expect(within(panel).getByTestId("home-output")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("home-readiness")).toHaveTextContent("系统音频");
    const switching = await openSource(user);
    expect(switching.getByRole("menuitemradio", { name: "系统音频" })).toBeChecked();
    await user.click(switching.getByRole("menuitemradio", { name: "麦克风 + 系统音频" }));
    expect(screen.getByTestId("home-recording-source")).toHaveTextContent("麦克风 + 系统音频");
    expect(backend.peek().settings.recording).toEqual({ ...recording, source: "mixed" });
    expect(screen.getByTestId("home-mic-device")).toBeInTheDocument();
    await user.click(screen.getByTestId("home-start"));
    expect(backend.peek().dictation.source).toBe("mixed");
    expect(screen.getByTestId("home-recording-source")).toBeDisabled();
    expect(screen.queryByTestId("home-recording-source-menu")).toBeNull();
    // The take shows what it records, and nothing to switch it with.
    expect(screen.getByTestId("home-guide")).toHaveAttribute("inert");
    expect(screen.getByTestId("home-live-source")).toHaveTextContent("麦克风 + 系统音频");
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    const returning = await openSource(user);
    expect(returning.getByRole("menuitemradio", { name: "麦克风 + 系统音频" })).toBeChecked();
    expect(returning.getByRole("menuitemradio", { name: "系统音频" })).toBeEnabled();
    await user.click(returning.getByRole("menuitemradio", { name: "麦克风" }));
    expect(backend.peek().settings.recording).toEqual(recording);
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getByTestId("home-recording-source")).toBeEnabled();
  });

  it("regression: recording only system audio needs no microphone or microphone permission", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      permissions: { platform: "windows", microphone: "denied", accessibility: "not_applicable" },
    });
    vi.spyOn(backend, "audioDevices").mockResolvedValue([]);
    const meter = vi.spyOn(backend, "meter");
    renderApp({ backend });
    const refused = { level: 2, name: "需要麦克风权限" };
    expect(await screen.findByRole("heading", refused)).toBeInTheDocument();
    expect(screen.getByTestId("home-start")).toBeDisabled();
    await user.click((await openSource(user)).getByRole("menuitemradio", { name: "系统音频" }));
    expect(screen.queryByRole("heading", refused)).toBeNull();
    expect(screen.getByTestId("home-start")).toBeEnabled();
    await user.click(screen.getByTestId("home-start"));
    expect(backend.peek().dictation.source).toBe("system");
    expect(meter).not.toHaveBeenCalled();
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    await user.click(
      (await openSource(user)).getByRole("menuitemradio", { name: "麦克风 + 系统音频" }),
    );
    expect(screen.getByTestId("home-start")).toBeDisabled();
    expect(await screen.findByRole("heading", refused)).toBeInTheDocument();
  });

  it("keeps an unavailable system source visible and lets the user return to microphone", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: {
        audioOutputs: { system_audio: { state: "no_sound_server" }, devices: [] },
        settings: { recording: { ...defaultRecordingSettings(), source: "system" } },
      },
    });
    const control = await openSource(user);
    const system = control.getByRole("menuitemradio", { name: "系统音频" });
    await waitFor(() => expect(system.getAttribute("title")).toMatch(/PulseAudio/));
    expect(system).toBeChecked();
    expect(system).toBeDisabled();
    expect(control.getByRole("menuitemradio", { name: "麦克风 + 系统音频" })).toBeDisabled();
    expect(screen.getByTestId("home-start")).toBeDisabled();
    await user.click(control.getByRole("menuitemradio", { name: "麦克风" }));
    expect(backend.peek().settings.recording.source).toBe("microphone");
    expect(screen.getByTestId("home-start")).toBeEnabled();
  });

  // The home preview chosen on 2026-12-26: a soft light while waiting, two fine
  // circles over a wash while speaking. Only the take may open a microphone.
  it("uses a quiet halo at rest and two ripples for the recording on the home page", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    const idle = await screen.findByTestId("home-start");
    expect(idle.querySelector(".mic-breath")).not.toBeNull();
    expect(idle.querySelector(".mic-ripple")).toBeNull();
    expect(backend.activeMeters()).toBe(0);
    await user.click(idle);
    const live = await screen.findByTestId("home-stop");
    expect(live.querySelector(".mic-breath")).toBeNull();
    expect(live.querySelectorAll(".mic-wave")).toHaveLength(2);
    expect(live.querySelectorAll(".mic-wash")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /^取消( ?Esc)?$/ }));
  });

  it("regression: the microphone stays closed while idle; 测试麦克风 meters it for 15 s, a take meters its own recording", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend, unmount } = renderApp();
      await untilReady();
      await waitFor(() => {
        expect(screen.getByTestId("home-mic-device")).toHaveTextContent(
          MOCK_AUDIO_DEVICES[0]?.name ?? "",
        );
      });
      // Idle: nothing opens the microphone, no rings, and the row says why.
      act(() => {
        vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 5);
      });
      expect(backend.activeMeters()).toBe(0);
      expect(screen.getByTestId("home-mic-state")).toHaveTextContent("空闲");
      expect(screen.getByTestId("home-start").querySelector("[data-ring]")).toBeNull();
      // No 电平 anywhere.
      expect(screen.getByTestId("page-home").textContent).not.toMatch(/电平/);
      // 测试麦克风: the meter runs and shows in the panel, and it closes by itself after 15 s.
      const panel = await openService(user, "microphone");
      expect(backend.activeMeters()).toBe(0);
      const test = within(panel).getByTestId("home-mic-test");
      expect(test).toHaveTextContent("测试麦克风");
      await user.click(test);
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(1);
      });
      act(() => {
        vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 2 + 1);
      });
      expect(within(panel).getByTestId("home-mic-strength")).toBeInTheDocument();
      expect(test).toHaveTextContent(/^停止测试 · 1[45]$/);
      act(() => {
        vi.advanceTimersByTime(MIC_TEST_MS + 500);
      });
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(0);
      });
      expect(test).toHaveTextContent("测试麦克风");
      expect(within(panel).queryByTestId("home-mic-strength")).toBeNull();
      // 停止测试 ends a run early, and so does closing the panel.
      for (const stop of [() => user.click(test), () => user.keyboard("{Escape}")]) {
        await user.click(test);
        await waitFor(() => {
          expect(backend.activeMeters()).toBe(1);
        });
        await stop();
        await waitFor(() => {
          expect(backend.activeMeters()).toBe(0);
        });
      }
      // A take meters its own recording, and the meter closes with it.
      await user.click(screen.getByRole("button", { name: "开始录音" }));
      await waitFor(() => {
        expect(screen.getByTestId("home-mic-state")).toHaveTextContent("录音中");
      });
      expect(backend.activeMeters()).toBe(1);
      const ring = () =>
        Number(
          /scale\(([\d.]+)\)/.exec(
            screen.getByTestId("home-stop").querySelector<HTMLElement>("[data-ring]")?.style
              .transform ?? "",
          )?.[1],
        );
      const resting = ring();
      act(() => {
        vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3 + 1);
      });
      await waitFor(() => {
        expect(ring()).toBeGreaterThan(resting);
      });
      await user.click(screen.getByRole("button", { name: /^取消( ?Esc)?$/ }));
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(0);
      });
      unmount();
      expect(backend.activeMeters()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // The device is switched in place, in the microphone's panel; 更多设置 in it opens the source's row
  // in 设置 › 说话.
  it("regression: the microphone's panel switches the device, 更多设置 opens 设置 › 说话 on the source, and an unplugged choice is named as such", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: { settings: { microphone: "Blue Yeti" } } });
    expect(await screen.findByTestId("home-mic-missing")).toHaveTextContent(
      "所选麦克风未连接 · 使用系统默认",
    );
    const first = MOCK_AUDIO_DEVICES[0];
    expect(screen.getByTestId("home-mic-device")).toHaveTextContent(first?.name ?? "");
    const panel = await openService(user, "microphone");
    // The chosen microphone that is not plugged in: named, checked, not choosable.
    const missing = await within(panel).findByRole("radio", { name: /^Blue Yeti ?未连接/ });
    expect(missing).toHaveAttribute("aria-checked", "true");
    expect(missing).toBeDisabled();
    await user.click(await within(panel).findByRole("radio", { name: "Fifine K669" }));
    expect(backend.peek().settings.microphone).toBe(first?.id);
    await waitFor(() => {
      expect(screen.queryByTestId("home-mic-missing")).toBeNull();
    });
    await user.click(within(panel).getByTestId("home-microphone-more"));
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "说话", selected: true })).toBeInTheDocument();
    const row = dialog.querySelector<HTMLElement>('[data-setting="source"]');
    expect(row).toBeInTheDocument();
    await waitFor(() => {
      expect(row).toContainElement(document.activeElement as HTMLElement | null);
    });
  });

  it("regression: the microphone button starts a real session and shows the phase, and finishes it with the inserted text", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({ mock: liveClock() });
      await untilReady();
      const before = backend.peek().history_recent.length;
      const start = screen.getByRole("button", { name: "开始录音" });
      expect(start).toBeEnabled();
      expect(start).not.toHaveAttribute("title");
      await user.click(start);
      expect(backend.peek().dictation.phase.phase).toBe("listening");
      expect(screen.getByTestId("home-readiness")).toHaveTextContent("正在听写");
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/正在录音… 00:0\d/);
      expect(screen.queryByRole("button", { name: "开始录音" })).toBeNull();
      // The microphone's row names the recording.
      await waitFor(() => {
        expect(screen.getByTestId("home-mic-state")).toHaveTextContent("录音中");
      });
      // The timer counts from the device's first samples (150 ms after start), not from the click:
      // three ticks of the one-second clock read 00:02.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000 + MOCK_MIC_READY_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/正在录音… 00:02/);
      await user.click(screen.getByRole("button", { name: "结束录音" }));
      expect(backend.peek().dictation.phase).toMatchObject({
        phase: "processing",
        stage: "transcribing",
      });
      expect(screen.getByTestId("home-readiness")).toHaveTextContent("正在处理");
      expect(screen.getByTestId("home-phase")).toHaveTextContent("正在识别…");
      expect(screen.getByRole("button", { name: "正在识别" })).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent("正在润色…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent(
        `已写入 ${MOCK_DICTATION_TEXT.length} 字 · 已润色`,
      );
      expect(screen.getByRole("button", { name: "已完成，再次录音" })).toBeEnabled();
      // The result landed in history: the list, the statistics and the sidebar count all moved.
      expect(backend.peek().history_recent).toHaveLength(before + 1);
      expect(firstRow(await recentRows())).toHaveTextContent(MOCK_DICTATION_TEXT);
      const after = await totalOf(backend);
      expect(after.count).toBe(before + 1);
      await waitFor(() => {
        expect(screen.getByTestId("home-stat-count")).toHaveTextContent(`${before + 1} 次`);
      });
      expect(
        within(screen.getByRole("navigation")).getByText(String(before + 1)),
      ).toBeInTheDocument();
      // The core returns to idle after its dwell; the button is 开始听写 again.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      await untilReady();
      expect(screen.getByRole("button", { name: "开始录音" })).toBeEnabled();
      expect(screen.queryByText(/已开始听写/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a voice edit reads as one on the home page while listening and rewriting and once replaced and its row is badged in the recent results (section 19)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { backend } = renderApp({ mock: liveClock() });
      await untilReady();
      backend.setSelection("大家好，会议改到周四十点哈");
      const editEdge = async (pressed: boolean) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed, source: "hotkey", purpose: "edit" });
        });
      };
      await editEdge(true);
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/正在听编辑指令… 00:0\d/);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_COPY_MS + MOCK_MIC_READY_MS + 1000);
      });
      await editEdge(false);
      expect(screen.getByTestId("home-phase")).toHaveTextContent("正在识别…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent("正在改写…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS + MOCK_FINALIZE_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent(
        `已替换 ${Array.from(MOCK_EDIT_TEXT).length} 字`,
      );
      const rows = await recentRows();
      const newest = firstRow(rows);
      expect(newest).toHaveTextContent(MOCK_EDIT_TEXT);
      const kinds = () =>
        within(screen.getByTestId("home-recent"))
          .getAllByTestId("home-kind")
          .map((kind) => kind.dataset.kind);
      expect(within(newest).getByRole("img", { name: "编辑" })).toBeInTheDocument();
      expect(kinds().filter((kind) => kind === "edit")).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      await untilReady();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a home take reads as one on the home page and its phase line is the answer card's second row, with the pill off too; nothing joins the recent results (section 36)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { backend } = renderApp({
        mock: {
          ...liveClock(),
          settings: { home: { url: "http://192.168.1.20:8123" }, overlay: "off" },
          home: { tokenSaved: true },
        },
      });
      await untilReady();
      const before = backend.peek().history_recent.length;
      const homeEdge = async (pressed: boolean) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed, source: "hotkey", purpose: "home" });
        });
      };
      await homeEdge(true);
      expect(screen.getByTestId("home-phase")).toHaveTextContent(/正在听家居指令… 00:0\d/);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 1000);
      });
      await homeEdge(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent("正在交给 Home Assistant…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_HOME_MS);
      });
      const phase = screen.getByTestId("home-phase");
      expect(phase).toHaveTextContent("已打开客厅的灯 · 成功：客厅、吸顶灯");
      expect(phase).not.toHaveClass("text-fn-warn-text");
      expect(backend.peek().history_recent).toHaveLength(before);
      // An answer Home Assistant did not carry out reads in the danger colour.
      backend.setHome({
        answer: { ...MOCK_HOME_ANSWER, success: [], failed: MOCK_HOME_ANSWER.success },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_FAILED_DWELL_MS);
      });
      await homeEdge(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 1000);
      });
      await homeEdge(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_HOME_MS);
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent(
        "已打开客厅的灯 · 未成功：客厅、吸顶灯",
      );
      expect(screen.getByTestId("home-phase")).toHaveClass("text-fn-warn-text");
    } finally {
      vi.useRealTimers();
    }
  });

  it("取消 during listening discards the recording; a failed run shows the reason", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({ mock: liveClock() });
      await untilReady();
      const before = backend.peek().history_recent.length;
      await user.click(screen.getByRole("button", { name: "开始录音" }));
      await user.click(screen.getByRole("button", { name: /^取消( ?Esc)?$/ }));
      expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
      expect(screen.getByTestId("home-phase")).toHaveTextContent("已取消");
      expect(backend.peek().history_recent).toHaveLength(before);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      await user.click(screen.getByRole("button", { name: "开始录音" }));
      act(() => {
        backend.simulateDictationFailed("没有听到声音");
      });
      expect(screen.getByTestId("home-phase")).toHaveTextContent("失败 · 没有听到声音");
      expect(screen.getByTestId("home-phase")).toHaveClass("text-fn-warn-text");
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: in 边说边识别 and 边说边输入 the take's note says the rest is recognised whole after the release, not that the text is unaffected (docs/dictation.md §12)", async () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: a streaming take's live session
    // writes its text, so when it stops the text is not unaffected: the rest is recognised whole
    // once the key is released (`LiveText.streaming`).
    for (const output_mode of ["streaming_final", "live_inject"] as const) {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { engines: { ...defaultEngineSettings(), output_mode } },
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_758_600_000,
          },
        },
      });
      const { unmount } = renderApp({ backend });
      await screen.findByTestId("home-engine");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      act(() => {
        backend.simulateLiveDegraded("live tap overrun");
      });
      expect(await screen.findByTestId("home-live-degraded")).toHaveTextContent(
        "实时识别已中断 · 录音结束后改用整段识别补齐",
      );
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      unmount();
      backend.destroy();
    }
  });

  it("regression: the engine card shows the 实时预览 chip while the pill would show live words (preview_source) and a one-line note when the live preview degraded; the local model name follows the core", async () => {
    const backend = new MockBackend({
      now: () => Date.now(),
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
        "qwen3-asr-0.6b": {
          kind: "installed",
          path: "~/.local/share/voltip/models/qwen3-asr-0.6b",
          installed_at: 1_758_600_000,
        },
      },
    });
    renderApp({ backend });
    const engine = await screen.findByTestId("home-engine");
    expect(backend.peek().engines.preview_source).toBe("local");
    // The card paints with the empty state until `core_state` answers: wait for the chip that
    // state brings (a full parallel run on 2026-11-24 read the card before it had arrived).
    expect(await within(engine).findByTestId("home-live-preview")).toHaveTextContent("实时预览");
    expect(screen.queryByTestId("home-live-degraded")).toBeNull();
    // The note appears only while the take is listening with a degraded preview, and names no
    // error: the final text is unaffected.
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    expect(screen.queryByTestId("home-live-degraded")).toBeNull();
    act(() => {
      backend.simulateLiveDegraded("live tap overrun: the decoder fell behind the microphone");
    });
    const note = screen.getByTestId("home-live-degraded");
    expect(note).toHaveTextContent("实时预览已中断 · 最终文本不受影响");
    expect(note).toHaveAttribute(
      "title",
      "live tap overrun: the decoder fell behind the microphone",
    );
    expect(screen.queryByText("正在处理")).toBeNull();
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    expect(screen.queryByTestId("home-live-degraded")).toBeNull();
    // docs/dictation.md section 11.10: 服务商的实时文字 off keeps the local model's chip; 本地模型预览
    // off drops it; local mode shows the core's tier name.
    await act(async () => {
      await backend.invoke("settings_set_engines", {
        engines: { ...backend.peek().settings.engines, provider_preview: false },
      });
    });
    expect(within(engine).getByTestId("home-live-preview")).toBeInTheDocument();
    await act(async () => {
      await backend.invoke("settings_set_engines", {
        engines: {
          ...backend.peek().settings.engines,
          asr_provider: "local",
          local_preview: false,
        },
      });
    });
    expect(within(engine).queryByTestId("home-live-preview")).toBeNull();
    expect(within(engine).getByText("均衡")).toBeInTheDocument();
    expect(within(engine).getByText("本地")).toBeInTheDocument();
  });

  it("regression: changing the hotkey updates the 听写 card's keycaps immediately", async () => {
    const { backend } = renderApp();
    const keys = await screen.findByTestId("home-hotkey");
    expect(keys).toHaveAccessibleName("Ctrl Alt Space");
    expect([...keys.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual([
      "Ctrl",
      "Alt",
      "Space",
    ]);
    await act(async () => {
      await backend.invoke("settings_set_hotkey", { hotkey: "Ctrl+Shift+D" });
    });
    expect(screen.getByTestId("home-hotkey")).toHaveAccessibleName("Ctrl Shift D");
    expect(
      [...screen.getByTestId("home-hotkey").querySelectorAll("kbd")].map((k) => k.textContent),
    ).toEqual(["Ctrl", "Shift", "D"]);
    // Nothing on the page still shows the fixture chord.
    expect(screen.getByTestId("page-home").textContent).not.toContain("Ctrl Alt Space");
  });

  // Windows 0.3.3 stayed at 「语音模型尚未就绪 · 正在启动」. Reproduce a first core_state read that
  // takes longer than the window waits for it (`SETUP_GUIDE_WAIT_MS`) and is refused then; let the
  // full state arrive after that, with the real provider issue.
  it.each([
    ["zh-CN", "暂时无法读取语音模型状态，正在重试…"],
    ["zh-TW", "暫時無法讀取語音模型狀態，正在重試…"],
    ["en", "Can't read speech model status. Retrying…"],
  ] as const)(
    "regression: Home shows a safe retry message until engines arrive (%s)",
    async (locale, retrying) => {
      const { t } = createTranslator(locale);
      const backend = new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      });
      let refuse: (reason: Error) => void = () => undefined;
      vi.spyOn(backend, "getState").mockReturnValue(
        new Promise((_, reject) => {
          refuse = reject;
        }),
      );
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { container } = renderApp({ backend, systemLanguage: locale });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SETUP_GUIDE_WAIT_MS);
      });
      const phase = screen.getByTestId("home-phase");
      expect(phase).toHaveTextContent(t("home.blocked.waitingCore"));
      act(() => {
        refuse(new Error("/private/config: sensitive-detail"));
      });
      await waitFor(() => expect(phase).toHaveTextContent(retrying));
      expect(phase).toHaveAttribute("title", retrying);
      expect(screen.getByTestId("home-start")).toHaveAttribute("title", retrying);
      expect(screen.getByTestId("home-start")).toBeDisabled();
      expect(container.innerHTML).not.toMatch(/private\/config|sensitive-detail/);

      act(() => backend.publish({ ...backend.peek(), type: "state" }));
      expect(phase).toHaveTextContent(t("engines.issue.key_missing"));
      expect(phase).not.toHaveTextContent(retrying);
    },
  );

  it("blocks dictation with a plain reason when the recognition provider has no key, and shows the empty state without history", async () => {
    renderApp({
      backend: new MockBackend({
        history: [],
        settings: {
          hotkey: "Ctrl+Alt+Space",
          engines: { ...defaultEngineSettings(), asr_provider: "groq" },
        },
      }),
    });
    expect(await screen.findByRole("heading", { name: "还不能开始听写" })).toBeInTheDocument();
    const start = screen.getByRole("button", { name: "开始录音" });
    expect(start).toBeDisabled();
    // The reason follows `state.engines`, which the backend reports asynchronously after the first
    // paint (until then the button says the core is still being awaited): wait for it explicitly.
    await waitFor(() => {
      expect(start).toHaveAttribute(
        "title",
        "语音识别服务商不可用：缺少密钥 · 请在「AI 与模型」的「语音模型」页配置",
      );
    });
    expect(screen.getByTestId("home-phase")).toHaveTextContent("缺少密钥");
    expect(screen.getByTestId("home-phase")).toHaveClass("text-fn-warn-text");
    // Nothing on the card invites a take that cannot start, and the service that is at fault says so.
    expect(screen.getByTestId("home-mic-caption")).toHaveTextContent("暂不可用");
    for (const mode of ["talk", "translate", "ask"])
      expect(screen.getByTestId(`home-mode-${mode}`)).toHaveAttribute("data-idle", "true");
    const speech = within(screen.getByTestId("home-speech"));
    expect(speech.getByTestId("home-engine-missing")).toHaveTextContent("缺少密钥");
    expect(
      speech.getByTestId("home-engine-missing").querySelector("[data-tone='warn']"),
    ).not.toBeNull();
    expect(await screen.findByTestId("home-stats-empty")).toHaveTextContent("暂无记录");
    expect(screen.getByTestId("home-recent").querySelectorAll("[data-recent-row]")).toHaveLength(0);
    expect(within(screen.getByTestId("home-recent")).getByText("暂无记录")).toBeInTheDocument();
    expect(screen.getByText("按住 Ctrl Alt Space 说一句，松开即写入")).toBeInTheDocument();
    expect(await screen.findByText("Fifine K669 USB Microphone")).toBeInTheDocument();
  });

  it("regression: a service without its key is one press from the form that asks for it", async () => {
    const user = userEvent.setup();
    const settings = { engines: { ...defaultEngineSettings(), asr_provider: "groq" as const } };
    const { unmount } = renderApp({ mock: { settings } });
    await user.click(await screen.findByRole("button", { name: "填写密钥" }));
    expect(await screen.findByTestId("provider-asr-groq-detail")).toBeInTheDocument();
    unmount();
    // The page with every service is still there to choose another one.
    const second = renderApp({ mock: { settings } });
    await user.click(await screen.findByRole("button", { name: "打开「语音模型」" }));
    expect(await screen.findByTestId("speech-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-asr-groq-detail")).toBeNull();
    second.unmount();
    // A model on this computer that is not there is downloaded in its own drawer.
    renderApp({
      mock: { settings: { engines: { ...defaultEngineSettings(), asr_provider: "local" } } },
    });
    await user.click(await screen.findByRole("button", { name: "下载模型" }));
    expect(await screen.findByTestId("provider-asr-local-detail")).toBeInTheDocument();
  });

  it("regression: the title, the line under it and the empty-state hint follow settings.activation (docs/dictation.md §13)", async () => {
    const { backend } = renderApp({
      mock: { history: [], settings: { activation: "toggle" } },
    });
    await untilReady();
    const title = () => screen.getByTestId("home-guide").querySelector("h2")?.textContent;
    const hint = screen.getByTestId("home-phase");
    expect(title()).toBe("按一下 Ctrl+Alt+Space 开始说话");
    expect(hint).toHaveTextContent("再按一下结束，文字会写到光标所在的位置。");
    expect(screen.getByText("按一下 Ctrl Alt Space 开始，再按一下结束")).toBeInTheDocument();
    // The core switches the mode (settings event): title and hints follow at once.
    act(() => {
      backend.publish({
        type: "settings",
        ...backend.peek().settings,
        activation: "hold_or_toggle",
      });
    });
    await waitFor(() => expect(title()).toBe("按住 Ctrl+Alt+Space 说话"));
    expect(hint).toHaveTextContent(
      "松开即结束；短按可锁定录音，再按一下结束。文字会写到光标所在的位置。",
    );
    expect(screen.getByText("按住 Ctrl Alt Space 说话，短按锁定")).toBeInTheDocument();
    act(() => {
      backend.publish({ type: "settings", ...backend.peek().settings, activation: "hold" });
    });
    await waitFor(() => expect(hint).toHaveTextContent(/^松开即结束，文字会写到/));
    expect(screen.getByText("按住 Ctrl Alt Space 说一句，松开即写入")).toBeInTheDocument();
  });

  it("the guide says the text is only copied when the output mode is the clipboard", async () => {
    renderApp({
      mock: {
        settings: { engines: { ...defaultEngineSettings(), inject: "clipboard_only" } },
      },
    });
    await waitFor(() => {
      expect(screen.getByTestId("home-phase")).toHaveTextContent(
        "松开即结束，文字会复制到剪贴板。",
      );
    });
  });

  it("regression: the Bridge & MCP card is gone and nothing on the page names it", async () => {
    renderApp();
    const page = await screen.findByTestId("page-home");
    // Windows test 2026-09-25: Bridge & MCP is removed, nothing on the page may mention it.
    expect(page.textContent).not.toMatch(/Bridge|MCP|Claude Code|OpenCode|Hook/);
    expect(
      screen.queryByRole("button", { name: /复制 MCP 配置|复制 Hook 命令|待批准/ }),
    ).toBeNull();
  });

  // Measured at 1280 × 900: the page was 881 px high in the 852 px under the strip and scrolled.
  it("regression: in a low window the cards stand closer, and the compact density keeps its own padding", async () => {
    const was = window.innerHeight;
    const at = async (height: number) => {
      window.innerHeight = height;
      const { unmount } = renderApp();
      const page = await screen.findByTestId("page-home");
      const look = {
        low: page.classList.contains("gap-3") && page.classList.contains("pb-3"),
        padding: page.classList.contains("[--card-pad:18px]"),
        aside: screen.getByTestId("home-aside").classList.contains("gap-3"),
      };
      unmount();
      return look;
    };
    try {
      expect(await at(1000)).toEqual({ low: false, padding: false, aside: false });
      expect(await at(900)).toEqual({ low: true, padding: true, aside: true });
      localStorage.setItem("voltip.appearance", JSON.stringify({ density: "compact" }));
      expect(await at(900)).toEqual({ low: true, padding: false, aside: true });
    } finally {
      localStorage.removeItem("voltip.appearance");
      window.innerHeight = was;
    }
  });

  it("regression: home is fluid (no fixed-width panels)", async () => {
    renderApp();
    const page = await screen.findByTestId("page-home");
    expect(page).toHaveClass("mx-auto", "w-full", "max-w-(--desktop-page-width)", "p-6");
    // With few entries the two columns still end where the window does.
    expect(page).toHaveClass("min-h-full");
    expect(fixedSizeOffenders(page)).toEqual([]);
    for (const grid of page.querySelectorAll<HTMLElement>(".grid"))
      expect(grid.className).not.toMatch(/(?:^|\s)(?:lg:|xl:)?grid-cols-\[[^\]]*\d+px/);
  });

  it("the AI 润色 toggle writes settings_patch_engines and the card follows the core", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await untilReady();
    const card = screen.getByTestId("home-engine");
    await user.click(within(card).getByRole("switch", { name: /AI 润色 开/ }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(backend.peek().engines.refine_enabled).toBe(false);
    expect(within(card).getByRole("switch", { name: "AI 润色 关" })).not.toBeChecked();
    // Off, no text leaves for clean-up, and the card no longer says it does.
    expect(screen.queryByTestId("home-privacy")).toBeNull();
    // The row keeps naming the model.
    expect(within(card).getByTestId("home-refine-model")).toHaveTextContent("qwen3.8-27b");
    // 已关闭 beside it, and nothing asks for the polish back.
    expect(within(card).getByTestId("home-polish-state")).toHaveTextContent("已关闭");
    expect(within(card).queryByTestId("home-polish-setup")).toBeNull();
    // Each panel's 更多设置 opens its own page.
    await user.click(
      within(await openService(user, "polish")).getByRole("button", { name: "更多设置" }),
    );
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    await user.click(
      within(await openService(user, "speech")).getByRole("button", { name: "更多设置" }),
    );
    expect(await screen.findByTestId("page-speech")).toBeInTheDocument();
    expect(screen.getByTestId("speech-pane")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    await user.click(screen.getByRole("button", { name: "全部历史" }));
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
  });

  it("the engine card names the AI preset and its menu switches it (docs/dictation.md section 21)", async () => {
    const user = userEvent.setup();
    const weekly = {
      id: "7e57ab1e-0b0e-4c0d-9e5e-7e57ab1e0b0e",
      name: "周报",
      prompt: "整理成周报",
      created_at_ms: 1,
      updated_at_ms: 1,
    };
    const { backend } = renderApp({ mock: { presets: [weekly] } });
    await untilReady();
    const card = screen.getByTestId("home-engine");
    expect(within(card).getByTestId("home-engine-preset")).toHaveTextContent("校对");
    await user.click(within(card).getByRole("button", { name: "润色预设：校对" }));
    const menu = within(card).getByRole("menu", { name: "润色预设" });
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((i) => i.textContent),
    ).toEqual(["校对", "提示词优化", "要点整理", "书面语", "周报"]);
    await user.click(within(menu).getByRole("menuitemradio", { name: "周报" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_preset).toBe(weekly.id);
    });
    expect(within(card).getByRole("button", { name: "润色预设：周报" })).toBeInTheDocument();
    expect(within(card).getByTestId("home-engine-preset")).toHaveTextContent("周报");
    expect(within(card).getByTestId("home-engine-preset")).toHaveAttribute("data-user-text");
    // With AI polish off the menu stays and says so on hover.
    await user.click(within(card).getByRole("switch", { name: /AI 润色 开/ }));
    await waitFor(() => {
      expect(backend.peek().engines.refine_enabled).toBe(false);
    });
    expect(within(card).getByRole("button", { name: "润色预设：周报" })).toHaveAttribute(
      "title",
      "AI 润色 关",
    );
    // 管理预设… opens the presets of the 润色与问答模型 page.
    await user.click(within(card).getByRole("button", { name: "润色预设：周报" }));
    await user.click(within(card).getByRole("menuitem", { name: "管理预设…" }));
    expect(await screen.findByTestId("presets-section")).toBeInTheDocument();
  });

  it("the statistics, the way of talking, the speech panel and recent rows navigate on every platform", async () => {
    const user = userEvent.setup();
    renderApp({
      backend: new MockBackend({
        identity: { ...phoneIdentity(), platform: "macos" },
        now: () => Date.now(),
      }),
    });
    await untilReady();
    expect(screen.getByRole("button", { name: "开始录音" })).toBeEnabled();
    const count = async () => (await screen.findByTestId("home-stat-count")).closest("button");
    await user.click((await count()) ?? document.body);
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /首页/ }));
    // Settings open as a modal over the page (Shell); 更改说话方式 lands on 说话.
    await user.click(screen.getByTestId("home-activation"));
    const settings = screen.getByRole("dialog", { name: "设置" });
    expect(within(settings).getByRole("tab", { name: "说话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    // The speech service opens in place, named by what it runs on; 更多设置 leads to the page.
    expect(screen.getByTestId("home-speech-open")).toHaveAccessibleName(
      "语音识别：Qwen3-ASR-1.7B，展开",
    );
    await user.click(within(await openService(user, "speech")).getByTestId("home-speech-more"));
    expect(await screen.findByTestId("page-speech")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    (await count())?.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /首页/ }));
    const latency = (await recentRows()).find((r) => /latency report/.test(r.textContent ?? ""));
    if (latency === undefined) throw new Error("fixture");
    await user.click(within(latency).getByTestId("home-row-open"));
    await user.click(await screen.findByTestId("home-row-history"));
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    // The recent row's id pre-selects it in the history detail.
    expect(screen.getByTestId("entry-text")).toHaveTextContent(/attach the latency report/);
  });
});

describe("Home page · time saved (docs/dictation.md section 4.5)", () => {
  it("explains the 1.9 factor and its source in the 计算依据 popover beside the time saved", async () => {
    const user = userEvent.setup();
    renderApp();
    await untilReady();
    const basis = await screen.findByRole("button", { name: "计算依据" });
    expect(screen.getByTestId("home-stats")).toContainElement(basis);
    await user.click(basis);
    const panel = screen.getByRole("dialog", { name: "计算依据" });
    for (const text of [
      "节省时间 = 说话时长 × 1.9",
      zhT.t("home.stats.basis.source"),
      zhT.t("home.stats.basis.scope"),
    ])
      expect(panel).toHaveTextContent(text);
    // This history's own numbers: typing it, saying it, and the difference.
    expect(
      within(panel)
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual(["打字约需", "说话用时", "节省时间"]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "计算依据" })).toBeNull();
    expect(basis).toHaveFocus();
  });
});
