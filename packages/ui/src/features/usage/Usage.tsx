import {
  type ServiceKind,
  type ServiceUsage,
  type UsageTone,
  resetCountdown,
  resetLabel,
  serviceUsage,
  usageAmount,
  usageInline,
  usageLeft,
  usageOf,
  usageOriginName,
  usageOriginNote,
  usagePurposeName,
  usagePurposeNote,
  usageValue,
  usageWeek,
  usageDayLabel,
  audioAmount,
} from "@voltip/shared";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { FUNCTION_ICONS } from "../../components/FunctionIcon";
import { Icon, type IconName } from "../../components/Icon";
import { cx } from "../../cx";
import { useNow } from "../../hooks/useNow";
import { useI18n } from "../../i18n/I18nProvider";

/** The bar colour of each state (Penpot 「用量与额度」 board 11): the accent, amber from 80 %, red
 *  at the limit; nothing while the numbers are unknown. */
const BAR_TONE: Readonly<Record<UsageTone, string>> = {
  ok: "bg-accent",
  unlimited: "bg-accent",
  near: "bg-warning-fill",
  out: "bg-danger",
  unknown: "bg-transparent",
  pending: "bg-transparent",
};

/** The text colour of a state's status (`剩余 8 分钟`, `已用完`). */
export const USAGE_TEXT_TONE: Readonly<Record<UsageTone, string>> = {
  ok: "text-fg-muted",
  unlimited: "text-fg-muted",
  near: "text-warning",
  out: "text-danger",
  unknown: "text-fg-subtle",
  pending: "text-fg-subtle",
};

/** The icon of each service, the AI polish's the one it has everywhere, and its colour. */
export const USAGE_ICON: Readonly<Record<ServiceKind, IconName>> = {
  asr: "wave",
  llm: FUNCTION_ICONS.polish,
};
export const USAGE_ICON_TONE: Readonly<Record<ServiceKind, string>> = {
  asr: "text-fn-talk-icon",
  llm: "text-fn-polish-icon",
};

/** The current time in milliseconds, refreshed every 30 s (`useNow`). */
export function useUsageNow(): number {
  return useNow() * 1000;
}

/** `kind`'s usage today from `UiState.usage`. */
export function useServiceUsage(kind: ServiceKind): ServiceUsage {
  const { usage } = useUiState();
  return serviceUsage(usage, kind, useUsageNow());
}

export interface UsageBarProps {
  share: number;
  tone: UsageTone;
  /** Height in px. */
  size?: 4 | 6 | 8;
  /** The bar's name (the service and its numbers). */
  label: string;
  /** A fixed width in px; the bar fills its container otherwise. */
  width?: number;
  className?: string;
}

/** A day's use against its limit: a rounded track filled to `share` (a little use still shows as
 *  a dot). */
export function UsageBar({ share, tone, size = 6, label, width, className }: UsageBarProps) {
  const pct = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      data-tone={tone}
      className={cx(
        "relative overflow-hidden rounded-pill bg-led-off",
        width === undefined && "w-full",
        className,
      )}
      style={{ height: size, ...(width === undefined ? {} : { width }) }}>
      {share > 0 && (
        <span
          className={cx("absolute inset-y-0 left-0 rounded-pill", BAR_TONE[tone])}
          style={{ width: `max(${pct}%, ${size}px)` }}
        />
      )}
    </div>
  );
}

export interface UsageInlineProps {
  usage: ServiceUsage;
  /** Text before the usage (`内置服务 · `). */
  prefix?: string;
  /** The bar's width in px; 0 for none. */
  barWidth?: number;
  className?: string;
  "data-testid"?: string;
}

/** One line under a model (board 11 「单行用量」): today's numbers and a short bar; amber and red
 *  from 80 % and at the limit. */
