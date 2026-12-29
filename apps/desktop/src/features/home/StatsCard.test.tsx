import type { HistoryEntry } from "@voltip/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A Tuesday afternoon. */
const NOW = new Date(2026, 9, 13, 15, 30).getTime();

let made = 0;
function take(at_ms: number, duration_ms: number, text: string): HistoryEntry {
  made += 1;
  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
    at_ms,
    raw_text: text,
    text,
    refined: false,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    duration_ms,
    asr_ms: 100,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
  };
}

const HISTORY = [
  take(NOW - 20 * MINUTE, 2 * MINUTE, "字".repeat(480)),
  take(NOW - 3 * DAY, 4 * MINUTE, "字".repeat(1000)),
  take(NOW - 20 * DAY, 10 * MINUTE, "字".repeat(2000)),
  take(NOW - 100 * DAY, 60 * MINUTE, "字".repeat(12_000)),
];

const app = (history: HistoryEntry[] = HISTORY, history_on = true) =>
  renderApp({
    mock: {
      now: () => NOW,
      history,
      settings: { history: { enabled: history_on, keep: 500 } },
    },
  });

/** The page dates its own spans by the wall clock. */
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

const type = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
const figure = (id: string) => screen.getByTestId(`home-stat-${id}`);
const settled = (saved: string) =>
  waitFor(() => {
    expect(figure("saved")).toHaveTextContent(saved);
  });
const bars = () =>
  [...screen.getByTestId("home-stats-chart").querySelectorAll<HTMLElement>("[data-bar]")].map(
    (bar) => Number(bar.dataset.saved) / MINUTE,
  );

