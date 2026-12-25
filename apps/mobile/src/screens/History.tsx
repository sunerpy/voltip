import {
  type HistoryBucket,
  type HistoryFilter,
  HISTORY_FILTERS,
  OWN_PHONE_HISTORY_FILTERS,
  durationParts,
  emptyFilterHint,
  entryPreview,
  formatCount,
  groupByDay,
  historyFilterLabel,
  mirrorStateText,
  outcomeLabel,
  sceneLabel,
  shortClockLabel,
} from "@voltip/shared";
import {
  Button,
  Card,
  EmptyState,
  Icon,
  Input,
  KindBadge,
  Segmented,
  Select,
  useDebounced,
  useHistoryList,
  useHomeStats,
  useI18n,
  useNow,
  useUiState,
} from "@voltip/ui";
import { useMemo, useState } from "react";
import { PAGE, TOUCH } from "../app/phone-ui";
import { useMobileShell } from "../app/shell";
import { mirrorEntryParam } from "./MirrorEntry";

/** How long the search waits after the last keystroke, as on the desktop. */
const SEARCH_DEBOUNCE_MS = 200;

/** 「节省 {time}」 as the desktop's stat tiles draw it: the numbers as mono readouts, the words
 *  and the units small beside them, before or after as the language puts them. */
function SavedTime({ ms }: { ms: number }) {
  const { t, locale } = useI18n();
  const [before = "", after = ""] = t("home.tiles.saved", { time: "\u0000" }).split("\u0000");
  return (
    <span className="whitespace-nowrap text-fg">
      {before.trim() && <span className="mr-1 text-caption text-fg-muted">{before.trim()}</span>}
      {durationParts(ms, locale).map((part, i) => (
        <span key={part.unit} className={i > 0 ? "ml-1.5" : undefined}>
          <span className="mono text-section">{part.value}</span>
          <span className="ml-1 text-caption text-fg-muted">{part.unit}</span>
        </span>
      ))}
      {after.trim() && <span className="ml-1 text-caption text-fg-muted">{after.trim()}</span>}
    </span>
  );
}

/** One span of the counts, as the desktop's stat strip draws it: the span's name and the takes in
 *  it on one line, the time saved under them. */
function Tile({ id, label, bucket }: { id: string; label: string; bucket: HistoryBucket }) {
  const { t } = useI18n();
  return (
    <Card padding="sm" className="flex flex-col gap-1" data-testid={`phone-history-stat-${id}`}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-caption text-fg-subtle">{label}</span>
        <span className="truncate text-caption text-fg-muted">
          {t("home.session.count", { n: formatCount(bucket.count) })}
        </span>
      </span>
      <SavedTime ms={bucket.savedMs} />
    </Card>
  );
}

/** Which history the page shows: this phone's (`""`) or a computer's copy (its key). */
const THIS_PHONE = "";

/** 记录 on the phone (docs/dictation.md §20.7; user decision 2026-10-01: the phone has the
 *  desktop's history): what the phone recognised itself, searched and filtered by the core
 *  (`history_query`, as on the desktop), newest first and grouped by day, with the counts of today,
 *  this week, this month and all time (`history_stats`). An entry opens its own page.
 *
 *  A switch at the top (user decision 2026-10-02) shows a paired computer's history instead: the
 *  phone's copy of it (§20.8), read-only, with the copy's state above the list and no counts. The
 *  computer chosen is the screen's `param`, so an entry opened from it comes back to it, and the
 *  tab bar returns to this phone. */
