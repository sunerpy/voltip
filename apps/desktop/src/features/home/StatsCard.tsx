import {
  type HistoryFilter,
  type Locale,
  type PeriodStats,
  STATS_BAR_SPAN,
  STATS_PERIODS,
  type StatsPeriod,
  charsPerMinute,
  compactCount,
  durationParts,
  formatCount,
  formatDateTime,
  formatDuration,
  translate,
} from "@voltip/shared";
import { Card, Icon, type IconName, Popover, Segmented, cx, useI18n, useUiState } from "@voltip/ui";
import { type ReactNode, useState } from "react";
import { useRouter } from "../../app/router";
import { SLOT } from "./Sentence";
import { usePeriodStats, useStatsPeriod } from "./usePeriodStats";

/** Where the entries of a span are listed. */
const HISTORY_SPAN: Readonly<Record<StatsPeriod, HistoryFilter | undefined>> = {
  today: "today",
  week: "last7",
  month: "last30",
  all: undefined,
};

/** The fewest hours today's chart shows. */
const HOURS_MIN = 6;

type Bar = PeriodStats["bars"][number];

/** Today's chart ends with the hour it is and starts with the first that has something. */
function shownBars({ period, bars }: PeriodStats, now: number): Bar[] {
  if (period !== "today") return bars;
  const past = bars.filter((bar) => bar.from <= now);
  const first = past.findIndex((bar) => bar.count > 0);
  return past.slice(
    Math.max(0, Math.min(first < 0 ? past.length : first, past.length - HOURS_MIN)),
  );
}

/** What a bar stands for, in full. */
function barName(bar: Bar, period: PeriodStats["period"], locale: Locale): string {
  switch (STATS_BAR_SPAN[period]) {
    case "hour":
      return formatDateTime(locale, bar.from, { hour: "numeric" });
    case "day":
      return formatDateTime(locale, bar.from, { month: "short", day: "numeric" });
    case "month":
      return formatDateTime(locale, bar.from, { year: "numeric", month: "short" });
  }
}

/** The word under a bar, short enough for its width; none for most of thirty days. */
function axisLabel(
  bar: Bar,
  i: number,
  count: number,
  period: PeriodStats["period"],
  locale: Locale,
): string {
  const last = i === count - 1;
  switch (period) {
    case "today": {
      if (last) return formatDateTime(locale, bar.from, { hour: "numeric" });
      // Reserve space for the current hour's full label on a dense axis.
      // The bars and their readouts still cover every hour.
      const step = count <= HOURS_MIN ? 1 : Math.ceil(count / 4);
      if (i % step !== 0 || count - 1 - i < step - 1) return "";
      return String(new Date(bar.from).getHours());
    }
    case "week":
      return last
        ? translate(locale, "time.today")
        : formatDateTime(locale, bar.from, { weekday: "narrow" });
    case "month":
      if (last) return translate(locale, "time.today");
      return i === 0 || i === Math.floor(count / 2)
        ? formatDateTime(locale, bar.from, { month: "numeric", day: "numeric" })
        : "";
    case "all":
      return formatDateTime(locale, bar.from, { month: last ? "short" : "narrow" });
  }
}

/** The time saved in each hour, day or month: the last one, still running, in the full accent.
 *  Pointing at a bar names it and its time. */
