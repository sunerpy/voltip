import {
  PERSONAL_DICTIONARY,
  activeDictionary,
  profileChoices,
  profileTitle,
  relativeTime,
  type DictionaryTarget,
  type Suggestion,
  type TFunction,
} from "@voltip/shared";
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  Popover,
  Segmented,
  Table,
  cx,
  useI18n,
  useNow,
  useUiState,
  type TableColumn,
} from "@voltip/ui";
import { type KeyboardEvent, useRef, useState } from "react";
import { useRouter } from "../../app/router";
import { ClearFilters, Search } from "../../features/vocabulary/Workspace";
import { IgnoredList } from "./IgnoredList";
import { Line, Pair } from "./parts";
import { SuggestionReview, SuggestionSources, useSuggestionPreview } from "./SuggestionReview";
import {
  actionProblem,
  passes,
  suggestionKey,
  undecided,
  type BatchNotice,
  type BatchUndoFailure,
  type RowAction,
  type SuggestionsFilter,
  type SuggestionsView,
} from "./useSuggestions";
import "./suggestions.css";

/** Keep the search and scope visible when the list scrolls. */
export function SuggestionTools({ view }: { view: SuggestionsView }) {
  const { t } = useI18n();
  if (
    view.load.kind !== "answered" ||
    view.load.answer.status !== "ready" ||
    (!view.load.answer.total && !view.rows.length)
  )
    return null;
  return (
    <>
      <Search label={t("dictionary.searchHints")} query={view.query} onChange={view.setQuery} />
      <Segmented<SuggestionsFilter>
        label={t("dictionary.suggestions.filter.label")}
        size="sm"
        value={view.filter}
        onChange={view.setFilter}
        options={[
          { value: "repeated", label: t("dictionary.suggestions.filter.repeated") },
          { value: "all", label: t("dictionary.suggestions.filter.all") },
        ]}
      />
    </>
  );
}

function batchUndoFailureText(failure: BatchUndoFailure, t: TFunction): string {
  switch (failure.kind) {
    case "expired":
      return t("dictionary.suggestions.batch.undoFailed.expired");
    case "gone":
    case "changed":
      return t(`dictionary.suggestions.batch.undoFailed.${failure.kind}`, { term: failure.term });
    case "failed":
      return t("dictionary.suggestions.batch.undoFailed.failed", {
        message: actionProblem(failure.message, t),
      });
  }
}

/** What a batch did, in a sentence. */
function batchText(
  notice: Extract<BatchNotice, { kind: "accept" | "ignore" }>,
  t: TFunction,
): string {
  const n = notice.keys.length;
  if (notice.kind === "ignore") return t("dictionary.suggestions.batch.ignored", { n });
  if (n === 0) return t("dictionary.suggestions.batch.refused", { n: notice.refused });
  return notice.refused === 0
    ? t("dictionary.suggestions.batch.accepted", { n })
    : t("dictionary.suggestions.batch.acceptedSome", { n, refused: notice.refused });
}