export function History() {
  const shell = useMobileShell();
  const { t, locale } = useI18n();
  const state = useUiState();
  const desktop = state.mirrors.some((m) => m.desktop === shell.param) ? shell.param : undefined;
  const copy = state.mirrors.find((m) => m.desktop === desktop);
  const total = copy === undefined ? state.history_total : copy.entries;
  const retention = state.settings.history;
  // Milliseconds: `useNow` is Unix seconds, and the days, the counts and the filters take ms (user
  // report 2026-10-03: in seconds today was in January 1970, so only 累计 counted).
  const now = useNow() * 1000;
  const stats = useHomeStats(now);
  const [query, setQuery] = useState("");
  const [chosen, setFilter] = useState<HistoryFilter>("all");
  // docs/dictation.md §39: translations and questions are the computer's takes; a filter chosen
  // there does not follow back to this phone's own.
  const filters = desktop === undefined ? OWN_PHONE_HISTORY_FILTERS : HISTORY_FILTERS;
  const filter = filters.includes(chosen) ? chosen : "all";
  const search = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const list = useHistoryList(filter, search, now, desktop);
  const groups = useMemo(() => groupByDay(list.entries, now, locale), [list.entries, now, locale]);
  const filterLabel = (f: HistoryFilter) =>
    f === "failed" ? t("mobile.history.failed") : historyFilterLabel(f, t);

  return (
    <div className={PAGE} data-testid="phone-history">
      {state.mirrors.length > 0 && (
        // A long list of computers scrolls sideways rather than squeezing the names.
        <div className="-mx-4 overflow-x-auto px-4">
          <Segmented<string>
            label={t("mirror.source")}
            value={desktop ?? THIS_PHONE}
            onChange={(next) => {
              if (next === THIS_PHONE) shell.go("history");
              else shell.go("history", next);
            }}
            options={[
              { value: THIS_PHONE, label: t("mirror.thisPhone") },
              ...state.mirrors.map((m) => ({ value: m.desktop, label: m.name })),
            ]}
            className="h-11 min-w-full [&>button]:flex-1"
          />
        </div>
      )}
      {copy === undefined ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2" data-testid="phone-history-stats">
            <Tile id="today" label={t("home.tiles.today")} bucket={stats.today} />
            <Tile id="week" label={t("home.tiles.week")} bucket={stats.week} />
            <Tile id="month" label={t("home.tiles.month")} bucket={stats.month} />
            <Tile id="total" label={t("home.tiles.total")} bucket={stats.total} />
          </div>
          <button
            type="button"
            className="flex min-h-11 items-center gap-2 rounded-control px-1 text-left text-aux leading-normal text-fg-muted transition-colors active:text-fg"
            data-testid="phone-history-retention"
            onClick={() => {
              shell.go("historySettings");
            }}>
            <span className="flex-1">
              {retention.enabled
                ? t("history.banner.retention", { keep: formatCount(retention.keep) })
                : t("history.banner.off", { n: formatCount(total) })}
            </span>
            <Icon name="chevronRight" size={14} className="shrink-0 text-fg-subtle" />
          </button>
        </div>
      ) : (
        <p
          className="px-1 text-aux leading-normal text-fg-muted"
          data-testid="phone-history-mirror-state"
          data-state={copy.state}>
          {mirrorStateText(copy, Math.floor(now / 1000), locale)}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Input
          size="lg"
          icon="search"
          className="min-w-0 flex-1"
          aria-label={t("history.search.label")}
          placeholder={t("mobile.history.search")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        <Select
          aria-label={t("history.filter.label")}
          value={filter}
          options={filters.map((f) => ({ value: f, label: filterLabel(f) }))}
          onChange={setFilter}
        />
      </div>
      {total === 0 && (
        <Card padding="none">
          <EmptyState
            compact
            title={copy === undefined ? t("history.empty.none") : t("mirror.empty")}>
            {copy === undefined ? t("mobile.history.emptyBody") : t("mirror.emptyBody")}
          </EmptyState>
        </Card>
      )}
      {total > 0 && list.settled && list.matching === 0 && (
        <Card padding="none">
          <EmptyState
            compact
            title={
              search
                ? t("history.empty.noMatch", { query: search })
                : t("history.empty.noneInFilter", { filter: filterLabel(filter) })
            }
            actions={
              search ? (
                <Button
                  variant="text"
                  className="h-11 text-body"
                  onClick={() => {
                    setQuery("");
                  }}>
                  {t("history.empty.clearSearch")}
                </Button>
              ) : undefined
            }>
            {search
              ? t("history.empty.noMatchBody", { n: formatCount(total) })
              : filter === "starred" && copy === undefined
                ? t("mobile.history.starHint")
                : emptyFilterHint(filter, t)}
          </EmptyState>
        </Card>
      )}
      <ul className="flex flex-col gap-4" aria-label={t("history.log")}>
        {groups.map((group) => (
          <li key={group.day} className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1 text-aux text-fg-muted">
              <span>{group.day}</span>
              <span className="mono text-caption">{group.items.length}</span>
            </div>
            <Card padding="none" className="overflow-hidden">
              <ul className="flex flex-col divide-y divide-border">
                {group.items.map((entry) => {
                  const outcome = outcomeLabel(entry.outcome, locale);
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-inset active:bg-inset"
                        data-testid="phone-history-row"
                        onClick={() => {
                          if (desktop === undefined) shell.go("entry", entry.id);
                          else shell.go("mirrorEntry", mirrorEntryParam(desktop, entry.id));
                        }}>
                        <span
                          className="line-clamp-2 text-body leading-[22px] break-words text-fg"
                          data-user-text>
                          {entry.text.trim().length > 0 ? entryPreview(entry) : entry.raw_text}
                        </span>
                        <span className="flex min-w-0 items-center gap-2 text-aux text-fg-muted">
                          <span className="mono shrink-0 text-caption text-fg-subtle">
                            {shortClockLabel(entry.at_ms)}
                          </span>
                          <KindBadge kind={entry.kind} testId="phone-history-kind" />
                          <span className="shrink-0">{outcome.text}</span>
                          {entry.origin !== undefined && (
                            <span
                              className="truncate"
                              data-user-text
                              data-origin={entry.origin.kind}>
                              {t(`history.origin.${entry.origin.kind}`, {
                                device: entry.origin.device,
                              })}
                            </span>
                          )}
                          {entry.scene !== undefined && (
                            <span className="truncate" data-user-text>
                              {sceneLabel(entry.scene, locale)}
                            </span>
                          )}
                          {entry.starred && (
                            <Icon
                              name="star"
                              size={12}
                              className="ml-auto shrink-0 text-accent-text"
                              aria-label={t("history.star")}
                            />
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </li>
        ))}
      </ul>
      {list.more && (
        <div className="flex flex-col items-center gap-1">
          <Button className={TOUCH} onClick={list.loadMore}>
            {t("history.loadMore")}
          </Button>
          <span className="mono text-caption text-fg-subtle">
            {t("history.loaded", {
              shown: formatCount(list.entries.length),
              n: formatCount(list.matching),
            })}
          </span>
        </div>
      )}
    </div>
  );
}