describe("the statistics (docs/dictation.md §4.5)", () => {
  it("begins with the whole history, and each of the five numbers has its icon and its name", async () => {
    app();
    // 76 minutes of speech × 1.9.
    await settled("2 小时 24 分");
    expect(screen.getByRole("radio", { name: "累计" })).toBeChecked();
    expect(figure("spoken")).toHaveTextContent("1 小时 16 分");
    // Counted short from ten thousand on, in full on hover.
    expect(figure("chars")).toHaveTextContent("1.5万 字");
    expect(figure("chars").closest("[title]")).toHaveAttribute("title", "15,480 字");
    expect(figure("speed")).toHaveTextContent("204 字/分钟");
    expect(figure("count")).toHaveTextContent("4 次");
    const card = screen.getByTestId("home-stats");
    for (const [name, icon] of [
      ["节省时间", "hourglass"],
      ["说话时长", "clock"],
      ["输入字数", "text"],
      ["平均语速", "gauge"],
      ["听写次数", "wave"],
    ] as const) {
      expect(within(card).getByText(name)).toBeInTheDocument();
      expect(card.querySelector(`svg[data-icon="${icon}"]`)).not.toBeNull();
    }
  });

  // In the tall list the first value was 30 px and left-aligned, the other four
  // 19.5 px and right-aligned. Keep the explanation with the label, off the value.
  it("regression: time saved shares the value column with the other four figures", async () => {
    app();
    await settled("2 小时 24 分");
    for (const id of ["saved", "spoken", "chars", "speed", "count"]) {
      expect(figure(id)).toHaveClass("home-amount");
    }
    const label = screen.getByText("节省时间");
    expect(label.parentElement).toHaveClass("home-saved-detail");
    expect(label).toContainElement(screen.getByRole("button", { name: "计算依据" }));
    expect(label.nextElementSibling).toBe(figure("saved"));
    expect(figure("saved").closest("button")).toBeNull();
  });

  it("draws the time saved by month, by day and by hour, and names the bar pointed at", async () => {
    const user = type();
    app();
    await settled("2 小时 24 分");
    // Six months at least, the oldest with something first when there are more.
    expect(bars()).toEqual([0, 0, 114, 0, 19, 11.4]);
    expect(screen.getByText("每月节省时间")).toBeInTheDocument();
    const value = () => screen.getByTestId("home-stats-chart-value");
    expect(value()).toHaveTextContent(/^11 分 24 秒$/);
    const july = screen.getByTestId("home-stats-chart").querySelectorAll("[data-bar]")[2];
    if (july === undefined) throw new Error("bar");
    fireEvent.pointerEnter(july);
    expect(value()).toHaveTextContent(/^2026年7月 · 1 小时 54 分$/);

    await user.click(screen.getByRole("radio", { name: "7 天" }));
    await settled("11 分 24 秒");
    expect(bars()).toEqual([0, 0, 0, 7.6, 0, 0, 3.8]);
    expect(screen.getByText("每天节省时间")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "30 天" }));
    await settled("30 分 24 秒");
    expect(bars()).toHaveLength(30);

    await user.click(screen.getByRole("radio", { name: "今日" }));
    await settled("3 分 48 秒");
    expect(screen.getByText("每小时节省时间")).toBeInTheDocument();
    // Up to the hour it is, from the first with something, six hours at least.
    expect(bars()).toEqual([0, 0, 0, 0, 0, 3.8]);
  });

  // At 23:25 in a 960 × 1080 window, 24 full labels overlapped in 13
  // places on the 288 px axis. Every hour must still have a bar and a readout.
  it("regression: a full day spaces out the hour labels without dropping bars", async () => {
    const late = new Date(2026, 9, 13, 23, 25).getTime();
    vi.setSystemTime(late);
    window.localStorage.setItem("voltip.home.stats", "today");
    renderApp({
      mock: {
        now: () => late,
        history: Array.from({ length: 24 }, (_, i) =>
          take(late - i * 60 * MINUTE, 2 * MINUTE, "说话"),
        ),
      },
    });
    await waitFor(() => expect(figure("count")).toHaveTextContent("24 次"));
    const chart = screen.getByTestId("home-stats-chart");
    const labels = [...chart.querySelectorAll(".home-chart-axis > span")].map(
      (el) => el.textContent,
    );
    expect(bars()).toHaveLength(24);
    expect(labels.filter(Boolean)).toEqual(["0", "6", "12", "18", "23时"]);
    const unlabelled = chart.querySelectorAll("[data-bar]")[22];
    if (!unlabelled) throw new Error("bar");
    fireEvent.pointerEnter(unlabelled);
    expect(screen.getByTestId("home-stats-chart-value")).toHaveTextContent("22时");
  });

  // R3 at 2000 × 1203 gave each empty spacer 81 px and squeezed the
  // 231 px tall chart into a 151 px column beside the total.
  it("regression: the chart has a full row available without padding out the figures", async () => {
    app();
    await settled("2 小时 24 分");
    const chart = screen.getByTestId("home-stats-chart");
    const panel = chart.closest(".home-stats-panel");
    expect(chart.parentElement).toBe(panel);
    expect(panel?.children).toHaveLength(3);
    expect(panel?.querySelectorAll(":scope > :empty")).toHaveLength(0);
    expect(panel?.querySelector(".home-saved")).toContainElement(figure("saved"));
    const metrics = panel?.querySelector(".home-figures");
    for (const item of ["spoken", "speed", "chars", "count"]) {
      expect(metrics).toContainElement(screen.getByTestId("home-stat-" + item));
    }
    expect(chart.querySelectorAll("[data-bar]")).toHaveLength(6);
    expect(chart.querySelector(".home-chart-axis")?.children).toHaveLength(6);
    expect(chart.querySelector(".home-bars")).toHaveClass("flex-1");
  });

  it("remembers the span chosen for the next start", async () => {
    const user = type();
    const { unmount } = app();
    await settled("2 小时 24 分");
    await user.click(screen.getByRole("radio", { name: "7 天" }));
    await settled("11 分 24 秒");
    unmount();
    const second = app();
    await settled("11 分 24 秒");
    expect(screen.getByRole("radio", { name: "7 天" })).toBeChecked();
    second.unmount();
    // Something else in its place is as good as nothing.
    window.localStorage.setItem("voltip.home.stats", "fortnight");
    app();
    await settled("2 小时 24 分");
  });

  // Asia/Kolkata is 5:30 ahead: whole hours of the clock there are half hours of UTC, and rounding
  // the time down to a UTC hour at 00:10 lands on 23:30 of the day before.
  it("regression: today's numbers turn at the local midnight in a time zone half an hour off", async () => {
    vi.stubEnv("TZ", "Asia/Kolkata");
    try {
      const midnight = new Date(2026, 9, 13, 0, 10).getTime();
      expect(midnight % (60 * MINUTE)).toBe(40 * MINUTE);
      vi.setSystemTime(midnight);
      window.localStorage.setItem("voltip.home.stats", "today");
      const { backend } = renderApp({
        mock: {
          now: () => midnight,
          history: [
            take(midnight - 5 * MINUTE, 2 * MINUTE, "字".repeat(480)),
            take(midnight - 3 * 60 * MINUTE, 4 * MINUTE, "字".repeat(1000)),
          ],
        },
      });
      await waitFor(() => {
        expect(figure("count")).toHaveTextContent("1 次");
      });
      expect(figure("spoken")).toHaveTextContent("2 分");
      expect(backend.peek().history_total).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["今日", "今天", 1],
    ["7 天", "最近 7 天", 2],
    ["30 天", "最近 30 天", 3],
    ["累计", "全部时间", 4],
  ] as const)(
    "regression: the number of takes leads to the entries of its own span (%s)",
    async (name, filter, count) => {
      const user = type();
      app();
      await user.click(await screen.findByRole("radio", { name }));
      await waitFor(() => {
        expect(figure("count")).toHaveTextContent(`${count} 次`);
      });
      const open = figure("count").closest("button");
      if (open === null) throw new Error("the number is not a button");
      await user.click(open);
      const log = await screen.findByTestId("history-log");
      expect(within(log).getByRole("combobox", { name: "时间范围" })).toHaveDisplayValue(filter);
      expect(within(log).getByRole("radio", { name: "全部" })).toBeChecked();
      await waitFor(() => {
        expect(log.querySelectorAll("[data-entry-id]")).toHaveLength(count);
      });
    },
  );

  it("reads no speed from a few seconds of speech", async () => {
    app([take(NOW - MINUTE, 1000, "字".repeat(40))]);
    await settled("2 秒");
    // 40 characters in one second would be 2,400 a minute.
    expect(figure("speed")).toHaveTextContent(/^—$/);
    expect(figure("speed").closest("[title]")).toHaveAttribute(
      "title",
      "说话时长不足 30 秒，暂不计算平均语速。",
    );
  });

  it("says 暂无记录 for a span without a take, and that new takes are not counted while the history is off", async () => {
    const user = type();
    app([take(NOW - 3 * DAY, 4 * MINUTE, "字".repeat(1000))], false);
    await settled("7 分 36 秒");
    expect(screen.getByTestId("home-stats-off")).toHaveTextContent(
      "历史记录已关闭，新的听写不计入统计。",
    );
    await user.click(screen.getByRole("radio", { name: "今日" }));
    expect(await screen.findByTestId("home-stats-empty")).toHaveTextContent("暂无记录");
    expect(screen.queryByTestId("home-stats-chart")).toBeNull();
  });

  it("follows the history as a take is added or removed, without asking for the takes themselves", async () => {
    const { backend } = app();
    const query = vi.spyOn(backend, "historyQuery");
    await settled("2 小时 24 分");
    const newest = HISTORY[0];
    if (newest === undefined) throw new Error("fixture");
    await backend.invoke("history_delete", { id: newest.id });
    await waitFor(() => {
      expect(figure("count")).toHaveTextContent("3 次");
    });
    expect(query).not.toHaveBeenCalled();
  });
});
