// Pure helpers of the history pages and the desktop's home page, shared by the desktop and the
// phone (whose history is the desktop's): the home statistics from the core's `history_stats` (docs/dictation.md §4.5), the list filters as
// `history_query` arguments, the day grouping and the labels. Every calendar boundary is the local
// one, computed with `Date` so the numbers match what the user sees on the clock; `now` is
// injected so tests stay deterministic. Moved here from
// `apps/desktop/src/features/history/stats.ts`, which re-exports it.
import {
  DEFAULT_LOCALE,
  type Locale,
  type TFunction,
  formatDateTime,
  translate,
  zhT,
  localeFormat,
} from "./i18n";
import {
  HISTORY_LIMIT,
  type HistoryEntry,
  type HistoryQueryArgs,
  type HistoryStats,
  type HistoryStatsBucket,
} from "./schema";

/** The history retention choices the settings offer (all inside `HISTORY_MIN_KEEP..=HISTORY_LIMIT`),
 *  on the desktop and the phone. */
export const HISTORY_KEEP_OPTIONS = [500, 2000, 5000, 10_000, HISTORY_LIMIT] as const;

/** Saved time = speaking time × this (docs/dictation.md §4.5): in Ruan et al. 2016
 *  (arXiv:1608.07323) speech input was about 2.9 times as fast as typing on a phone (English 153
 *  vs 52 words per minute, Chinese 123 vs 43). */
export const SAVED_TIME_FACTOR = 1.9;

export interface HistoryBucket {
  count: number;
  /** Characters recognised (the transcript). */
  rawChars: number;
  /** Characters the clean-up changed. */
  correctedChars: number;
  /** Total recording time in this bucket. */
  spokenMs: number;
  /** `spokenMs × SAVED_TIME_FACTOR`, rounded. */
  savedMs: number;
  /** Mean ASR + refine latency, rounded; `undefined` when the bucket is empty. */
  latencyMs: number | undefined;
}

/** What the home page shows: dictations only (the core leaves out voice edits and what a phone
 *  typed or sent from its clipboard). */
export interface HomeStats {
  today: HistoryBucket;
  /** Since local Monday 00:00. */
  week: HistoryBucket;
  /** Since the 1st of the local month. */
  month: HistoryBucket;
  total: HistoryBucket;
}

/** The last 7 and the last 30 days, today included: the spans of the home page's statistics. */
export type HistorySpanFilter = "last7" | "last30";
/** The takes the history lists on their own besides the dictations (docs/dictation.md §39). */
export type HistoryKindFilter = "translate" | "ask";
export type HistoryFilter =
  | "today"
  | "week"
  | "month"
  | "all"
  | "starred"
  | "failed"
  | HistorySpanFilter
  | HistoryKindFilter;
/** The filters of a phone's own history: its takes are all dictations. */
export const OWN_PHONE_HISTORY_FILTERS: readonly HistoryFilter[] = [
  "all",
  "today",
  "week",
  "month",
  "starred",
  "failed",
];
/** The filters of a computer's history, there and in its copy on a phone. */
export const HISTORY_FILTERS: readonly HistoryFilter[] = [
  ...OWN_PHONE_HISTORY_FILTERS,
  "translate",
  "ask",
];
/** The filters the computer's own history page can be opened with; the statistics lead to a span. */
export const DESKTOP_HISTORY_FILTERS: readonly HistoryFilter[] = HISTORY_FILTERS.flatMap(
  (filter): HistoryFilter[] => (filter === "month" ? [filter, "last7", "last30"] : [filter]),
);
/** That page's filter is two choices which hold together: how far back the list goes… */
export const HISTORY_RANGES = ["all", "today", "week", "month", "last7", "last30"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];
/** …and which of the entries it shows. */
export const HISTORY_SHOWS = ["all", "starred", "failed", "translate", "ask"] as const;
export type HistoryShow = (typeof HISTORY_SHOWS)[number];
export interface HistoryChoice {
  range: HistoryRange;
  show: HistoryShow;
}

/** The choice a filter in a route stands for; everything for anything else (an entry's id). */
export function historyChoice(filter: string | undefined): HistoryChoice {
  return {
    range: HISTORY_RANGES.find((range) => range === filter) ?? "all",
    show: HISTORY_SHOWS.find((show) => show === filter) ?? "all",
  };
}