export function UsageInline({
  usage,
  prefix,
  barWidth = 56,
  className,
  "data-testid": testId,
}: UsageInlineProps) {
  const { t, locale } = useI18n();
  const now = useUsageNow();
  const text = usageInline(usage, now, locale);
  const bar = barWidth > 0 && (usage.tone === "ok" || usage.tone === "near");
  return (
    <span
      className={cx("flex min-w-0 items-center gap-2.5", className)}
      data-testid={testId}
      data-tone={usage.tone}>
      <span
        className={cx(
          "min-w-0 truncate text-aux",
          usage.tone === "near" || usage.tone === "out" ? "font-medium" : undefined,
          usage.tone === "ok" || usage.tone === "unlimited"
            ? "text-fg-muted"
            : USAGE_TEXT_TONE[usage.tone],
        )}
        title={prefix === undefined ? text : `${prefix}${text}`}>
        {prefix}
        {text}
      </span>
      {bar && (
        <UsageBar
          share={usage.share}
          tone={usage.tone}
          size={6}
          width={barWidth}
          label={`${t(`usage.service.${usage.kind}`)} · ${text}`}
          className="shrink-0"
        />
      )}
    </span>
  );
}

export interface UsageMeterProps {
  usage: ServiceUsage;
  /** Shown while the numbers cannot be fetched: asks the service again. */
  onRetry?: () => void;
  className?: string;
  "data-testid"?: string;
}

/** One service's day as the drawers and the components board draw it: the name with the status on
 *  the right, an 8 px bar, the numbers and when the day starts again. */
