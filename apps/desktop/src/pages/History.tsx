import {
  type HistoryEntry,
  type Labelled,
  type Locale,
  type TFunction,
  activationHint,
  baseName,
  emptyChoiceHint,
  entryExcerpt,
  entryPreview,
  formatCount,
  formatMs,
  formatTakeLength,
  isImported,
  outcomeLabel,
  outputModeLabel,
  sceneLabel,
  skippedFilesText,
  splitDrop,
  syncsToPhones,
  takeKeys,
  takeKindLabel,
  wasSpoken,
} from "@voltip/shared";
import {
  Badge,
  Button,
  FUNCTION_ICONS,
  FunctionIcon,
  Icon,
  TAKE_FUNCTIONS,
  EmptyState,
  IconButton,
  Input,
  KindBadge,
  MoreMenu,
  SegmentedFit,
  Select,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { inTextField, usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import { AppTile } from "../features/apps/AppTile";
import { useTickingNow } from "../features/dictation/useDictation";
import {
  HISTORY_RANGES,
  HISTORY_SHOWS,
  type HistoryChoice,
  clockLabel,
  dayLabel,
  groupByDay,
  historyChoice,
  historyChoiceLabel,
  historyFilterLabel,
  historyRangeLabel,
  isHistoryFilter,
  textChars,
} from "../features/history/stats";
import {
  SEARCH_DEBOUNCE_MS,
  useDebounced,
  useHistoryEntry,
} from "../features/history/useHistoryList";
import { ImportDialog } from "../features/history/ImportDialog";
import { ImportQueue } from "../features/history/ImportQueue";
import { UnrecognisedRecordings } from "../features/history/Recordings";
import { ResultActions } from "../features/history/ResultActions";
import { shortModel } from "../shell/page-meta";
import { HistoryDetail, type View, sentAsText, shownText } from "./history/HistoryDetail";
import { SearchMatch } from "./history/FixText";
import { HistoryPager } from "./history-list/HistoryPager";
import {
  SPLIT_FILLS,
  revealTop,
  useDetailStartsAtTop,
  useRowsStartAtTop,
  useRowNavigation,
  useSplitHeight,
} from "./history-list/layout";
import { useHistoryPageSize } from "./history-list/page-size";
import { useHistoryPages } from "./history-list/useHistoryPages";
import { DESKTOP_PAGE } from "../shell/page-margins";

export interface HistoryProps {
  /** One of `DESKTOP_HISTORY_FILTERS` (the home statistics lead to their span), or an entry id. */
  initialFilter?: string;
  /** What the search field starts with. */
  initialQuery?: string;
}

/** How an entry ended, as its row and the detail's header say it: an imported file's text was
 *  pasted nowhere (docs/dictation.md §31). */
export function entryOutcome(entry: HistoryEntry, t: TFunction, locale: Locale): Labelled {
  return isImported(entry)
    ? { text: t("history.imports.outcome"), tone: "ok" }
    : outcomeLabel(entry.outcome, locale);
}

/** History: the core's database (docs/dictation.md §4.4, up to 20 000 entries), read one page at a
 *  time through `history_query` — the filters and the search run in the core, the page buttons and
 *  the page size (10 / 20 / 50 / 100 / 200, this window remembers it) are at the foot of the log,
 *  the detail comes from the list or `history_entry`; the log and the detail fill the window's
 *  height side by side, each scrolling inside itself. Star, delete, clear, copy and the
 *  raw-vs-refined diff are all real;
 *  the detail names the dictionary corrections and rules that fired (`HistoryEntry.vocabulary`)
 *  and 加入词典 sends `dictionary_add` with the row's id (docs/dictation.md §16). A take with a
 *  context shows its app and scene in the row and the detail (§18.6); search matches them too. A
 *  voice edit (§19.5) is badged 编辑, reads 「指令 → 结果」 in the row, and its detail shows the
 *  instruction, the rewrite and the original selection (expandable) instead of the diff views.
 *  What a phone sent (§20.6) carries its origin: its takes are badged with the phone, its texts
 *  too, without the model and timings a text does not have. */
export function History({ initialFilter, initialQuery = "" }: HistoryProps) {
  const shell = useShell();
  const { backend } = useBackend();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const state = useUiState();
  const total = state.history_total;
  // Settings › 隐私与数据: whether takes are recorded and how many are kept.
  const retention = state.settings.history;
  // A phone with Sync on gets a copy (docs/dictation.md §20.8).
  const synced = syncsToPhones(state.devices);
  const now = useTickingNow(false);
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<HistoryChoice>(() => historyChoice(initialFilter));
  const everything = filter.range === "all" && filter.show === "all";
  // A route value that is not a range name is an entry id (the home table's row click).
  const [selectedId, setSelectedId] = useState<string | undefined>(
    isHistoryFilter(initialFilter) ? undefined : initialFilter,
  );
  const [view, setView] = useState<View>("polished");
  // docs/dictation.md §31: the files picked or dropped, waiting for the import's options, and the
  // dropped files left out (the dialog names them: it would cover a toast).
  const [importing, setImporting] = useState<{ paths: string[]; skipped: string[] } | undefined>(
    undefined,
  );
  const imports = state.imports;
  const historyOffToast = () => {
    shell.toast({
      message: t("history.imports.historyOff"),
      duration: 5000,
      tone: "danger",
      action: {
        label: t("history.imports.historyOffAction"),
        onClick: () => {
          navigate({ name: "settings", section: "data", anchor: "history_record" });
        },
      },
    });
  };
  const pickFiles = async () => {
    const paths = await backend.importPick(
      t("history.imports.pickTitle"),
      t("history.imports.pickMedia"),
      t("history.imports.pickAll"),
    );
    if (paths.length > 0) setImporting({ paths, skipped: [] });
  };
  // Files dropped on the window import from this page only (the other pages ignore a drop); a
  // file the decoder does not read is named and left out: in the dialog when it is open or opens
  // now (it would cover a toast), else in a toast.
  const onDrop = useEffectEvent((paths: string[]) => {
    const { accepted, rejected } = splitDrop(paths, imports.extensions);
    const skipped = rejected.map(baseName);
    if (importing === undefined && accepted.length === 0) {
      if (skipped.length > 0)
        shell.toast({ message: skippedFilesText(skipped, t), duration: 4000 });
      return;
    }
    if (!retention.enabled) {
      historyOffToast();
      return;
    }
    setImporting((current) =>
      current === undefined
        ? { paths: accepted, skipped }
        : { paths: [...current.paths, ...accepted], skipped: [...current.skipped, ...skipped] },
    );
  });
  useEffect(() => {
    if (!imports.available) return undefined;
    return backend.onFileDrop((paths) => {
      onDrop(paths);
    });
  }, [backend, imports.available]);

  const search = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const [pageSize, setPageSize] = useHistoryPageSize();
  const list = useHistoryPages(filter, search, now, pageSize);
  const visible = list.entries;
  const groups = useMemo(() => groupByDay(visible, now, locale), [visible, now, locale]);
  // A pick stays while it is on the page shown. Once the list moves (another page, filter, search
  // or page size) a pick that is not on the new page gives way to that page's first row; new
  // entries arriving never move it, and an entry opened from the home page stays until the list
  // moves.
  const [pickedIn, setPickedIn] = useState(list.view);
  if (list.settled && pickedIn !== list.view) {
    setPickedIn(list.view);
    if (selectedId !== undefined && !visible.some((e) => e.id === selectedId)) {
      setSelectedId(undefined);
    }
  }
  // Nothing picked yet, or the pick was deleted: the page's first row is the detail, so the pane is
  // never stale and, on page 1, a fresh dictation shows up on the right as soon as the core
  // appends it.
  const selected = useHistoryEntry(selectedId, visible) ?? visible[0];
  // The page scrolls in the shell's <main>; the two columns take its height under what is above
  // them, and the detail starts at its top for each entry.
  const pageRef = useRef<HTMLDivElement>(null);
  const splitRef = useDetailStartsAtTop(selected?.id);
  useSplitHeight(pageRef, splitRef);
  const logId = useId();
  const rowsRef = useRowsStartAtTop(list.view);
  const onRowKey = useRowNavigation(rowsRef, list, pageSize, setSelectedId);
  const highlight = list.settled ? search.trim() : "";
  // Another page or page size from the foot of a long page starts reading at the top of the log.
  const showPage = (page: number) => {
    list.goTo(page);
    revealTop(document.getElementById(logId));
  };
  const showPageSize = (size: typeof pageSize) => {
    setPageSize(size);
    revealTop(document.getElementById(logId));
  };

  const star = (entry: HistoryEntry) => {
    void backend.invoke("history_star", { id: entry.id, starred: !entry.starred });
  };
  const remove = (entry: HistoryEntry) => {
    shell.confirm({
      title: t("history.confirm.deleteTitle"),
      body: t("history.confirm.deleteBody", {
        when: `${dayLabel(entry.at_ms, now, locale)} ${clockLabel(entry.at_ms)}`,
        excerpt: entryExcerpt(entry),
      }),
      confirmLabel: t("common.delete"),
      tone: "danger",
      onConfirm: () => {
        const idx = visible.findIndex((e) => e.id === entry.id);
        const next = visible[idx + 1] ?? visible[idx - 1];
        setSelectedId(next?.id);
        void backend.invoke("history_delete", { id: entry.id });
      },
    });
  };
  const clearAll = () => {
    shell.confirm({
      title: t("history.confirm.clearTitle", { n: formatCount(total) }),
      body: t("history.confirm.clearBody"),
      confirmLabel: t("history.confirm.clear"),
      tone: "danger",
      onConfirm: () => {
        setSelectedId(undefined);
        void backend.invoke("history_clear");
      },
    });
  };
  const starLabel = (entry: HistoryEntry) =>
    entry.starred ? t("history.unstar") : t("history.star");
  const copy = (entry: HistoryEntry) => {
    // The text the detail shows: a voice edit's rewrite, an answer.
    const text = shownText(entry, view);
    void copyWithToast(shell, text, t("history.detail.copied", { n: textChars(text) }));
  };

  // The page's keys: Ctrl F searches, Ctrl C copies the entry in the detail (unless text is
  // selected or a field has the focus: then the copy is the text's), Del deletes it (confirmed).
  const searchId = useId();
  usePageShortcuts((e) => {
    if (withCommand(e) && e.key.toLowerCase() === "f") {
      const box = document.getElementById(searchId);
      box?.focus();
      if (box instanceof HTMLInputElement) box.select();
      return true;
    }
    if (selected === undefined || inTextField(e.target)) return false;
    if (withCommand(e) && e.key.toLowerCase() === "c") {
      if ((window.getSelection()?.toString() ?? "").length > 0) return false;
      copy(selected);
      return true;
    }
    if (e.key === "Delete" && !withCommand(e) && !e.altKey && !e.shiftKey) {
      remove(selected);
      return true;
    }
    return false;
  });

  return (
    <div
      ref={pageRef}
      className={`history-page flex flex-col gap-4 ${DESKTOP_PAGE}`}
      data-testid="page-history">
      {/* docs/dictation.md §31: the files being imported, until Voltip closes. */}
      <ImportQueue
        onView={(entry) => {
          setSelectedId(entry);
        }}
      />

      {/* docs/dictation.md §26: the kept recordings no text came from, for 重新识别. */}
      <UnrecognisedRecordings />

      {importing !== undefined && (
        <ImportDialog
          paths={importing.paths}
          skipped={importing.skipped}
          onClose={() => {
            setImporting(undefined);
          }}
        />
      )}

      {/* Keep query controls and pagination with the log. The controls span both
          columns, including the detail of an entry opened from another page. */}
      <div
        ref={splitRef}
        className={`history-split grid grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,2fr)_minmax(0,3fr)] ${SPLIT_FILLS}`}>
        <div
          id={logId}
          data-testid="history-log"
          className="history-log min-w-0 scroll-mt-6 lg:min-h-0">
          <div className="history-tools">
            <Input
              className="history-search"
              id={searchId}
              icon="search"
              keys="Ctrl F"
              placeholder={t("history.search.placeholder")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              size="sm"
              aria-label={t("history.search.label")}
            />
            {/* One line: how far back, then what is shown of it; the two hold together. */}
            <div
              className="history-filters flex min-w-0 items-center gap-2"
              data-testid="history-filters">
              <div className="history-range">
                <Icon name="calendar" />
                <Select
                  size="sm"
                  className="shrink-0"
                  aria-label={t("history.filter.rangeLabel")}
                  value={filter.range}
                  onChange={(range) => {
                    setFilter({ ...filter, range });
                  }}
                  options={HISTORY_RANGES.map((range) => ({
                    value: range,
                    label: historyRangeLabel(range, t),
                  }))}
                />
              </div>
              <SegmentedFit
                label={t("history.filter.label")}
                variant="soft"
                size="sm"
                value={filter.show}
                onChange={(show) => {
                  setFilter({ ...filter, show });
                }}
                className="[&_button]:px-2"
                options={HISTORY_SHOWS.map((show) => ({
                  value: show,
                  label: historyFilterLabel(show, t),
                }))}
              />
            </div>
            {imports.available && (
              <Button
                size="md"
                className="history-import"
                variant="outline"
                icon="upload"
                title={t("history.imports.buttonHint")}
                data-testid="history-import"
                onClick={() => {
                  if (!retention.enabled) {
                    historyOffToast();
                    return;
                  }
                  void pickFiles();
                }}>
                {t("history.imports.button")}
              </Button>
            )}
          </div>
          <section className="desktop-card history-list">
            <header className="sr-only">
              <div>
                <span data-panel-title="">
                  {t("history.logCount", { n: list.matching, count: formatCount(list.matching) })}
                </span>
              </div>
            </header>
            {total === 0 && (
              <EmptyState compact icon="history" title={t("history.empty.none")}>
                {t("history.empty.noneBody", {
                  hint: activationHint(
                    state.settings.activation,
                    takeKeys(state, t).talk?.join("+") ?? state.settings.hotkey,
                    locale,
                  ),
                })}
              </EmptyState>
            )}
            {/* Only for an answer to the current filter and search, and in the words of that search
              (the box may already hold newer text): no flash before the first answer. */}
            {total > 0 && list.settled && list.matching === 0 && (
              // A search inside a filter says where it looked and can widen to all entries.
              <EmptyState
                compact
                icon={search ? "search" : "history"}
                title={
                  search
                    ? everything
                      ? t("history.empty.noMatch", { query: search })
                      : t("history.empty.noMatchInFilter", {
                          filter: historyChoiceLabel(filter, t),
                          query: search,
                        })
                    : t("history.empty.noneInFilter", { filter: historyChoiceLabel(filter, t) })
                }
                actions={
                  search ? (
                    <>
                      <Button
                        size="sm"
                        variant="text"
                        onClick={() => {
                          setQuery("");
                        }}>
                        {t("history.empty.clearSearch")}
                      </Button>
                      {!everything && (
                        <Button
                          size="sm"
                          variant="text"
                          onClick={() => {
                            setFilter(historyChoice("all"));
                          }}>
                          {t("history.empty.searchAll")}
                        </Button>
                      )}
                    </>
                  ) : undefined
                }>
                {search
                  ? everything
                    ? t("history.empty.noMatchBody", { n: formatCount(total) })
                    : t("history.empty.noMatchInFilterBody")
                  : emptyChoiceHint(filter, t)}
              </EmptyState>
            )}
            <ul
              ref={rowsRef}
              className="history-rows flex flex-col lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
              data-testid="history-rows"
              aria-label={t("history.log")}>
              {groups.map((g) => (
                <li key={g.day} className="history-group">
                  <div className="history-date">
                    <span>{g.day}</span>
                    <span className="tabular-nums">
                      {t("history.recordings.count", { n: g.items.length })}
                    </span>
                  </div>
                  <ul>
                    {g.items.map((e) => {
                      const active = e.id === selected?.id;
                      const outcome = entryOutcome(e, t, locale);
                      // The model and its times, or an imported file's length (§31); a phone's text
                      // has neither, and a selection's translation (§39.11) no speech model.
                      const facts = sentAsText(e)
                        ? undefined
                        : {
                            model: wasSpoken(e) ? shortModel(e.asr_model) : undefined,
                            took:
                              e.file !== undefined
                                ? formatTakeLength(e.file.duration_ms, locale)
                                : formatMs(e.asr_ms + (e.refine_ms ?? 0)),
                          };
                      const meta = [facts?.model, facts?.took, outcome.text]
                        .filter((part) => part !== undefined)
                        .join(" · ");
                      const title =
                        e.app?.name ??
                        e.file?.name ??
                        e.origin?.device ??
                        takeKindLabel(e.kind, locale);
                      const source = e.edit?.instruction ?? e.raw_text;
                      const paired =
                        e.kind === "ask" ||
                        e.kind === "translate_selection" ||
                        (e.kind === "edit" && e.edit !== undefined);
                      const preview = entryPreview(e);
                      const searched = search.trim().toLowerCase();
                      const showRaw =
                        searched !== "" &&
                        !preview.toLowerCase().includes(searched) &&
                        source.toLowerCase().includes(searched);
                      return (
                        <li
                          key={e.id}
                          data-testid="history-row"
                          data-entry-id={e.id}
                          className={`history-row group relative rounded-row ${active ? "row-selected" : ""}`}>
                          <button
                            type="button"
                            aria-pressed={active}
                            title={meta}
                            onKeyDown={(event) => onRowKey(event, e.id)}
                            onClick={() => setSelectedId(e.id)}
                            className="history-row-open">
                            {e.app ? (
                              <span className="history-app-icon">
                                <AppTile app={e.app} size="line" />
                              </span>
                            ) : (
                              <FunctionIcon
                                kind={e.origin ? "phone" : TAKE_FUNCTIONS[e.kind]}
                                icon={
                                  e.file
                                    ? "paper"
                                    : e.origin
                                      ? "phone"
                                      : FUNCTION_ICONS[TAKE_FUNCTIONS[e.kind]]
                                }
                                size={32}
                              />
                            )}
                            <span className="history-row-body">
                              <span className="history-row-head">
                                {e.app ? (
                                  <span
                                    className="history-context"
                                    data-testid="history-context"
                                    title={t("history.context.label")}>
                                    <strong data-user-text title={e.app.name}>
                                      <SearchMatch text={e.app.name} query={highlight} />
                                    </strong>
                                    {e.scene && (
                                      <span
                                        className="history-scene"
                                        {...(e.scene.builtin === undefined
                                          ? { "data-user-text": "" }
                                          : {})}>
                                        {sceneLabel(e.scene, locale)}
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <strong data-user-text title={title}>
                                    {title}
                                  </strong>
                                )}
                                {e.starred && (
                                  <Icon
                                    name="star"
                                    size={13}
                                    className="star-on"
                                    fill="currentColor"
                                  />
                                )}
                                {outcome.tone !== "ok" && (
                                  <span className="history-row-warning">
                                    <Icon name="alert" size={14} />
                                    {t("history.filter.failed")}
                                  </span>
                                )}
                                <time>{clockLabel(e.at_ms).slice(0, 5)}</time>
                              </span>
                              {paired ? (
                                <span
                                  className="history-preview truncate"
                                  data-testid={`history-${e.kind}-row`}>
                                  <span className="text-fg-muted" data-user-text>
                                    {source}
                                  </span>
                                  <span className="px-1 text-fg-subtle" aria-hidden>
                                    →
                                  </span>
                                  <span data-user-text>{preview}</span>
                                </span>
                              ) : (
                                <span className="history-preview truncate" data-user-text>
                                  <SearchMatch
                                    text={showRaw ? source : preview}
                                    query={highlight}
                                  />
                                </span>
                              )}
                              <span className="history-row-info">
                                {e.file !== undefined && (
                                  // docs/dictation.md §31: an imported file, by its name.
                                  <span
                                    className="flex min-w-0 shrink items-center gap-1"
                                    data-testid="history-file"
                                    title={e.file.name}>
                                    <Badge tone="accent">{t("history.imports.badge")}</Badge>
                                    <span className="truncate text-fg-muted" data-user-text>
                                      {e.file.name}
                                    </span>
                                  </span>
                                )}
                                {e.origin !== undefined && (
                                  // docs/dictation.md §20.6: a phone's take or text.
                                  <span data-testid="history-origin" data-origin={e.origin.kind}>
                                    <Badge>
                                      <span data-user-text>
                                        {t(`history.origin.${e.origin.kind}`, {
                                          device: e.origin.device,
                                        })}
                                      </span>
                                    </Badge>
                                  </span>
                                )}
                                {e.mode !== "whole_take" && (
                                  // docs/dictation.md §12: only the streaming modes get a badge; the
                                  // whole take is the default and stays quiet.
                                  <span data-testid="history-mode" data-mode={e.mode}>
                                    <Badge tone="accent">{outputModeLabel(e.mode, locale)}</Badge>
                                  </span>
                                )}
                                <KindBadge kind={e.kind} testId="history-kind" />
                                {/* How it ended reads whole; a long model name gives way to it. */}
                                <span
                                  className="history-row-meta"
                                  title={meta}
                                  data-testid="history-row-meta">
                                  {facts !== undefined && (
                                    <>
                                      {facts.model !== undefined && (
                                        <span className="min-w-0 shrink-[99] truncate">
                                          {facts.model}
                                        </span>
                                      )}
                                      <span className="shrink-0">
                                        {`${facts.model === undefined ? "" : " · "}${facts.took} · `}
                                      </span>
                                    </>
                                  )}
                                  <span
                                    className={`min-w-0 truncate ${
                                      outcome.tone === "danger"
                                        ? "text-danger"
                                        : outcome.tone === "warn"
                                          ? "text-warning"
                                          : ""
                                    }`}>
                                    {outcome.text}
                                  </span>
                                </span>
                              </span>
                            </span>
                          </button>
                          <span className="history-row-actions">
                            <span>
                              <IconButton
                                icon="star"
                                label={starLabel(e)}
                                className={e.starred ? "star-on!" : undefined}
                                onClick={() => {
                                  star(e);
                                }}
                              />
                            </span>
                            {/* Copy, or paste into the window the user came from. */}
                            <ResultActions entry={e} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
            {list.matching > 0 && (
              // docs/dictation.md §4.4: where the page is, the page buttons and the page size.
              <HistoryPager
                page={list.page}
                pages={list.pages}
                matching={list.matching}
                searching={search.trim() !== ""}
                size={pageSize}
                onPage={showPage}
                onSize={showPageSize}
              />
            )}
          </section>
        </div>
        <section className="desktop-card history-reader lg:min-h-0 lg:overflow-y-auto">
          {!selected ? (
            <EmptyState icon="history" title={t("history.empty.pick")}>
              {t("history.empty.pickHint")}
            </EmptyState>
          ) : (
            <HistoryDetail
              entry={selected}
              when={`${dayLabel(selected.at_ms, now, locale)} · ${clockLabel(selected.at_ms)}`}
              outcome={entryOutcome(selected, t, locale)}
              query={highlight}
              view={view}
              onView={setView}
              onCopy={() => {
                copy(selected);
              }}
              onStar={() => {
                star(selected);
              }}
              onRemove={() => {
                remove(selected);
              }}
              starLabel={starLabel(selected)}
            />
          )}
        </section>
      </div>
      <footer className="history-storage flex flex-wrap items-center">
        <Icon name="monitor" size={16} />
        <div className="flex min-w-0 grow basis-60 flex-wrap items-center gap-x-2">
          <div className="history-storage-title" data-testid="history-banner-title">
            {synced ? t("history.banner.titleSynced") : t("history.banner.title")}
          </div>
          <div
            className="history-storage-limit"
            data-testid="history-retention"
            data-enabled={retention.enabled}>
            {retention.enabled
              ? t("history.banner.retention", { keep: formatCount(retention.keep) })
              : t("history.banner.off", { n: formatCount(total) })}
          </div>
        </div>
        <div className="history-storage-actions">
          <span
            className="tabular-nums"
            title={t(
              "history.banner.saved",
            )}>{`${formatCount(total)} / ${formatCount(retention.keep)}`}</span>
          <Button
            size="sm"
            variant="text"
            onClick={() => {
              navigate({ name: "settings", section: "data", anchor: "history_record" });
            }}>
            {t("history.banner.settings")}
          </Button>
          <MoreMenu
            label={t("history.more")}
            align="end"
            data-testid="history-more"
            sections={[
              {
                items: [
                  {
                    kind: "action",
                    id: "clear",
                    label: t("history.banner.clearAll"),
                    icon: "trash",
                    disabled: total === 0,
                  },
                ],
              },
            ]}
            onSelect={clearAll}
          />
        </div>
      </footer>
    </div>
  );
}