export function historyRangeLabel(range: HistoryRange, t: TFunction = zhT.t): string {
  return range === "all" ? t("history.filter.allTime") : historyFilterLabel(range, t);
}

/** The choice in words: `最近 7 天 · AI 助手`, or the one of the two that leaves something out. */
export function historyChoiceLabel({ range, show }: HistoryChoice, t: TFunction = zhT.t): string {
  if (range === "all") return historyFilterLabel(show, t);
  if (show === "all") return historyFilterLabel(range, t);
  return `${historyFilterLabel(range, t)} · ${historyFilterLabel(show, t)}`;
}

/** What an empty list says under a choice: another span to look in where one is chosen, else what
 *  the list is for. */
export function emptyChoiceHint({ range, show }: HistoryChoice, t: TFunction = zhT.t): string {
  if (range !== "all" || show === "all") return t("history.empty.rangeHint");
  if (show === "starred") return t("history.empty.starHint");
  if (show === "failed") return t("history.empty.failedHint");
  return t(`history.empty.kindHint.${show}`);
}
export function historyFilterLabel(filter: HistoryFilter, t: TFunction = zhT.t): string {
  return t(`history.filter.${filter}`);
}

/** Filter labels in the default locale; the page reads `historyFilterLabel(filter, t)`. */
export const HISTORY_FILTER_LABELS: Readonly<Record<HistoryFilter, string>> = {
  all: historyFilterLabel("all"),
  today: historyFilterLabel("today"),
  week: historyFilterLabel("week"),
  month: historyFilterLabel("month"),
  last7: historyFilterLabel("last7"),
  last30: historyFilterLabel("last30"),
  starred: historyFilterLabel("starred"),
  failed: historyFilterLabel("failed"),
  translate: historyFilterLabel("translate"),
  ask: historyFilterLabel("ask"),
};

/** What an empty list says under a filter: another span to look in, or what the list is for. */
export function emptyFilterHint(filter: HistoryFilter, t: TFunction = zhT.t): string {
  return filter === "translate" || filter === "ask"
    ? t(`history.empty.kindHint.${filter}`)
    : t("history.empty.rangeHint");
}

export function isHistoryFilter(value: string | undefined): value is HistoryFilter {
  return value !== undefined && (DESKTOP_HISTORY_FILTERS as readonly string[]).includes(value);
}

const DAY_MS = 86_400_000;
/** How many weeks of daily buckets `statsBoundaries` asks for: this week and the five before it,
 *  which always reach back to the start of this month. */
const STATS_WEEKS = 6;

/** Local midnight of the day containing `ms`. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local midnight of the Monday starting the week that contains `ms`. */
export function startOfWeek(ms: number): number {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** Local midnight of the 1st of the month containing `ms`. */
export function startOfMonth(ms: number): number {
  const d = new Date(startOfDay(ms));
  d.setDate(1);
  return d.getTime();
}

/** Local midnight `days` days before the day containing `ms`. */
function startOfDaysAgo(ms: number, days: number): number {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - days);
  return d.getTime();
}

/** Whole local days between two instants (DST-safe: rounds the 23 / 25 h days). */
export function dayDiff(later: number, earlier: number): number {
  return Math.round((startOfDay(later) - startOfDay(earlier)) / DAY_MS);
}

export function textChars(text: string): number {
  return Array.from(text).length;
}

export function entryLatencyMs(entry: HistoryEntry): number {
  return entry.asr_ms + (entry.refine_ms ?? 0);
}

/** The local midnights `history_stats` is asked for: from the Monday five weeks before this
 *  week's to tomorrow's (37 to 43 of them: one bucket per day, today's last). */
export function statsBoundaries(now: number): number[] {
  const out: number[] = [];
  const day = new Date(startOfWeek(now));
  day.setDate(day.getDate() - 7 * (STATS_WEEKS - 1));
  const tomorrow = new Date(startOfDay(now));
  tomorrow.setDate(tomorrow.getDate() + 1);
  while (day.getTime() <= tomorrow.getTime()) {
    out.push(day.getTime());
    day.setDate(day.getDate() + 1);
  }
  return out;
}

function toBucket(parts: readonly HistoryStatsBucket[]): HistoryBucket {
  const sum = (key: keyof HistoryStatsBucket) => parts.reduce((n, p) => n + p[key], 0);
  const count = sum("count");
  const spokenMs = sum("spoken_ms");
  return {
    count,
    rawChars: sum("raw_chars"),
    correctedChars: sum("corrected_chars"),
    spokenMs,
    savedMs: Math.round(spokenMs * SAVED_TIME_FACTOR),
    latencyMs: count === 0 ? undefined : Math.round(sum("latency_ms") / count),
  };
}

