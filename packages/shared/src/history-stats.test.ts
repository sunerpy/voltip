import { createTranslator } from "./i18n";
import { formatDuration } from "./labels";
import { MockBackend } from "./mock-backend";
import type { HistoryEntry } from "./schema";
import {
  DESKTOP_HISTORY_FILTERS,
  HISTORY_FILTERS,
  HISTORY_FILTER_LABELS,
  HISTORY_RANGES,
  HISTORY_SHOWS,
  type HistoryChoice,
  type HistoryFilter,
  OWN_PHONE_HISTORY_FILTERS,
  SAVED_TIME_FACTOR,
  SPEED_MIN_SPOKEN_MS,
  STATS_PERIODS,
  type StatsPeriod,
  charsPerMinute,
  clockLabel,
  dayDiff,
  dayLabel,
  emptyChoiceHint,
  emptyHomeStats,
  entryLatencyMs,
  groupByDay,
  historyChoice,
  historyChoiceArgs,
  historyChoiceLabel,
  historyFilterLabel,
  historyQueryArgs,
  historyRangeLabel,
  homeStats,
  isHistoryFilter,
  isStatsPeriod,
  periodBoundaries,
  periodStats,
  recentTimeLabel,
  startOfDay,
  startOfMonth,
  startOfWeek,
  statsBoundaries,
  textChars,
  todayLabel,
} from "./history-stats";

