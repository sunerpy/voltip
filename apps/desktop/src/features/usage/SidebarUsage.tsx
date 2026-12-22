import {
  type ServiceKind,
  type ServiceUsage,
  audioAmount,
  othersToday,
  resetClock,
  serviceUsage,
  tighter,
  usageAmount,
  usageValue,
  usesBuiltin,
} from "@voltip/shared";
import { Icon, USAGE_TEXT_TONE, UsageBar, cx, useI18n, useUiState, useUsageNow } from "@voltip/ui";

/** 今日用量 over the sidebar's footer: the built-in service's day for recognition and the clean-up —
 *  bars against the limits, amber from 80 %, red at the limit — or this device's own count while
 *  neither uses it. Its full form shows when the sidebar has the height for it
 *  (`USAGE_FULL_HEIGHT`, a container query on the sidebar), the tighter service alone otherwise;
 *  the icon rail shows two rings with the numbers in the tooltip. A click opens 用量. */
export function SidebarUsage({
  collapsed,
  active = false,
  disabled,
  onOpen,
}: {
  collapsed: boolean;
  /** The 用量 page is showing. */
  active?: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  const card = useUsageCard();
  if (card === undefined) return null;
  const props = { card, disabled, onOpen, active };
  if (collapsed) return <RailUsage {...props} />;
  return (
    <>
      <FullUsage {...props} />
      <CompactUsage {...props} />
    </>
  );
}

interface PartProps {
  card: UsageCard;
  active: boolean;
  disabled: boolean;
  onOpen: () => void;
}

/** One service's row: the built-in service's day, or this device's count of another provider. */
interface Row {
  kind: ServiceKind;
  label: string;
  value: string;
  usage: ServiceUsage;
  builtin: boolean;
}

interface UsageCard {
  rows: Row[];
  /** What colours the icon and fills the one-line form: the tighter built-in service. */
  worst?: ServiceUsage;
  /** The header's right side: when the day resets, 本机统计 or 无法获取. */
  right: string;
  /** Neither service uses the built-in one. */
  own: boolean;
  unknown: boolean;
  /** The service has not reported yet (the first minutes after start). */
  pending: boolean;
}

/** The card's content from `UiState.usage` and the engines in use; nothing in a build without the
 *  built-in service. A build without the built-in clean-up (docs/dictation.md §27.6) names the
 *  clean-up only on a day another provider did some. */
function useUsageCard(): UsageCard | undefined {
  const { t, locale } = useI18n();
  const { usage: view, engines } = useUiState();
  const now = useUsageNow();
  if (!view.builtin) return undefined;
  const counted = view.builtin_refine || othersToday(view, "llm").amount > 0;
  const kinds: readonly ServiceKind[] = counted ? ["asr", "llm"] : ["asr"];
  const rows: Row[] = kinds.map((kind) => {
    const usage = serviceUsage(view, kind, now);
    const builtin = usesBuiltin(engines, kind);
    if (builtin)
      return {
        kind,
        label: t(`usage.short.${kind}`),
        value: usageValue(usage, locale),
        usage,
        builtin,
      };
    const other = othersToday(view, kind);
    const amount =
      kind === "asr" ? audioAmount(other.amount, locale) : usageAmount("llm", other.amount, locale);
    const value =
      other.provider === undefined
        ? amount
        : t("usage.card.ownValue", { amount, provider: t(`engines.provider.${other.provider}`) });
    return { kind, label: t(`usage.short.${kind}`), value, usage, builtin };
  });
  const builtinRows = rows.filter((r) => r.builtin);
  const own = builtinRows.length === 0;
  const worst =
    builtinRows.length === 0
      ? undefined
      : builtinRows.map((r) => r.usage).reduce((a, b) => tighter(a, b));
  const unknown = builtinRows.some((r) => r.usage.tone === "unknown");
  const pending = builtinRows.length > 0 && builtinRows.every((r) => r.usage.tone === "pending");
  const reset = builtinRows.find((r) => r.usage.resetAtMs !== undefined)?.usage.resetAtMs;
  // The counting period shows the reset as the limits do: its rows say what was used alone.
  const right = own
    ? t("usage.card.own")
    : unknown
      ? t("usage.unavailable")
      : reset === undefined
        ? ""
        : t("usage.resetShort", { time: resetClock(reset) });
  return {
    rows,
    ...(worst === undefined ? {} : { worst }),
    right,
    own,
    unknown,
    pending,
  };
}

/** Flat on the sidebar, like the entries above it. */
const CARD_CLASS =
  "w-full rounded-control text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40";

/** Lit like a current entry while the 用量 page shows. */
function lit(active: boolean): string {
  return active ? "bg-nav-active shadow-row" : "hover:bg-inset";
}

/** The sidebar's height from which the full form shows: the brand row, the search field, the six
 *  entries, a new version, the full form and the footer without a scrolling nav. The rows scale with the 字号
 *  setting, which rem follows. Below it the one-service form shows, as it does in a webview that
 *  cannot read the query. */
export const USAGE_FULL_HEIGHT = "45rem";

/** Shown at `USAGE_FULL_HEIGHT` and up (a container query on the sidebar's `nav`). */
const FULL_ONLY = "hidden [@container_sidebar_(min-height:45rem)]:flex";
/** Lower than this the entries need the room more: the numbers are on the home page and on 用量. */
const COMPACT_ONLY =
  "hidden [@container_sidebar_(min-height:33rem)]:flex [@container_sidebar_(min-height:45rem)]:hidden";
/** The rail closes up its rows and its foot first; the rings are the one thing it leaves out. */
const RAIL_ONLY = "hidden [@container_sidebar_(min-height:36rem)]:flex";

function gaugeTone(card: UsageCard): string {
  const tone = card.worst?.tone;
  return tone === "out" ? "text-danger" : tone === "near" ? "text-warning" : "text-accent";
}

/** A day with a limit to draw a bar against. */
function isMeasured(usage: ServiceUsage): usage is ServiceUsage & { tone: "ok" | "near" | "out" } {
  return usage.tone === "ok" || usage.tone === "near" || usage.tone === "out";
}

function FullUsage({ card, active, disabled, onOpen }: PartProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-testid="sidebar-usage-card"
      data-mode={card.own ? "own" : card.unknown ? "unknown" : "builtin"}
      data-tone={card.worst?.tone}
      title={t("usage.card.open")}
      disabled={disabled}
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      className={cx(CARD_CLASS, lit(active), FULL_ONLY, "mt-2 flex-col gap-2 px-2 py-2")}>
      <span className="flex items-center gap-1.5">
        <Icon name="gauge" size={14} className={cx("shrink-0", gaugeTone(card))} />
        <span
          className="shrink-0 whitespace-nowrap text-aux font-medium text-fg"
          data-testid="sidebar-usage-title">
          {t("usage.card.title")}
        </span>
        <span className="ml-auto min-w-0 truncate text-caption text-fg-subtle">{card.right}</span>
        <Icon name="chevronRight" size={12} className="shrink-0 text-fg-subtle" />
      </span>
      {card.unknown ? (
        <span className="flex flex-col gap-1">
          <span className="text-aux text-fg-muted">{t("usage.unavailableBody")}</span>
          <span className="text-caption text-fg-subtle">{t("usage.unavailableHint")}</span>
        </span>
      ) : card.pending ? (
        <span className="text-aux text-fg-subtle">{t("usage.pending")}</span>
      ) : (
        <span className="flex flex-col gap-2">
          {card.rows.map((row) => (
            <span
              key={row.kind}
              className="flex flex-col gap-1.5"
              data-testid={`sidebar-usage-${row.kind}`}>
              <span className="flex min-w-0 items-center gap-2 text-aux">
                <span className="shrink-0 text-fg-muted">{row.label}</span>
                <span
                  className={cx(
                    "ml-auto truncate font-medium",
                    row.builtin && (row.usage.tone === "near" || row.usage.tone === "out")
                      ? USAGE_TEXT_TONE[row.usage.tone]
                      : "text-fg",
                  )}>
                  {row.value}
                </span>
              </span>
              {row.builtin && isMeasured(row.usage) && (
                <UsageBar
                  share={row.usage.tone === "out" ? 1 : row.usage.share}
                  tone={row.usage.tone}
                  size={6}
                  label={`${t(`usage.service.${row.kind}`)} · ${row.value}`}
                />
              )}
            </span>
          ))}
          {card.own && (
            <span className="border-t border-border pt-1.5 text-caption text-fg-subtle">
              {t("usage.card.ownNote")}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/** The card as one line, for a sidebar without the height for the full one. */
function CompactUsage({ card, active, disabled, onOpen }: PartProps) {
  const { t, locale } = useI18n();
  const worst = card.worst;
  // The numbers keep a space after the service's name (`润色 41 / 100 次`, `识别 23 分钟`); a state
  // does not (`识别剩余 8 分钟`).
  const numbers = worst !== undefined && (worst.tone === "ok" || worst.tone === "unlimited");
  const value = card.own
    ? t("usage.card.own")
    : card.pending
      ? t("usage.pending")
      : card.unknown
        ? t("usage.unavailable")
        : worst === undefined
          ? ""
          : t(numbers ? "usage.card.compactNumbers" : "usage.card.compactValue", {
              service: t(`usage.short.${worst.kind}`),
              value: usageValue(worst, locale),
            });
  return (
    <button
      type="button"
      data-testid="sidebar-usage-compact"
      title={t("usage.card.open")}
      disabled={disabled}
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      className={cx(CARD_CLASS, lit(active), COMPACT_ONLY, "mt-2 flex-col gap-1.5 px-2 py-2")}>
      <span className="flex w-full items-center gap-1.5">
        <Icon name="gauge" size={14} className={cx("shrink-0", gaugeTone(card))} />
        <span
          className={cx(
            "min-w-0 flex-1 truncate text-aux font-medium",
            worst !== undefined && (worst.tone === "near" || worst.tone === "out")
              ? USAGE_TEXT_TONE[worst.tone]
              : "text-fg",
          )}>
          {t("usage.card.compact", { value })}
        </span>
        <Icon name="chevronRight" size={12} className="shrink-0 text-fg-subtle" />
      </span>
      {worst !== undefined && isMeasured(worst) && (
        <UsageBar
          share={worst.tone === "out" ? 1 : worst.share}
          tone={worst.tone}
          size={6}
          label={`${t(`usage.service.${worst.kind}`)} · ${usageValue(worst, locale)}`}
        />
      )}
    </button>
  );
}

/** Two rings for the icon rail, recognition outside and the clean-up inside (one without a
 *  clean-up to count); the tooltip and the button's name carry the numbers. */
function RailUsage({ card, active, disabled, onOpen }: PartProps) {
  const { t } = useI18n();
  const [asr, llm] = card.rows;
  const label =
    asr === undefined
      ? t("usage.title")
      : llm === undefined
        ? t("usage.card.railAsr", { asr: asr.value, reset: card.right })
        : t("usage.card.rail", { asr: asr.value, llm: llm.value, reset: card.right });
  return (
    <button
      type="button"
      data-testid="sidebar-usage-rail"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      className={cx(CARD_CLASS, lit(active), RAIL_ONLY, "mt-2 h-10 items-center justify-center")}>
      <svg aria-hidden width="28" height="28" viewBox="0 0 28 28">
        {asr !== undefined && <Ring r={12} usage={asr.builtin ? asr.usage : undefined} />}
        {llm !== undefined && <Ring r={7} usage={llm.builtin ? llm.usage : undefined} />}
      </svg>
    </button>
  );
}

const RING_STROKE: Readonly<Record<string, string>> = {
  ok: "stroke-accent",
  near: "stroke-warning-fill",
  out: "stroke-danger",
};

function Ring({ r, usage }: { r: number; usage: ServiceUsage | undefined }) {
  const length = 2 * Math.PI * r;
  const share = usage === undefined ? 0 : usage.tone === "out" ? 1 : usage.share;
  const stroke = usage === undefined ? undefined : RING_STROKE[usage.tone];
  return (
    <>
      <circle cx="14" cy="14" r={r} fill="none" strokeWidth="3" className="stroke-led-off" />
      {stroke !== undefined && share > 0 && (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${(share * length).toFixed(2)} ${length.toFixed(2)}`}
          transform="rotate(-90 14 14)"
          className={stroke}
        />
      )}
    </>
  );
}