/** The home page's numbers from the core's answer for `boundaries = statsBoundaries(now)`:
 *  today, this week and this month are sums of daily buckets. */
export function homeStats(
  stats: HistoryStats,
  boundaries: readonly number[],
  now: number,
): HomeStats {
  const since = (from: number) => stats.buckets.filter((_, i) => (boundaries[i] ?? 0) >= from);
  return {
    today: toBucket(since(startOfDay(now))),
    week: toBucket(since(startOfWeek(now))),
    month: toBucket(since(startOfMonth(now))),
    total: toBucket([stats.total]),
  };
}

/** Nothing counted yet (before the first answer, or on an empty history). */
export function emptyHomeStats(): HomeStats {
  return homeStats({ buckets: [], total: toBucketPart() }, [], 0);
}

function toBucketPart(): HistoryStatsBucket {
  return { count: 0, raw_chars: 0, corrected_chars: 0, spoken_ms: 0, latency_ms: 0 };
}

/** The spans the home page's statistics offer: the calendar day so far, the last 7 and the last 30
 *  days with today in them, and everything the history keeps. */
export type StatsPeriod = "today" | "week" | "month" | "all";
export const STATS_PERIODS: readonly StatsPeriod[] = ["today", "week", "month", "all"];

export function isStatsPeriod(value: unknown): value is StatsPeriod {
  return STATS_PERIODS.some((period) => period === value);
}

/** What one bar of a period's chart stands for. */
export const STATS_BAR_SPAN: Readonly<Record<StatsPeriod, "hour" | "day" | "month">> = {
  today: "hour",
  week: "day",
  month: "day",
  all: "month",
};

/** How many months the chart of the whole history goes back, this one included, and how many it
 *  shows of a history that is younger. */
const CHART_MONTHS = 12;
const CHART_MONTHS_MIN = 6;

/** The spans `history_stats` is asked for to draw `period`: the hours of today, one local day for
 *  each of the last 7 or 30, or the last 12 months. A clock change leaves out the hour that does
 *  not exist, so that the boundaries always increase. */
export function periodBoundaries(period: StatsPeriod, now: number): number[] {
  const at = (step: number): number => {
    const d = new Date(startOfDay(now));
    switch (period) {
      case "today":
        d.setHours(step);
        break;
      case "week":
        d.setDate(d.getDate() - 6 + step);
        break;
      case "month":
        d.setDate(d.getDate() - 29 + step);
        break;
      case "all":
        d.setDate(1);
        d.setMonth(d.getMonth() - (CHART_MONTHS - 1) + step);
        break;
    }
    return d.getTime();
  };
  const spans = { today: 24, week: 7, month: 30, all: CHART_MONTHS }[period];
  return Array.from({ length: spans + 1 }, (_, step) => at(step)).filter(
    (ms, i, all) => i === 0 || ms > (all[i - 1] ?? 0),
  );
}

export interface PeriodStats {
  period: StatsPeriod;
  /** The period as a whole: for `all` every entry kept, older than the chart or not. */
  total: HistoryBucket;
  /** One per bar, oldest first; `from` is where its hour, day or month starts. */
  bars: (HistoryBucket & { from: number })[];
}

/** A period's numbers from the core's answer for `boundaries = periodBoundaries(period, now)`. The
 *  whole history's chart starts with the first month that has something, and shows six at least. */
export function periodStats(
  period: StatsPeriod,
  stats: HistoryStats,
  boundaries: readonly number[],
): PeriodStats {
  const bars = stats.buckets.map((bucket, i) => ({
    ...toBucket([bucket]),
    from: boundaries[i] ?? 0,
  }));
  const total = toBucket(period === "all" ? [stats.total] : stats.buckets);
  if (period !== "all") return { period, total, bars };
  const first = bars.findIndex((bar) => bar.count > 0);
  const start = Math.min(first < 0 ? bars.length : first, bars.length - CHART_MONTHS_MIN);
  return { period, total, bars: bars.slice(Math.max(start, 0)) };
}

/** The least speech an average speed is read from: a few words over a second or two say nothing
 *  about how fast someone speaks, and a number from them can be absurd. */