export function UsageMeter({ usage, onRetry, className, "data-testid": testId }: UsageMeterProps) {
  const { t, locale } = useI18n();
  const now = useUsageNow();
  const title = t(`usage.service.${usage.kind}`);
  const reset =
    usage.resetAtMs === undefined
      ? undefined
      : `${resetLabel(usage.resetAtMs, now, locale)} · ${resetCountdown(usage.resetAtMs, now, locale)}`;
  // What is left, from the first minute on; the day's state otherwise. The counting period has
  // none: the amount used is the whole of it (2026-11-07, the user: no 暂不限量).
  const status =
    usage.tone === "out"
      ? t("usage.usedUpToday")
      : usage.tone === "unlimited"
        ? undefined
        : usage.tone === "ok" || usage.tone === "near"
          ? usageLeft(usage, locale)
          : usageValue(usage, locale);
  return (
    <div
      className={cx("flex flex-col gap-2", className)}
      data-testid={testId}
      data-tone={usage.tone}>
      <div className="flex min-w-0 items-center gap-2">
        <Icon
          name={USAGE_ICON[usage.kind]}
          size={16}
          className={cx(
            "shrink-0",
            usage.tone === "out" ? "text-danger" : USAGE_ICON_TONE[usage.kind],
          )}
        />
        <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">{title}</span>
        {status !== undefined && (
          <span
            className={cx(
              "flex shrink-0 items-center gap-1.5 text-aux font-medium",
              USAGE_TEXT_TONE[usage.tone],
              usage.tone === "ok" && "text-fg",
            )}
            data-testid="usage-meter-status">
            {(usage.tone === "near" || usage.tone === "out") && (
              <span
                aria-hidden
                className={cx(
                  "size-1.5 rounded-full",
                  usage.tone === "out" ? "bg-danger" : "bg-warning-fill",
                )}
              />
            )}
            {status}
          </span>
        )}
      </div>
      {status === undefined ? (
        <div className="text-body font-medium text-fg">
          {t("usage.todayUsed", { amount: usageAmount(usage.kind, usage.used, locale) })}
        </div>
      ) : (
        <UsageBar
          share={usage.tone === "out" ? 1 : usage.share}
          tone={usage.tone}
          size={8}
          label={`${title} · ${status}`}
        />
      )}
      <div className="flex min-w-0 items-center justify-between gap-3 text-aux">
        {usage.tone === "unknown" || usage.tone === "pending" ? (
          <>
            <span className="truncate text-fg-subtle">
              {usage.tone === "unknown" ? t("usage.unavailableBody") : t("usage.pending")}
            </span>
            {usage.tone === "unknown" && onRetry !== undefined && (
              <button
                type="button"
                onClick={onRetry}
                data-testid="usage-retry"
                className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-text hover:text-accent-text-hover">
                <Icon name="refresh" size={13} />
                {t("common.retry")}
              </button>
            )}
          </>
        ) : (
          <>
            {usage.tone !== "unlimited" && (
              <span className="shrink-0 text-fg-muted">
                {t("usage.used", { of: usageOf(usage, locale) })}
              </span>
            )}
            {reset !== undefined && (
              <span className="min-w-0 truncate text-right text-fg-subtle" title={reset}>
                {reset}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export interface UsageWeekChartProps {
  kind: ServiceKind;
  /** The day's limit in the chart's unit; no dashed line without one. */
  limit?: number;
  /** A shared calendar key keeps both service charts on the same day. */
  selection?: {
    day: string | undefined;
    preview: string | undefined;
    inspect: (day: string | undefined) => void;
    select: (day: string | undefined) => void;
  };
  height?: number;
  className?: string;
}

/** The last seven days of one service (board 14): bars against a dashed line at the day's limit,
 *  amber from 80 %, a soft red with a full edge at the limit, today in the accent. */
export function UsageWeekChart({
  kind,
  limit,
  height = 112,
  className,
  selection,
}: UsageWeekChartProps) {
  const { t, locale } = useI18n();
  const { usage } = useUiState();
  const now = useUsageNow();
  const days = usageWeek(usage, kind, now);
  const ceiling = Math.ceil(Math.max(limit ?? 0, ...days.map((d) => d.value), 1));
  const pinned = days.find((d) => d.day === selection?.day) ?? days.at(-1);
  const highlighted = days.find((d) => d.day === selection?.preview) ?? pinned;
  const describe = (d: (typeof days)[number]) =>
    `${usageDayLabel(d.day, d.today, locale)} · ${usageAmount(kind, Math.round(d.value), locale)}`;
  const label = days
    .map(
      (d) =>
        `${usageDayLabel(d.day, d.today, locale)} ${usageAmount(kind, Math.round(d.value), locale)}`,
    )
    .join("，");
  const steps = ceiling >= 4 && ceiling % 4 === 0 && ceiling % 3 !== 0 ? 4 : ceiling >= 3 ? 3 : 1;
  const ticks = Array.from({ length: steps + 1 }, (_, index) =>
    Math.round((ceiling * index) / steps),
  );
  return (
    <figure
      className={cx("usage-week", className)}
      aria-label={`${t("usage.view.week")}：${label}`}
      data-testid={`usage-week-${kind}`}
      data-service={kind}>
      {selection && (
        <figcaption className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-aux text-fg-muted">
          <span>
            {t("usage.view.week")}
            {highlighted && <strong className="ml-3 font-semibold">{describe(highlighted)}</strong>}
          </span>
          <span className="text-caption">
            {limit === undefined
              ? t(`usage.view.weekUnitNoLimit.${kind}`)
              : t(`usage.view.weekUnit.${kind}`)}
          </span>
        </figcaption>
      )}
      <div className="usage-plot relative mt-6 mb-7 ml-8 text-caption" style={{ height }}>
        {ticks.map((tick) => (
          <span
            aria-hidden
            key={tick}
            className="usage-tick absolute inset-x-0 border-t border-border"
            style={{ bottom: `${(100 * tick) / ceiling}%` }}>
            <span className="absolute -top-[0.8em] right-[calc(100%+6px)] text-fg-muted">
              {tick}
            </span>
          </span>
        ))}
        {limit !== undefined && limit > 0 && (
          <span
            aria-hidden
            className="absolute inset-x-0 border-t border-dashed border-fg-subtle"
            style={{ bottom: `${(100 * limit) / ceiling}%` }}
          />
        )}
        <div className="absolute inset-0 flex">
          {days.map((d) => {
            const full = limit !== undefined && limit > 0 && d.value >= limit;
            const near = limit !== undefined && limit > 0 && d.value >= limit * 0.8;
            const active = d === highlighted;
            const bar = (
              <>
                <span
                  data-day={d.day}
                  data-testid="usage-week-bar"
                  className={cx(
                    "usage-bar relative w-[min(26px,56%)] rounded-t-[4px]",
                    full
                      ? "border-t-2 border-danger bg-danger/40"
                      : near
                        ? "bg-warning-fill"
                        : active
                          ? "bg-accent"
                          : "bg-bar-rest",
                  )}
                  style={{ height: `${(100 * d.value) / ceiling}%` }}>
                  <span className="usage-amount absolute bottom-[calc(100%+4px)] left-1/2 -translate-x-1/2">
                    {Math.round(d.value)}
                  </span>
                </span>
                <span className="usage-day absolute top-[calc(100%+8px)] left-1/2 -translate-x-1/2 whitespace-nowrap">
                  {usageDayLabel(d.day, d.today, locale)}
                </span>
              </>
            );
            if (!selection)
              return (
                <span
                  key={d.day}
                  className="usage-column relative flex min-w-0 flex-1 items-end justify-center text-fg-muted"
                  aria-hidden
                  title={describe(d)}>
                  {bar}
                </span>
              );
            return (
              <button
                key={d.day}
                type="button"
                className="usage-column relative flex min-w-0 flex-1 items-end justify-center text-fg-muted"
                title={describe(d)}
                aria-label={describe(d)}
                data-highlight={active}
                aria-pressed={d === pinned}
                onPointerEnter={() => selection.inspect(d.day)}
                onPointerLeave={() => selection.inspect(undefined)}
                onFocus={() => selection.inspect(d.day)}
                onBlur={() => selection.inspect(undefined)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    selection.inspect(undefined);
                    selection.select(undefined);
                  }
                }}
                onClick={() => {
                  selection.inspect(undefined);
                  selection.select(d === pinned || d.today ? undefined : d.day);
                }}>
                {bar}
              </button>
            );
          })}
        </div>
      </div>
    </figure>
  );
}

export interface ShareRow {
  key: string;
  name: string;
  note?: string;
  value: string;
  share: number;
  /** A softer bar (the second purpose). */
  soft?: boolean;
}

/** Rows of a breakdown (board 14 今日明细): a name, what it is, the amount, and its share as a bar. */
export function UsageShares({
  rows,
  className,
}: {
  rows: readonly ShareRow[];
  className?: string;
}) {
  return (
    <ul className={cx("flex flex-col gap-3.5", className)}>
      {rows.map((row) => (
        <li key={row.key} className="usage-share flex flex-col gap-1.5" data-testid="usage-share">
          <span className="usage-share-mark hidden" aria-hidden>
            <Icon
              size={16}
              name={
                row.key.startsWith("phone:")
                  ? "phone"
                  : row.key === "refine"
                    ? "wand"
                    : row.key === "edit"
                      ? "edit"
                      : row.key === "ask"
                        ? "ask"
                        : "monitor"
              }
            />
          </span>
          <div className="flex min-w-0 items-baseline gap-2">
            <span
              className="shrink-0 text-body font-medium text-fg"
              {...(row.key.startsWith("phone:") ? { "data-user-text": "" } : {})}>
              {row.name}
            </span>
            {row.note !== undefined && (
              <span className="min-w-0 flex-1 truncate text-aux text-fg-subtle">{row.note}</span>
            )}
            <span className="ml-auto shrink-0 text-body font-medium text-fg-muted">
              {row.value}
            </span>
          </div>
          <div aria-hidden className="relative h-1.5 overflow-hidden rounded-pill bg-led-off">
            <span
              className={cx(
                "absolute inset-y-0 left-0 rounded-pill",
                row.soft ? "bg-bar-rest" : "bg-accent",
              )}
              style={{ width: `${Math.round(Math.min(1, row.share) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Today's built-in recognition by origin, or clean-up by purpose, as share rows. */
export function useUsageBreakdown(kind: ServiceKind): { rows: ShareRow[]; total: string } {
  const { locale } = useI18n();
  const { usage } = useUiState();
  if (kind === "asr") {
    const total = usage.asr_origins.reduce((sum, o) => sum + o.seconds, 0);
    return {
      total: audioAmount(total, locale),
      rows: usage.asr_origins
        .filter((o) => o.seconds > 0)
        .map((o) => ({
          key: o.origin.kind === "phone" ? `phone:${o.origin.name}` : o.origin.kind,
          name: usageOriginName(o.origin, locale),
          note: usageOriginNote(o.origin, locale),
          value: audioAmount(o.seconds, locale),
          share: total > 0 ? o.seconds / total : 0,
        })),
    };
  }
  const total = usage.refine_purposes.reduce((sum, p) => sum + p.count, 0);
  return {
    total: usageAmount("llm", total, locale),
    rows: usage.refine_purposes
      .filter((p) => p.count > 0)
      .map((p, i) => ({
        key: p.purpose,
        name: usagePurposeName(p.purpose, locale),
        note: usagePurposeNote(p.purpose, locale),
        value: usageAmount("llm", p.count, locale),
        share: total > 0 ? p.count / total : 0,
        soft: i > 0,
      })),
  };
}

/** The built-in service's usage in its drawer on the model pages (board 12): today against the
 *  limit, how it is counted, the last seven days and what today was made of. */
export function BuiltinUsage({ kind }: { kind: ServiceKind }) {
  const { t, locale } = useI18n();
  const { backend } = useBackend();
  const { usage: view } = useUiState();
  const usage = useServiceUsage(kind);
  const now = useUsageNow();
  const breakdown = useUsageBreakdown(kind);
  if (!view.builtin) return null;
  const reset = resetLabel(usage.resetAtMs ?? now, now, locale);
  return (
    <section className="flex flex-col gap-4" data-testid={`builtin-usage-${kind}`}>
      <h3 className="eyebrow">{t("usage.drawer.title")}</h3>
      <UsageMeter
        usage={usage}
        onRetry={() => {
          void backend.invoke("usage_refresh");
        }}
      />
      <p className="text-aux leading-normal text-fg-muted">
        {t(`usage.drawer.body.${kind}`, { reset })}
      </p>
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-aux font-medium text-fg-muted">{t("usage.view.week")}</span>
          <span className="text-caption text-fg-subtle">
            {usage.limit === undefined
              ? t(`usage.view.weekUnitNoLimit.${kind}`)
              : t(`usage.view.weekUnit.${kind}`)}
          </span>
        </div>
        <UsageWeekChart
          kind={kind}
          {...(usage.limit === undefined ? {} : { limit: usage.limit })}
          height={96}
        />
      </div>
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-aux font-medium text-fg-muted">
            {kind === "asr" ? t("usage.drawer.origins") : t("usage.drawer.purposes")}
          </span>
          <span className="text-caption text-fg-subtle">
            {t("usage.view.total", { amount: breakdown.total })}
          </span>
        </div>
        {breakdown.rows.length === 0 ? (
          <span className="text-aux text-fg-subtle">{t("usage.view.nothing")}</span>
        ) : (
          <UsageShares rows={breakdown.rows} />
        )}
      </div>
      <button
        type="button"
        data-testid="usage-rules"
        onClick={() => {
          backend.guideOpen("usage", locale).catch(() => undefined);
        }}
        className="inline-flex items-center gap-1.5 self-start text-aux font-medium text-accent-text hover:text-accent-text-hover">
        <Icon name="info" size={14} />
        {t("usage.drawer.rules")}
      </button>
    </section>
  );
}