function SavedChart({ stats, now }: { stats: PeriodStats; now: number }) {
  const { t, locale } = useI18n();
  const [pointed, setPointed] = useState<number | undefined>(undefined);
  const bars = shownBars(stats, now);
  const top = Math.max(1, ...bars.map((bar) => bar.savedMs));
  const title = t(`home.stats.chart.${STATS_BAR_SPAN[stats.period]}`);
  const said = bars[pointed ?? bars.length - 1];
  return (
    <figure className="home-chart flex min-w-0 flex-col gap-1.5" data-testid="home-stats-chart">
      <figcaption className="home-chart-label flex items-baseline justify-between gap-3 text-aux text-fg-muted">
        <span className="truncate">{title}</span>
        {said !== undefined && (
          <span
            className="home-chart-value shrink-0 font-medium text-accent-text"
            data-pointed={pointed !== undefined || undefined}
            data-testid="home-stats-chart-value">
            {pointed !== undefined && `${barName(said, stats.period, locale)} · `}
            {formatDuration(said.savedMs, locale)}
          </span>
        )}
      </figcaption>
      <div className="home-bars flex min-h-[2rem] flex-1 flex-col justify-end">
        <div
          role="img"
          aria-label={`${title} · ${bars
            .filter((bar) => bar.savedMs > 0)
            .map(
              (bar) =>
                `${barName(bar, stats.period, locale)} ${formatDuration(bar.savedMs, locale)}`,
            )
            .join(" · ")}`}
          onPointerLeave={() => {
            setPointed(undefined);
          }}
          className={cx("flex flex-1 items-stretch", bars.length > 12 ? "gap-[2px]" : "gap-1.5")}>
          {bars.map((bar, i) => (
            <span
              key={bar.from}
              data-bar
              data-saved={bar.savedMs}
              className="relative min-w-0 flex-1"
              onPointerEnter={() => {
                setPointed(i);
              }}>
              <span
                className={cx(
                  "absolute inset-x-0 bottom-0 rounded-t-[0.3em] rounded-b-[2px] transition-colors",
                  bar.savedMs === 0
                    ? "bg-led-off"
                    : i === (pointed ?? bars.length - 1)
                      ? "bg-accent"
                      : "bg-bar-rest",
                )}
                style={{
                  height:
                    bar.savedMs === 0 ? 2 : `${Math.max(5, (bar.savedMs / top) * 100).toFixed(1)}%`,
                }}
              />
            </span>
          ))}
        </div>
      </div>
      <div
        aria-hidden
        className={cx(
          "home-chart-axis flex text-caption text-fg-subtle",
          bars.length > 12 ? "gap-[2px]" : "gap-1.5",
        )}>
        {bars.map((bar, i) => {
          const label = axisLabel(bar, i, bars.length, stats.period, locale);
          return (
            <span
              key={bar.from}
              className={cx(
                "flex min-w-0 flex-1 whitespace-nowrap",
                bars.length <= 12
                  ? "justify-center"
                  : i === 0
                    ? "justify-start"
                    : i === bars.length - 1
                      ? "justify-end"
                      : "justify-center",
                i === bars.length - 1 && "text-fg-muted",
              )}>
              {label}
            </span>
          );
        })}
      </div>
    </figure>
  );
}

/** A number and its unit stand close together, and one pair further from the next. */
const PAIR = "inline-flex items-baseline gap-[3px]";
const UNIT = "text-aux font-medium text-fg-muted";

/** A number of the dictionary's sentence large, the words around it smaller: `240` 字/分钟. */
function Amount({ text, value }: { text: string; value: string }) {
  const [before = "", after = ""] = text.split(SLOT);
  return (
    <span className={PAIR}>
      {before !== "" && <span className={UNIT}>{before}</span>}
      {value}
      {after !== "" && <span className={UNIT}>{after}</span>}
    </span>
  );
}

function Duration({ ms }: { ms: number }) {
  const { locale } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      {/* The spaces are for a screen reader and a copy: the gaps are the ones of the boxes. */}
      {durationParts(ms, locale).map((part, i) => (
        <span key={part.unit} className={PAIR}>
          {i > 0 && " "}
          {part.value} <span className={UNIT}>{part.unit}</span>
        </span>
      ))}
    </span>
  );
}

/** One of the four smaller numbers with what it is. */
function Figure({
  icon,
  label,
  testId,
  title,
  onOpen,
  children,
}: {
  icon: IconName;
  label: string;
  testId: string;
  title?: string;
  /** Leads to the entries it counts. */
  onOpen?: { label: string; run: () => void };
  children: ReactNode;
}) {
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-aux text-fg-muted">
        <Icon name={icon} size={15} />
        {label}
      </span>
      <span className="home-amount text-fg tabular-nums" data-testid={testId}>
        {children}
      </span>
    </>
  );
  const box = "home-figure flex min-w-0 flex-col items-start text-left";
  return onOpen === undefined ? (
    <div className={box} title={title}>
      {body}
    </div>
  ) : (
    <button
      type="button"
      title={onOpen.label}
      className={cx(box, "rounded-control transition-opacity hover:opacity-80")}
      onClick={onOpen.run}>
      {body}
    </button>
  );
}