export const SPEED_MIN_SPOKEN_MS = 30_000;

/** Characters recognised per minute of speech; `undefined` while there is too little of it. */
export function charsPerMinute(
  bucket: Pick<HistoryBucket, "rawChars" | "spokenMs">,
): number | undefined {
  if (bucket.spokenMs < SPEED_MIN_SPOKEN_MS) return undefined;
  return Math.round(bucket.rawChars / (bucket.spokenMs / 60_000));
}

/** A home tile or sidebar filter, and the search text, as `history_query` arguments. */
export function historyQueryArgs(
  filter: HistoryFilter,
  query: string,
  now: number,
): Omit<HistoryQueryArgs, "offset" | "limit"> {
  const q = query.trim() === "" ? {} : { query };
  switch (filter) {
    case "all":
      return q;
    case "today":
      return { ...q, sinceMs: startOfDay(now) };
    case "week":
      return { ...q, sinceMs: startOfWeek(now) };
    case "month":
      return { ...q, sinceMs: startOfMonth(now) };
    case "last7":
      return { ...q, sinceMs: startOfDaysAgo(now, 6) };
    case "last30":
      return { ...q, sinceMs: startOfDaysAgo(now, 29) };
    case "starred":
      return { ...q, starred: true };
    case "failed":
      return { ...q, failed: true };
    case "translate":
    case "ask":
      return { ...q, kind: filter };
  }
}

/** Both parts of a choice, and the search text, as `history_query` arguments. */
export function historyChoiceArgs(
  { range, show }: HistoryChoice,
  query: string,
  now: number,
): Omit<HistoryQueryArgs, "offset" | "limit"> {
  return { ...historyQueryArgs(range, query, now), ...historyQueryArgs(show, query, now) };
}

/** `14:32:07` in local time. */
export function clockLabel(ms: number): string {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

/** `14:32` in local time. */
export function shortClockLabel(ms: number): string {
  return clockLabel(ms).slice(0, 5);
}

/** `今天 · 9月24日星期四` / `Today · Thu, Sep 24` (the history page's day headers): the date
 *  through `Intl.DateTimeFormat` in the locale, today / yesterday from the dictionary. */
export function dayLabel(ms: number, now: number, locale: Locale = DEFAULT_LOCALE): string {
  const date = formatDateTime(locale, ms, {
    month: localeFormat(locale).dateStyle,
    day: "numeric",
    weekday: localeFormat(locale).dateStyle,
  });
  const diff = dayDiff(now, ms);
  if (diff === 0) return `${translate(locale, "time.today")} · ${date}`;
  if (diff === 1) return `${translate(locale, "time.yesterday")} · ${date}`;
  return date;
}

/** `今天 · 09-24 周四` / `Today · 09-24 Thu` (the session panel header). */
export function todayLabel(now: number, locale: Locale = DEFAULT_LOCALE): string {
  const d = new Date(now);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const weekday = formatDateTime(locale, now, { weekday: "short" });
  return `${translate(locale, "time.today")} · ${mm}-${dd} ${weekday}`;
}

/** Time column of the recent table (104 px mono): the clock today, `昨天 18:05` yesterday where
 *  the locale has a word short enough (`time.yesterdayCompact`; English has none, "Yesterday 18:05"
 *  overflowed the cell), the date (`9-22 18:05`) otherwise. */
export function recentTimeLabel(ms: number, now: number, locale: Locale = DEFAULT_LOCALE): string {
  const diff = dayDiff(now, ms);
  if (diff === 0) return clockLabel(ms);
  const yesterday = translate(locale, "time.yesterdayCompact");
  if (diff === 1 && yesterday !== "") return `${yesterday} ${shortClockLabel(ms)}`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${shortClockLabel(ms)}`;
}

/** Newest-first groups by local day for the history list. */
export function groupByDay(
  entries: readonly HistoryEntry[],
  now: number,
  locale: Locale = DEFAULT_LOCALE,
): { day: string; items: HistoryEntry[] }[] {
  const out: { day: string; key: number; items: HistoryEntry[] }[] = [];
  for (const e of entries) {
    const key = startOfDay(e.at_ms);
    const last = out.at(-1);
    if (last?.key === key) last.items.push(e);
    else out.push({ day: dayLabel(e.at_ms, now, locale), key, items: [e] });
  }
  return out.map(({ day, items }) => ({ day, items }));
}