/** Local Thursday 2026-09-24 12:00 — noon keeps every offset below inside a predictable day. */
const NOW = new Date(2026, 8, 24, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function entry(overrides: Partial<HistoryEntry> & { at_ms: number }): HistoryEntry {
  return {
    id: `id-${overrides.at_ms}`,
    raw_text: "raw",
    text: "十个字十个字十个字十",
    refined: true,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    refine_model: "qwen/qwen3.8-27b",
    duration_ms: 6000,
    asr_ms: 400,
    refine_ms: 300,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
    ...overrides,
  };
}

const ENTRIES: HistoryEntry[] = [
  entry({ at_ms: NOW - HOUR, starred: true }),
  entry({ at_ms: NOW - 3 * HOUR, text: "abc", refined: false, refine_ms: undefined, asr_ms: 800 }),
  entry({ at_ms: NOW - DAY, outcome: { kind: "clipboard", reason: "焦点丢失" } }),
  // Monday of this week is 2026-09-21; two days ago is Tuesday, still this week and month.
  entry({ at_ms: NOW - 2 * DAY, outcome: { kind: "failed", reason: "ASR 500" } }),
  // Last week (Thursday 2026-09-17): in the month, not the week.
  entry({ at_ms: NOW - 7 * DAY }),
  // 2026-08-30: neither this week nor this month, but within the six weeks the core is asked for.
  entry({ at_ms: NOW - 25 * DAY }),
  // Far outside those six weeks: the total only.
  entry({ at_ms: NOW - 60 * DAY }),
];

describe("history stats", () => {
  /** What the home page shows for `ENTRIES`: the core's answer (the mock has its semantics). */
  async function statsOf(entries: HistoryEntry[]) {
    const backend = new MockBackend({ history: entries });
    const boundaries = statsBoundaries(NOW);
    const stats = homeStats(await backend.historyStats(boundaries), boundaries, NOW);
    backend.destroy();
    return stats;
  }

  it("buckets today / this week / this month / total by the local calendar", async () => {
    const stats = await statsOf(ENTRIES);
    expect(stats.today.count).toBe(2);
    expect(stats.today.rawChars).toBe(3 + 3);
    expect(stats.today.spokenMs).toBe(12_000);
    expect(stats.today.savedMs).toBe(Math.round(12_000 * SAVED_TIME_FACTOR));
    // (400 + 300 + 800) / 2 = 750
    expect(stats.today.latencyMs).toBe(750);
    expect(stats.week.count).toBe(4);
    expect(stats.month.count).toBe(5);
    expect(stats.total.count).toBe(7);
    expect(stats.total.rawChars).toBe(3 * 7);
    // "raw" → the ten-character text: every character changed, and seven more added.
    expect(stats.today.correctedChars).toBe(10 + 3);
    expect(emptyHomeStats().today).toEqual({
      count: 0,
      rawChars: 0,
      correctedChars: 0,
      spokenMs: 0,
      savedMs: 0,
      latencyMs: undefined,
    });
    // Monday five weeks back to tomorrow, local midnights (a Thursday: 35 + 3 + 1 days).
    const boundaries = statsBoundaries(NOW);
    expect(boundaries).toHaveLength(40);
    expect(new Date(boundaries[0] ?? 0).getDay()).toBe(1);
    expect(boundaries.at(-1)).toBe(startOfDay(NOW) + 24 * HOUR);
  });

  it("filters by tile, star and outcome; recognises filter names", async () => {
    const backend = new MockBackend({ history: ENTRIES });
    const ids = async (f: HistoryFilter) =>
      (await backend.historyQuery({ ...historyQueryArgs(f, "", NOW), limit: 100 })).entries.map(
        (e) => e.id,
      );
    expect(await ids("all")).toHaveLength(7);
    expect(await ids("today")).toHaveLength(2);
    expect(await ids("week")).toHaveLength(4);
    expect(await ids("month")).toHaveLength(5);
    expect(await ids("starred")).toEqual([`id-${NOW - HOUR}`]);
    expect(await ids("failed")).toHaveLength(2);
    // The last 7 and 30 days are the statistics' spans, today included.
    for (const [filter, period] of [
      ["last7", "week"],
      ["last30", "month"],
    ] as const) {
      expect(historyQueryArgs(filter, "", NOW)).toEqual({
        sinceMs: periodBoundaries(period, NOW)[0],
      });
      expect(isHistoryFilter(filter)).toBe(true);
    }
    expect(await ids("last7")).toHaveLength(4);
    expect(await ids("last30")).toHaveLength(6);
    expect(historyQueryArgs("today", " abc ", NOW)).toEqual({
      query: " abc ",
      sinceMs: startOfDay(NOW),
    });
    expect(historyQueryArgs("all", "  ", NOW)).toEqual({});
    expect(isHistoryFilter("today")).toBe(true);
    expect(isHistoryFilter("ask")).toBe(true);
    expect(isHistoryFilter("r1")).toBe(false);
    expect(isHistoryFilter(undefined)).toBe(false);
    backend.destroy();
  });

  it("regression: translations and questions can be listed on their own", async () => {
    const backend = new MockBackend({
      history: [
        entry({ at_ms: NOW, id: "dictation" }),
        entry({ at_ms: NOW - 1, id: "translate", kind: "translate", output_language: "en" }),
        entry({ at_ms: NOW - 2, id: "ask", kind: "ask", outcome: { kind: "answered" } }),
      ],
    });
    const ids = async (f: HistoryFilter, query = "") => {
      const page = await backend.historyQuery({ ...historyQueryArgs(f, query, NOW), limit: 100 });
      return [page.matching, ...page.entries.map((e) => e.id)];
    };
    expect(await ids("translate")).toEqual([1, "translate"]);
    expect(await ids("ask")).toEqual([1, "ask"]);
    expect(await ids("ask", "不在里面")).toEqual([0]);
    expect(["translate", "ask"].map((f) => HISTORY_FILTER_LABELS[f as HistoryFilter])).toEqual([
      "翻译",
      "AI 助手",
    ]);
    // The statistics' spans of whole days are a computer's own history page's, among the spans.
    expect(DESKTOP_HISTORY_FILTERS).toEqual([
      ...HISTORY_FILTERS.slice(0, 4),
      "last7",
      "last30",
      ...HISTORY_FILTERS.slice(4),
    ]);
    // A phone's own takes are dictations: the two are offered for a computer's history only.
    expect(HISTORY_FILTERS.slice(-2)).toEqual(["translate", "ask"]);
    expect(OWN_PHONE_HISTORY_FILTERS).toEqual(HISTORY_FILTERS.slice(0, -2));
    backend.destroy();
  });

  it("a span of time and what is shown hold together on the computer's history page", async () => {
    const backend = new MockBackend({
      history: [
        entry({ at_ms: NOW, id: "today" }),
        entry({ at_ms: NOW - 1, id: "today-star", starred: true }),
        entry({ at_ms: NOW - 2, id: "today-ask", kind: "ask", outcome: { kind: "answered" } }),
        entry({ at_ms: NOW - 40 * 24 * HOUR, id: "old-star", starred: true }),
        entry({ at_ms: NOW - 40 * 24 * HOUR - 1, id: "old-ask", kind: "ask" }),
      ],
    });
    const ids = async (choice: HistoryChoice, query = "") =>
      (
        await backend.historyQuery({ ...historyChoiceArgs(choice, query, NOW), limit: 100 })
      ).entries.map((e) => e.id);
    expect(await ids({ range: "all", show: "all" })).toHaveLength(5);
    expect(await ids({ range: "last30", show: "all" })).toEqual([
      "today",
      "today-star",
      "today-ask",
    ]);
    expect(await ids({ range: "all", show: "starred" })).toEqual(["today-star", "old-star"]);
    expect(await ids({ range: "today", show: "starred" })).toEqual(["today-star"]);
    expect(await ids({ range: "last7", show: "ask" })).toEqual(["today-ask"]);
    expect(historyChoiceArgs({ range: "today", show: "failed" }, " abc ", NOW)).toEqual({
      query: " abc ",
      sinceMs: startOfDay(NOW),
      failed: true,
    });
    // Every filter there was is one of the two, and a name in a route is still understood.
    expect(new Set([...HISTORY_RANGES, ...HISTORY_SHOWS])).toEqual(
      new Set(DESKTOP_HISTORY_FILTERS),
    );
    expect(historyChoice("last7")).toEqual({ range: "last7", show: "all" });
    expect(historyChoice("ask")).toEqual({ range: "all", show: "ask" });
    expect(historyChoice("some-id")).toEqual({ range: "all", show: "all" });
    expect(historyChoice(undefined)).toEqual({ range: "all", show: "all" });
    expect(HISTORY_RANGES.map((range) => historyRangeLabel(range))).toEqual([
      "全部时间",
      "今天",
      "本周",
      "本月",
      "最近 7 天",
      "最近 30 天",
    ]);
    expect(historyChoiceLabel({ range: "last7", show: "ask" })).toBe("最近 7 天 · AI 助手");
    expect(historyChoiceLabel({ range: "last7", show: "all" })).toBe("最近 7 天");
    expect(historyChoiceLabel({ range: "all", show: "starred" })).toBe("已收藏");
    expect(historyChoiceLabel({ range: "all", show: "all" })).toBe("全部");
    // What an empty list says: another span where one is chosen, else what the list is for.
    expect(emptyChoiceHint({ range: "today", show: "ask" })).toBe("可选择其他时间范围。");
    expect(emptyChoiceHint({ range: "all", show: "ask" })).toBe(
      "交给 AI 助手的问题和结果会出现在这里。",
    );
    expect(emptyChoiceHint({ range: "all", show: "starred" })).toBe("在任意一条上点 ★ 收藏。");
    expect(emptyChoiceHint({ range: "all", show: "failed" })).toBe(
      "没有写入应用的结果会出现在这里。",
    );
    backend.destroy();
  });

  it("labels days, clocks and spoken time in local time", () => {
    expect(clockLabel(NOW)).toBe("12:00:00");
    expect(dayLabel(NOW - HOUR, NOW)).toBe("今天 · 9月24日星期四");
    expect(dayLabel(NOW - DAY, NOW)).toBe("昨天 · 9月23日星期三");
    expect(dayLabel(NOW - 2 * DAY, NOW)).toBe("9月22日星期二");
    expect(todayLabel(NOW)).toBe("今天 · 09-24 周四");
    // English goes through Intl.DateTimeFormat("en-US") with Today / Yesterday from the dictionary.
    expect(dayLabel(NOW - HOUR, NOW, "en")).toBe("Today · Thu, Sep 24");
    expect(dayLabel(NOW - DAY, NOW, "en")).toBe("Yesterday · Wed, Sep 23");
    expect(dayLabel(NOW - 2 * DAY, NOW, "en")).toBe("Tue, Sep 22");
    expect(todayLabel(NOW, "en")).toBe("Today · 09-24 Thu");
    // Regression (English screenshot 2026-09-25): "Yesterday 12:00" overflowed the 104 px time
    // column and rendered as "Yesterday …"; English uses the date form, which fits like the rest.
    expect(recentTimeLabel(NOW - DAY, NOW, "en")).toBe("9-23 12:00");
    expect(recentTimeLabel(NOW - DAY, NOW, "en").length).toBeLessThanOrEqual(10);
    expect(groupByDay([], NOW, "en")).toEqual([]);
    expect(historyFilterLabel("starred")).toBe("已收藏");
    expect(historyFilterLabel("starred", createTranslator("en").t)).toBe("Starred");
    expect(HISTORY_FILTER_LABELS.failed).toBe("未写入");
    expect(recentTimeLabel(NOW - HOUR, NOW)).toBe("11:00:00");
    expect(recentTimeLabel(NOW - DAY, NOW)).toBe("昨天 12:00");
    expect(recentTimeLabel(NOW - 2 * DAY, NOW)).toBe("9-22 12:00");
    expect(formatDuration(227_000)).toBe("3 分 47 秒");
    expect(formatDuration(0)).toBe("0 秒");
    expect(textChars("👍a中")).toBe(3);
    expect(entryLatencyMs(entry({ at_ms: NOW, refine_ms: undefined }))).toBe(400);
  });

  it("groups newest-first rows by local day and computes calendar boundaries", () => {
    const groups = groupByDay(ENTRIES.slice(0, 4), NOW);
    expect(groups.map((g) => [g.day, g.items.length])).toEqual([
      ["今天 · 9月24日星期四", 2],
      ["昨天 · 9月23日星期三", 1],
      ["9月22日星期二", 1],
    ]);
    expect(startOfDay(NOW)).toBe(new Date(2026, 8, 24).getTime());
    expect(startOfWeek(NOW)).toBe(new Date(2026, 8, 21).getTime());
    expect(startOfWeek(new Date(2026, 8, 20, 23).getTime())).toBe(new Date(2026, 8, 14).getTime());
    expect(startOfMonth(NOW)).toBe(new Date(2026, 8, 1).getTime());
    expect(dayDiff(NOW, NOW - 3 * DAY)).toBe(3);
    expect(dayDiff(NOW - HOUR, NOW)).toBe(0);
  });

  it("asks for the hours of today, the last 7 and 30 days, and the last 12 months, all inside what the core takes", () => {
    const local = (ms: number) => {
      const d = new Date(ms);
      return `${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}`;
    };
    const ends = (period: StatsPeriod) => {
      const all = periodBoundaries(period, NOW);
      return [all.length, local(all[0] ?? 0), local(all.at(-2) ?? 0), local(all.at(-1) ?? 0)];
    };
    expect(ends("today")).toEqual([25, "9-24 0", "9-24 23", "9-25 0"]);
    expect(ends("week")).toEqual([8, "9-18 0", "9-24 0", "9-25 0"]);
    expect(ends("month")).toEqual([31, "8-26 0", "9-24 0", "9-25 0"]);
    expect(ends("all")).toEqual([13, "10-1 0", "9-1 0", "10-1 0"]);
    // A day that ends a month, where a month back has no such day.
    const oct31 = new Date(2026, 9, 31, 9).getTime();
    expect(periodBoundaries("all", oct31).map((ms) => new Date(ms).getDate())).toEqual(
      Array.from({ length: 13 }, () => 1),
    );
    // The clocks change: whatever the hours of the day are, the boundaries increase.
    for (let day = 0; day < 366; day += 1) {
      const all = periodBoundaries("today", new Date(2026, 0, 1 + day, 12).getTime());
      expect(all.every((ms, i) => i === 0 || ms > (all[i - 1] ?? 0))).toBe(true);
    }
    expect(STATS_PERIODS.filter(isStatsPeriod)).toHaveLength(4);
    expect(isStatsPeriod("year")).toBe(false);
  });

  it("sums a period from its bars, and the whole history from everything kept", async () => {
    const at = (month: number, day: number, hour: number) =>
      new Date(2026, month - 1, day, hour).getTime();
    const one = (id: number, at_ms: number, duration_ms: number): HistoryEntry =>
      entry({ id: `00000000-0000-4000-8000-00000000000${id}`, at_ms, duration_ms });
    const backend = new MockBackend({
      now: () => NOW,
      history: [
        one(1, at(9, 24, 9), 60_000),
        one(2, at(9, 24, 9), 60_000),
        one(3, at(9, 18, 8), 60_000),
        one(4, at(8, 26, 8), 60_000),
        one(5, at(5, 2, 8), 60_000),
        // Older than the chart.
        one(6, new Date(2024, 2, 2).getTime(), 60_000),
      ],
    });
    const read = async (period: StatsPeriod) => {
      const boundaries = periodBoundaries(period, NOW);
      return periodStats(period, await backend.historyStats(boundaries), boundaries);
    };
    const today = await read("today");
    expect(today.total.count).toBe(2);
    expect(today.bars.map((b) => b.count).indexOf(2)).toBe(9);
    expect(today.total.savedMs).toBe(Math.round(120_000 * SAVED_TIME_FACTOR));
    expect((await read("week")).total.count).toBe(3);
    expect((await read("month")).total.count).toBe(4);
    const all = await read("all");
    expect(all.total.count).toBe(6);
    // The chart starts with the first month of the last twelve that has something: May … September
    // would be five, so April is there too.
    expect(all.bars.map((b) => [new Date(b.from).getMonth() + 1, b.count])).toEqual([
      [4, 0],
      [5, 1],
      [6, 0],
      [7, 0],
      [8, 1],
      [9, 3],
    ]);
  });

  it("an empty history has six empty months, and no speed", () => {
    const boundaries = periodBoundaries("all", NOW);
    const none = { count: 0, raw_chars: 0, corrected_chars: 0, spoken_ms: 0, latency_ms: 0 };
    const stats = periodStats(
      "all",
      { buckets: Array.from({ length: 12 }, () => none), total: none },
      boundaries,
    );
    expect(stats.bars).toHaveLength(6);
    expect(stats.total.count).toBe(0);
    expect(charsPerMinute(stats.total)).toBeUndefined();
  });

  it("regression: a few words over a moment of speech are no average speed", () => {
    // 12 characters in 300 ms would read 2,400 a minute.
    expect(charsPerMinute({ rawChars: 12, spokenMs: 300 })).toBeUndefined();
    expect(charsPerMinute({ rawChars: 100, spokenMs: SPEED_MIN_SPOKEN_MS - 1 })).toBeUndefined();
    expect(charsPerMinute({ rawChars: 120, spokenMs: SPEED_MIN_SPOKEN_MS })).toBe(240);
    expect(charsPerMinute({ rawChars: 460_000, spokenMs: 32 * 3_600_000 })).toBe(240);
  });
});