/** The batches over the list, newest first: what each did, and its 撤销 while there is one. */
function BatchNotices({ view }: { view: SuggestionsView }) {
  const { t } = useI18n();
  const state = useUiState();
  const sourceId = state.dictionary_profiles?.target.id ?? PERSONAL_DICTIONARY;
  if (view.batches.length === 0) return null;
  return (
    <div className="learn-notices">
      {view.batches.map((notice) => {
        if (notice.kind === "failed") {
          return (
            <div key={notice.id} role="status" data-testid="suggestions-batch">
              <Line
                tone="danger"
                text={t("dictionary.suggestions.actionFailed", {
                  message: actionProblem(notice.message, t),
                })}
              />
            </div>
          );
        }
        const book =
          notice.profile && notice.profile !== sourceId
            ? profileChoices(state).find((p) => p.id === notice.profile)
            : undefined;
        const text =
          book && notice.keys.length
            ? profileTitle(book, t) + " · " + batchText(notice, t)
            : batchText(notice, t);
        const tone = notice.keys.length === 0 || notice.refused > 0 ? "warn" : "info";
        return (
          <div
            key={notice.id}
            role="status"
            data-testid="suggestions-batch"
            className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-2">
              <Line tone={tone} text={text} />
              {notice.undo !== undefined && notice.failure === undefined && (
                <Button
                  size="sm"
                  variant="text"
                  aria-label={t("dictionary.suggestions.batch.undo", { what: text })}
                  loading={notice.undoing}
                  onClick={() => {
                    view.undoBatch(notice.id);
                  }}>
                  {t("dictionary.suggestions.undo")}
                </Button>
              )}
            </div>
            {notice.failure !== undefined && (
              <Line tone="danger" text={batchUndoFailureText(notice.failure, t)} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The shortcuts appear on hover and keyboard focus only. An add to a different dictionary is
 * always done on the named action in the review, not from an unlabeled row shortcut. */
function RowCommands({
  row,
  action,
  view,
  other,
  conflict,
  details,
}: {
  row: Suggestion;
  action: RowAction | undefined;
  view: SuggestionsView;
  other: boolean;
  conflict: boolean;
  details: () => void;
}) {
  const { t } = useI18n();
  const names = { heard: row.heard, polished: row.polished };
  const canUndo = action?.kind === "accepted" || action?.kind === "ignored";
  return (
    <div className="learn-commands" onClick={(e) => e.stopPropagation()}>
      {!view.checked.size && (
        <div className="learn-shortcuts">
          {undecided(action) && (
            <>
              {!other && (
                <IconButton
                  size={28}
                  icon="plus"
                  label={t("dictionary.suggestions.row.accept", names)}
                  disabled={view.busy}
                  onClick={() => (conflict ? view.inspect(row) : view.accept(row))}
                />
              )}
              <IconButton
                size={28}
                icon="minus"
                label={t("dictionary.suggestions.row.ignore", names)}
                disabled={view.busy}
                onClick={() => view.ignore(row)}
              />
            </>
          )}
          {canUndo && (
            <Button
              size="sm"
              variant="text"
              aria-label={t("dictionary.suggestions.row.undo", names)}
              disabled={view.busy}
              onClick={() => view.undo(row)}>
              {t("dictionary.suggestions.undo")}
            </Button>
          )}
        </div>
      )}
      <IconButton
        icon={conflict ? "alert" : "chevronRight"}
        className={cx("learn-chevron", conflict && "learn-blocked")}
        label={t("dictionary.suggestions.row.details", names)}
        aria-expanded={view.expanded === suggestionKey(row)}
        onClick={details}
      />
    </div>
  );
}

export interface SuggestionsPanelProps {
  view: SuggestionsView;
  onShowEntry: (entry: string, target?: DictionaryTarget) => void;
}

/** The current profile is the source. It's also the initial destination, until changed under
 * 加入到. Selecting a row previews it; checking rows builds one plan with a single undo. */
export function SuggestionsPanel({ view, onShowEntry }: SuggestionsPanelProps) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const now = useNow();
  const { load, visible, actions, selectable, checked } = view;
  const answer = load.kind === "answered" ? load.answer : undefined;
  const allChecked = selectable.length > 0 && checked.size === selectable.length;
  const review = useSuggestionPreview(view);
  const [showReview, setShowReview] = useState(false);
  const [confirmIgnore, setConfirmIgnore] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const ignoreAll = useRef<HTMLButtonElement>(null);
  const layout = useRef<HTMLDivElement>(null);
  const selectedKey = review.current && suggestionKey(review.current);
  const rowNode = (index: number) =>
    list.current?.querySelectorAll<HTMLElement>(".learn-table tbody tr")[index];

  function openReview() {
    setShowReview(true);
    requestAnimationFrame(() => {
      const backButton = layout.current?.querySelector<HTMLButtonElement>(".learn-back");
      if (backButton?.offsetWidth) backButton.focus();
    });
  }
  function back() {
    setShowReview(false);
    const index = visible.findIndex((r) => suggestionKey(r) === selectedKey);
    requestAnimationFrame(() => rowNode(index)?.focus());
  }
  function read(row: Suggestion) {
    if (checked.size && undecided(actions.get(suggestionKey(row)))) {
      view.select([row], !checked.has(suggestionKey(row)));
    } else {
      view.inspect(row);
      openReview();
    }
  }
  function move(e: KeyboardEvent<HTMLDivElement>) {
    if (
      e.defaultPrevented ||
      e.altKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.metaKey ||
      e.nativeEvent.isComposing
    )
      return;
    const focused = e.target;
    if (!(focused instanceof HTMLElement) || !focused.matches(".learn-table tbody tr")) return;
    const len = visible.length;
    const index = focused instanceof HTMLTableRowElement ? focused.sectionRowIndex : -1;
    if (index < 0) return;
    const next =
      e.key === "ArrowUp"
        ? Math.max(0, index - 1)
        : e.key === "ArrowDown"
          ? Math.min(len - 1, index + 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? len - 1
              : undefined;
    if (next === undefined) return;
    e.preventDefault();
    const row = visible[next];
    if (row && !checked.size) view.inspect(row);
    rowNode(next)?.focus();
  }
  const columns: TableColumn<Suggestion>[] = [
    {
      id: "select",
      header: (
        <Checkbox
          label={t("dictionary.suggestions.select.all")}
          checked={allChecked}
          indeterminate={checked.size > 0 && !allChecked}
          disabled={!selectable.length || view.busy}
          onChange={(on) => view.select(selectable, on)}
        />
      ),
      width: "var(--learn-check)",
      align: "center",
      cell: (row) => {
        const key = suggestionKey(row),
          action = actions.get(key);
        if (action && action.kind !== "busy" && !undecided(action))
          return <Icon name={"saved" in action ? "check" : "minus"} size={16} />;
        return (
          <Checkbox
            label={t("dictionary.suggestions.select.row", {
              heard: row.heard,
              polished: row.polished,
            })}
            checked={checked.has(key)}
            disabled={view.busy}
            onChange={(on) => view.select([row], on)}
          />
        );
      },
    },
    {
      id: "pair",
      header: (
        <span className="learn-pair-label" aria-label={t("dictionary.suggestions.column.pair")}>
          <span>{t("dictionary.learn.heard")}</span>
          <span>→</span>
          <span>{t("dictionary.learn.written")}</span>
        </span>
      ),
      minWidth: 160,
      cell: (row) => <Pair heard={row.heard} polished={row.polished} testId="suggestion-pair" />,
    },
    {
      id: "source",
      header: t("dictionary.learn.source"),
      width: "var(--learn-source)",
      cell: (row) => {
        const action = actions.get(suggestionKey(row));
        if (action && "saved" in action) {
          const book = profileChoices(state).find((p) => p.id === action.saved.profile);
          return (
            <span className="learn-added" title={profileTitle(book, t)}>
              {t("dictionary.suggestions.accepted")}
            </span>
          );
        }
        if (action?.kind === "ignored" || (action?.kind === "batched" && action.what === "ignore"))
          return <span>{t("dictionary.suggestions.ignored")}</span>;
        return <SuggestionSources row={row} inTable />;
      },
    },
    {
      id: "count",
      header: t("dictionary.suggestions.column.count"),
      width: "var(--learn-count)",
      align: "center",
      cell: (row) => String(row.count),
    },
    {
      id: "last",
      header: t("dictionary.suggestions.column.last"),
      width: "var(--learn-recent)",
      align: "center",
      cell: (row) => relativeTime(Math.floor(row.last_at_ms / 1000), now, locale),
    },
    {
      id: "review",
      header: "",
      width: "var(--learn-last)",
      cell: (row) => {
        const key = suggestionKey(row);
        const conflict = review.preview?.conflicts.has(key) || actions.get(key)?.kind === "refused";
        return (
          <RowCommands
            row={row}
            action={actions.get(key)}
            view={view}
            other={review.other}
            conflict={conflict}
            details={() => {
              view.inspect(row, true);
              openReview();
            }}
          />
        );
      },
    },
  ];

  const empty =
    load.kind === "loading" ? (
      <EmptyState compact title={t("dictionary.suggestions.loading")} />
    ) : load.kind === "failed" ? (
      <EmptyState
        compact
        icon="alert"
        title={t("dictionary.suggestions.loadFailed", { message: load.message })}
      />
    ) : load.answer.status === "history_off" ? (
      <EmptyState
        icon="history"
        title={t("dictionary.suggestions.empty.historyOffTitle")}
        actions={
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              navigate({ name: "settings", section: "data", anchor: "history_record" });
            }}>
            {t("dictionary.suggestions.empty.openPrivacy")}
          </Button>
        }>
        {t("dictionary.suggestions.empty.historyOff")}
      </EmptyState>
    ) : view.query.trim() ? (
      <EmptyState
        compact
        icon="search"
        title={t("dictionary.noHints")}
        actions={
          <ClearFilters
            clear={() => {
              view.setQuery("");
              view.setFilter("all");
            }}
          />
        }
      />
    ) : load.answer.refined === 0 && load.answer.edited === 0 ? (
      <EmptyState icon="sparkles" title={t("dictionary.suggestions.empty.noPolishedTitle")}>
        {t("dictionary.suggestions.empty.noPolished")}
      </EmptyState>
    ) : load.answer.total > 0 && view.filter === "repeated" ? (
      <EmptyState
        icon="book"
        title={t("dictionary.suggestions.empty.noneRepeatedTitle")}
        actions={
          <Button
            size="sm"
            onClick={() => {
              view.setFilter("all");
            }}>
            {t("dictionary.suggestions.empty.showAll")}
          </Button>
        }>
        {t("dictionary.suggestions.empty.noneRepeated", { n: load.answer.total })}
      </EmptyState>
    ) : (
      <EmptyState icon="book" title={t("dictionary.suggestions.empty.noneTitle")}>
        {load.answer.edited === 0
          ? t("dictionary.suggestions.empty.none", { n: load.answer.refined })
          : load.answer.refined === 0
            ? t("dictionary.suggestions.empty.noneEdited", { n: load.answer.edited })
            : t("dictionary.suggestions.empty.noneBoth", {
                refined: load.answer.refined,
                edited: load.answer.edited,
              })}
      </EmptyState>
    );

  /** Under the list: the takes compared, then what the list shows and what it does not. */
  const footer = (() => {
    if (answer?.status !== "ready") return undefined;
    // The suggestions the filter takes, of all of them, and how many the answer lists.
    const inView = view.filter === "all" ? answer.total : answer.repeated;
    const listed = view.query.trim()
      ? visible.length
      : answer.pairs.filter((p) => passes(p, view.filter)).length;
    const hiddenOnce = view.filter === "repeated" ? answer.total - answer.repeated : 0;
    return [
      t("dictionary.suggestions.footer", { n: answer.scanned, refined: answer.refined }),
      ...(answer.edited > 0 ? [t("dictionary.suggestions.edited", { n: answer.edited })] : []),
      ...(answer.skipped > 0 ? [t("dictionary.suggestions.skipped", { n: answer.skipped })] : []),
      inView > listed
        ? t("dictionary.suggestions.more", { shown: listed, total: inView })
        : t("dictionary.suggestions.shown", { n: visible.length }),
      ...(hiddenOnce > 0 ? [t("dictionary.suggestions.hiddenOnce", { n: hiddenOnce })] : []),
    ].join(" · ");
  })();

  const showing = !!selectedKey && showReview;
  const hidden =
    answer?.status === "ready" && view.filter === "repeated" ? answer.total - answer.repeated : 0;
  return (
    <div
      className="learn-layout"
      ref={layout}
      data-open={showing}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (layout.current?.querySelector('[role="dialog"], [role="menu"]')) return;
        if (showing && layout.current?.querySelector<HTMLElement>(".learn-back")?.offsetWidth) {
          e.preventDefault();
          back();
        } else if (checked.size) {
          e.preventDefault();
          view.select(selectable, false);
        }
      }}>
      <div className="learn-inbox">
        <div className="learn-head">
          <Icon name="history" size={14} />
          <span className="truncate" data-user-text>
            {t("dictionary.learn.from", { name: activeDictionary(state, t) })}
          </span>
          <Popover
            label={t("dictionary.learn.about")}
            trigger={<Icon name="info" size={14} />}
            triggerClassName="learn-info"
            panel>
            <div className="learn-info-body" data-testid="suggestions-explain">
              <strong>{t("dictionary.suggestions.explainTitle")}</strong>
              <p>{t("dictionary.suggestions.filterNote")}</p>
              <p>{t("dictionary.suggestions.explain")}</p>
              <p>{t("dictionary.suggestions.undoNote")}</p>
              {state.settings.learn_hotkey == null && (
                <div data-testid="suggestions-learn-hint">
                  <p>{t("dictionary.suggestions.hint")}</p>
                  <Button
                    size="sm"
                    onClick={() =>
                      navigate({ name: "settings", section: "speak", anchor: "learn_hotkey" })
                    }>
                    {t("dictionary.suggestions.hintSet")}
                  </Button>
                </div>
              )}
            </div>
          </Popover>
          <span className="grow" />
          {checked.size > 0 && (
            <Button size="sm" variant="text" onClick={() => view.select(selectable, false)}>
              {t("dictionary.suggestions.selection.clear")}
            </Button>
          )}
          {selectable.length > 0 && (
            <button
              type="button"
              className="learn-ignore-all"
              ref={ignoreAll}
              disabled={view.busy}
              onClick={() => setConfirmIgnore(true)}>
              {t("dictionary.suggestions.ignoreAll", { n: selectable.length })}
            </button>
          )}
        </div>
        <BatchNotices view={view} />
        <div className="learn-list" ref={list} onKeyDown={move}>
          {!visible.length ? (
            empty
          ) : (
            <Table
              label={t("dictionary.suggestions.table")}
              columns={columns}
              rows={visible}
              rowKey={suggestionKey}
              onSelect={read}
              selectedKey={!checked.size ? selectedKey : undefined}
              className="learn-table"
              rowClassName={(row) => cx(checked.has(suggestionKey(row)) && "learn-checked")}
            />
          )}
          <IgnoredList />
        </div>
        {footer !== undefined && (
          <div
            className="learn-footer"
            data-testid="suggestions-footer"
            data-selected={checked.size > 0}>
            <span className="learn-footer-data" title={footer}>
              {footer}
            </span>
            {hidden > 0 && !!visible.length && (
              <Button size="sm" variant="text" onClick={() => view.setFilter("all")}>
                {t("dictionary.suggestions.empty.showAll")}
              </Button>
            )}
            {state.vocabulary_ignored.length > 0 && (
              <Button
                variant="text-muted"
                size="sm"
                onClick={() => {
                  const panel = list.current?.querySelector<HTMLElement>(
                    '[data-testid="suggestions-ignored"]',
                  );
                  panel?.scrollIntoView({ block: "nearest" });
                  panel?.querySelector<HTMLElement>("button")?.focus();
                }}>
                {t("dictionary.suggestions.ignoredList.table")}
              </Button>
            )}
            {checked.size > 0 && (
              <Button className="learn-selected" size="sm" variant="primary" onClick={openReview}>
                {t("dictionary.learn.review", { n: checked.size })}
                <Icon name="chevronRight" size={14} />
              </Button>
            )}
          </div>
        )}
      </div>
      <SuggestionReview view={view} review={review} onShowEntry={onShowEntry} back={back} />
      <Dialog
        open={confirmIgnore}
        title={t("dictionary.learn.removeAll", { n: selectable.length })}
        hint=""
        onClose={() => {
          setConfirmIgnore(false);
          ignoreAll.current?.focus();
        }}
        actions={
          <>
            <Button
              data-autofocus
              onClick={() => {
                setConfirmIgnore(false);
                ignoreAll.current?.focus();
              }}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={!selectable.length || view.busy}
              onClick={() => {
                setConfirmIgnore(false);
                view.ignoreShown();
                rowNode(0)?.focus();
              }}>
              {t("dictionary.suggestions.ignore")}
            </Button>
          </>
        }>
        {t("dictionary.learn.removeNote")}
      </Dialog>
    </div>
  );
}