/** How the saved time is worked out, with this period's own numbers. */
function Basis({ stats }: { stats: PeriodStats }) {
  const { t, locale } = useI18n();
  const { spokenMs, savedMs } = stats.total;
  const rows = [
    { label: t("home.stats.basis.typing"), ms: spokenMs + savedMs },
    { label: t("home.stats.basis.speaking"), ms: spokenMs },
    { label: t("home.stats.saved"), ms: savedMs },
  ];
  return (
    <Popover
      label={t("home.stats.basis.label")}
      trigger={<Icon name="info" size={14} />}
      triggerClassName="grid size-[1.6em] place-items-center rounded-full text-fg-subtle transition-colors hover:text-accent-text"
      data-testid="home-saved-basis">
      <div className="flex flex-col gap-3">
        <h3 className="text-body font-semibold text-fg">{t("home.stats.basis.label")}</h3>
        <p className="rounded-inner bg-accent-soft px-3 py-2 text-center font-medium text-accent-text">
          {t("home.stats.basis.formula")}
        </p>
        <dl className="flex flex-col gap-1.5">
          {rows.map((row, i) => (
            <div
              key={row.label}
              className={cx(
                "flex items-baseline justify-between gap-3",
                i === rows.length - 1 && "border-t border-line pt-1.5 font-medium",
              )}>
              <dt className="text-fg-muted">{row.label}</dt>
              <dd className="text-fg tabular-nums">{formatDuration(row.ms, locale)}</dd>
            </div>
          ))}
        </dl>
        <p className="text-caption leading-normal text-fg-muted">{t("home.stats.basis.source")}</p>
        <p className="text-caption leading-normal text-fg-muted">{t("home.stats.basis.scope")}</p>
      </div>
    </Popover>
  );
}

/** 使用统计 (docs/dictation.md §4.5): the time saved, spoken time, text, speed and number of takes in
 *  the chosen span, and the saved time over it, all of it counted by the core. */
export function StatsCard({ now }: { now: number }) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const [period, setPeriod] = useStatsPeriod();
  const stats = usePeriodStats(period, now);
  const { enabled } = useUiState().settings.history;
  const total = stats?.total;
  const speed = total === undefined ? undefined : charsPerMinute(total);
  return (
    <section
      className="home-section home-stats relative z-20 flex min-w-0 flex-1 flex-col has-[button[aria-expanded=true]]:z-40"
      data-testid="home-stats">
      <div className="home-section-head">
        <h2 className="text-section font-semibold text-fg">{t("home.stats.title")}</h2>
        <Segmented
          size="sm"
          label={t("home.stats.period.label")}
          value={period}
          onChange={setPeriod}
          className="home-period"
          options={STATS_PERIODS.map((value) => ({
            value,
            label: t(`home.stats.period.${value}`),
          }))}
        />
      </div>
      <Card padding="none" className="desktop-card home-stats-panel min-w-0 flex-1">
        {stats === undefined || total === undefined ? (
          <div aria-busy />
        ) : total.count === 0 ? (
          <div
            className="home-stats-empty flex flex-col items-center justify-center gap-1 text-center"
            data-testid="home-stats-empty">
            <p className="text-body font-medium text-fg">{t("home.stats.empty")}</p>
            <p className="text-aux text-fg-muted">{t("home.stats.emptyBody")}</p>
          </div>
        ) : (
          <>
            <div className="home-saved">
              <span aria-hidden className="home-saved-icon">
                <Icon name="hourglass" size={24} />
              </span>
              <div className="min-w-0">
                <span className="flex items-center gap-1 text-aux text-fg-muted">
                  {t("home.stats.saved")}
                  <Basis stats={stats} />
                </span>
                <span
                  className="home-saved-total text-fg tabular-nums"
                  data-testid="home-stat-saved">
                  <Duration ms={total.savedMs} />
                </span>
              </div>
            </div>
            <div className="home-figures grid grid-cols-2">
              <Figure icon="clock" label={t("home.stats.spoken")} testId="home-stat-spoken">
                <Duration ms={total.spokenMs} />
              </Figure>
              <Figure
                icon="text"
                label={t("home.stats.chars")}
                testId="home-stat-chars"
                title={t("home.stats.charsValue", { n: formatCount(total.rawChars) })}>
                <Amount
                  text={t("home.stats.charsValue", { n: SLOT })}
                  value={compactCount(total.rawChars, locale)}
                />
              </Figure>
              <Figure
                icon="gauge"
                label={t("home.stats.speed")}
                testId="home-stat-speed"
                title={speed === undefined ? t("home.stats.speedTooShort") : undefined}>
                {speed === undefined ? (
                  "—"
                ) : (
                  <Amount
                    text={t("home.stats.speedValue", { n: SLOT })}
                    value={formatCount(speed)}
                  />
                )}
              </Figure>
              <Figure
                icon="wave"
                label={t("home.stats.count")}
                testId="home-stat-count"
                onOpen={{
                  label: t("home.stats.openHistory"),
                  run: () => {
                    navigate({ name: "history", filter: HISTORY_SPAN[period] });
                  },
                }}>
                <Amount
                  text={t("home.stats.countValue", { n: SLOT })}
                  value={formatCount(total.count)}
                />
              </Figure>
            </div>
            <SavedChart key={stats.period} stats={stats} now={now} />
          </>
        )}
      </Card>
      {!enabled && (
        <p className="text-aux text-fg-muted" data-testid="home-stats-off">
          {t("home.stats.off")}
        </p>
      )}
    </section>
  );
}
