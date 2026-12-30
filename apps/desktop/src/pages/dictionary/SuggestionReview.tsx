import {
  MAX_HEARD_AS,
  PERSONAL_DICTIONARY,
  Vocabulary,
  acceptSuggestions,
  activeDictionary,
  profileChoices,
  profileTitle,
  relativeTime,
  shortForm,
  suggestionDraft,
  suggestionTarget,
  type BatchAcceptOutcome,
  type DictionaryTarget,
  type Suggestion,
  type SuggestionRefusal,
  type TFunction,
} from "@voltip/shared";
import { Button, Dialog, Icon, IconButton, cx, useI18n, useNow, useUiState } from "@voltip/ui";
import { useId, useMemo, useRef, useState } from "react";
import { useRouter } from "../../app/router";
import { useBacktest } from "../history/useBacktest";
import { BookChoice, BookIcon } from "./BookChoice";
import { useBookEntries } from "./useBookEntries";
import { Line, Pair } from "./parts";
import {
  actionProblem,
  suggestionKey,
  undecided,
  type RowAction,
  type SavedPair,
  type SuggestionsView,
  type UndoFailure,
} from "./useSuggestions";

const CLASH_KEY = {
  heard_is_term: "heardIsTerm",
  heard_taken: "heardTaken",
  term_taken: "termTaken",
  disabled: "disabled",
  too_many: "tooMany",
} as const;

function refusalText(refusal: SuggestionRefusal, row: Suggestion, t: TFunction): string {
  switch (refusal.kind) {
    case "rule":
      return t("dictionary.suggestions.refusal.rule", {
        name: refusal.name,
        polished: row.polished,
        becomes: refusal.becomes,
      });
    case "entry":
      return t(`dictionary.suggestions.refusal.${CLASH_KEY[refusal.clash]}`, {
        heard: row.heard,
        polished: row.polished,
        term: refusal.term,
        max: MAX_HEARD_AS,
      });
    case "full":
      return t("dictionary.suggestions.refusal.full", { max: refusal.max });
    case "failed":
      return t("dictionary.suggestions.refusal.failed", {
        message: actionProblem(refusal.message, t),
      });
  }
}

function undoFailureText(failure: UndoFailure, t: TFunction): string {
  return failure.kind === "failed"
    ? t("dictionary.suggestions.undoFailed.failed", { message: actionProblem(failure.message, t) })
    : t(`dictionary.suggestions.undoFailed.${failure.kind}`);
}

/** The recognised text around the heard words, with those words lit. */
function Example({
  snippet,
  heard,
  corrected = false,
}: {
  snippet: string;
  heard: string;
  corrected?: boolean;
}) {
  if (!heard) return <>{snippet}</>;
  const at = snippet.indexOf(heard);
  if (at < 0) return <>{snippet}</>;
  return (
    <>
      {snippet.slice(0, at)}
      <span
        className={cx(
          "rounded-[0.3em] px-[0.15em] font-medium text-fg",
          corrected ? "learn-corrected" : "bg-mark",
        )}>
        {heard}
      </span>
      {snippet.slice(at + heard.length)}
    </>
  );
}

/** What 加入词典 would save and what it would change in the recent takes (the history page's
 *  backtest, none left out), and a warning when the heard form is short enough to change other
 *  words; once the row is decided, only where it came from. */
function Details({ row, backtestActive }: { row: Suggestion; backtestActive: boolean }) {
  const { t } = useI18n();
  const { dictionary } = useUiState();
  const label = useId();
  const backtest = useBacktest(
    backtestActive ? suggestionDraft(dictionary, row.heard, row.polished) : undefined,
  );
  const target = suggestionTarget(dictionary, row.polished);

  return (
    <div className="flex flex-col gap-2" data-testid="suggestion-details">
      <div id={label} className="eyebrow">
        {t("dictionary.suggestions.examples")}
      </div>
      <ul aria-labelledby={label} className="flex flex-col">
        {row.examples.map((e) => (
          <li
            key={e.history_id}
            className="border-t border-border py-1.5 text-fg first:border-t-0 first:pt-0"
            data-user-text>
            <Example snippet={e.snippet} heard={row.heard} />
          </li>
        ))}
      </ul>
      {backtestActive && (
        <>
          <Line
            tone="info"
            text={
              target === undefined
                ? t("dictionary.suggestions.willCreate", { term: row.polished, heard: row.heard })
                : t("dictionary.suggestions.willAdd", {
                    heard: row.heard,
                    term: target.term,
                    n: target.heard_as.length,
                  })
            }
          />
          {backtest.kind === "computing" && (
            <Line tone="busy" text={t("dictionary.suggestions.computing")} />
          )}
          {backtest.kind === "error" && (
            <Line
              tone="danger"
              text={t("dictionary.suggestions.impactFailed", { message: backtest.message })}
            />
          )}
          {backtest.kind === "ok" && (
            <Line
              tone="info"
              text={
                backtest.backtest.matched === 0
                  ? t("dictionary.suggestions.impactNone", { scanned: backtest.backtest.scanned })
                  : t("dictionary.suggestions.impact", {
                      scanned: backtest.backtest.scanned,
                      n: backtest.backtest.matched,
                    })
              }
            />
          )}
          {backtest.kind === "ok" && backtest.backtest.kept > 0 && (
            <Line
              tone="warn"
              text={t("dictionary.suggestions.kept", {
                n: backtest.backtest.kept,
                heard: row.heard,
              })}
            />
          )}
        </>
      )}
    </div>
  );
}

export function SuggestionSources({
  row,
  inTable = false,
}: {
  row: Suggestion;
  inTable?: boolean;
}) {
  const { t } = useI18n();
  return (
    <span className="learn-sources" data-testid={inTable ? "suggestion-sources" : undefined}>
      {row.count > row.from_edits + row.from_follow && (
        <span>
          <Icon name="wand" size={13} />
          {t("dictionary.suggestions.source.polish")}
        </span>
      )}
      {row.from_edits > 0 && (
        <span>
          <Icon name="edit" size={13} />
          {t("dictionary.suggestions.source.edit")}
        </span>
      )}
      {row.from_follow > 0 && (
        <span>
          <Icon name="history" size={13} />
          {t("dictionary.suggestions.source.follow")}
        </span>
      )}
    </span>
  );
}

type PlanItem = { row: Suggestion; result: BatchAcceptOutcome["items"][number] };

/** Plan in the list's order, even though the review displays blocked items first. For example,
 * two forms for the same newly created term make one entry, and an earlier choice may take a form.
 * The core repeats its checks at the revision of the selected dictionary when saving. */
export function useSuggestionPreview(view: SuggestionsView) {
  const { rules, dictionary_profiles } = useUiState();
  const { visible, checked, actions, focused, destination } = view;
  const book = useBookEntries(destination);
  const rows = useMemo(() => {
    if (checked.size > 0) return visible.filter((row) => checked.has(suggestionKey(row)));
    const current = visible.find((row) => suggestionKey(row) === focused) ?? visible[0];
    return current ? [current] : [];
  }, [visible, checked, focused]);
  const current = rows[0];
  const action = current ? actions.get(suggestionKey(current)) : undefined;
  const pending = undecided(action);
  const entries = view.missing ? undefined : book.entries;
  const preview = useMemo(() => {
    if (!entries || !pending || rows.length === 0) return undefined;
    const pairs = rows.map(({ heard, polished, examples }) => ({
      heard,
      polished,
      history_id: examples[0]?.history_id ?? "",
    }));
    let serial = 0;
    const draft = acceptSuggestions(entries, rules, pairs, 0, () => "draft-" + String(++serial));
    const items = rows.flatMap((row, i): PlanItem[] => {
      const result = draft.items[i];
      return result ? [{ row, result }] : [];
    });
    const conflicts = new Set(
      items.filter((p) => p.result.kind === "refused").map((p) => suggestionKey(p.row)),
    );
    const create = items.filter((p) => p.result.kind === "accepted" && p.result.created).length;
    return {
      items,
      create,
      conflicts,
      merge: items.length - create - conflicts.size,
      dictionary: draft.dictionary,
    };
  }, [entries, rules, rows, pending]);
  const active = dictionary_profiles?.target.id ?? PERSONAL_DICTIONARY;
  return {
    book,
    entries,
    current,
    action,
    pending,
    preview,
    active,
    other: active !== destination,
  };
}

type Review = ReturnType<typeof useSuggestionPreview>;
type Inspect = (id: string, target?: DictionaryTarget) => void;

function Originals({
  row,
  preview,
  details,
  expanded,
  onToggle,
}: {
  row: Suggestion;
  preview: Review["preview"];
  details: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t, locale } = useI18n();
  const now = useNow();
  const [index, choose] = useState(0),
    [peek, setPeek] = useState(true);
  const example = row.examples[index] ?? row.examples[0];
  const first = preview?.items[0]?.result;
  const refused = first?.kind === "refused";
  const corrected = useMemo(
    () =>
      preview && example
        ? Vocabulary.compile(preview.dictionary, []).correct(example.snippet).text
        : "",
    [example, preview],
  );
  const short = preview && shortForm([row.heard]);
  return (
    <div className="learn-originals">
      <div className="learn-pair-card">
        <div>
          <span>{t("dictionary.learn.heard")}</span>
          <b data-user-text>{row.heard}</b>
        </div>
        <Icon name="arrowRight" size={18} />
        <div>
          <span>{t("dictionary.learn.written")}</span>
          <b data-user-text>{row.polished}</b>
        </div>
      </div>
      <div className="learn-metadata">
        <SuggestionSources row={row} />
        <span>
          {t("dictionary.suggestions.column.count")} {row.count}
        </span>
        <span>{relativeTime(Math.floor(row.last_at_ms / 1000), now, locale)}</span>
      </div>
      {example && (
        <>
          <div className="learn-quote-bar">
            <b>{t("dictionary.learn.example")}</b>
            {row.examples.length > 1 && (
              <div>
                <IconButton
                  icon="chevronLeft"
                  label={t("dictionary.learn.previous")}
                  onClick={() => choose((index + row.examples.length - 1) % row.examples.length)}
                />
                <span>
                  {index + 1} / {row.examples.length}
                </span>
                <IconButton
                  icon="chevronRight"
                  label={t("dictionary.learn.next")}
                  onClick={() => choose((index + 1) % row.examples.length)}
                />
              </div>
            )}
          </div>
          <p className="learn-quote" data-user-text>
            <Example snippet={example.snippet} heard={row.heard} />
          </p>
          {preview && (
            <>
              <button
                type="button"
                className="learn-preview-toggle"
                aria-expanded={peek}
                onClick={() => setPeek(!peek)}>
                <Icon name="wave" size={15} />
                {t(refused ? "dictionary.learn.current" : "dictionary.learn.preview")}
                <Icon name="chevronDown" size={14} />
              </button>
              {peek && (
                <p className="learn-quote learn-preview" data-user-text>
                  <Example
                    snippet={corrected}
                    heard={
                      refused
                        ? first.refusal.kind === "entry"
                          ? first.refusal.term
                          : ""
                        : row.polished
                    }
                    corrected
                  />
                </p>
              )}
            </>
          )}
          {short && (
            <Line
              tone="warn"
              text={
                short.latin
                  ? t("dictionary.suggestions.shortLatin", { heard: row.heard, n: short.chars })
                  : t("dictionary.suggestions.short", { heard: row.heard })
              }
            />
          )}
          <button type="button" className="learn-more" aria-expanded={expanded} onClick={onToggle}>
            {t(details ? "dictionary.learn.history" : "dictionary.learn.openExamples")}
            <Icon name="chevronDown" size={14} />
          </button>
          {expanded && <Details row={row} backtestActive={details} />}
        </>
      )}
    </div>
  );
}

function BatchChecks({ items, remove }: { items: PlanItem[]; remove: (row: Suggestion) => void }) {
  const { t } = useI18n();
  // A stable partition keeps the original order within the blocked and ready groups.
  const ordered = [
    ...items.filter(({ result }) => result.kind === "refused"),
    ...items.filter(({ result }) => result.kind === "accepted"),
  ];
  return (
    <ul className="learn-group">
      {ordered.map(({ row, result }) => (
        <li key={suggestionKey(row)} data-testid="suggestion-batch-item">
          <div>
            <Pair heard={row.heard} polished={row.polished} testId="review-pair" />
            <IconButton
              label={t("dictionary.learn.remove", { heard: row.heard, polished: row.polished })}
              icon="x"
              onClick={() => remove(row)}
            />
          </div>
          {result.kind === "refused" ? (
            <p data-user-text className="learn-blocked">
              {refusalText(result.refusal, row, t)}
            </p>
          ) : (
            <p>{t(result.created ? "dictionary.learn.create" : "dictionary.learn.merge")}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Display a target entry without changing the listening profile. Re-read it when the catalog
 * changes, including while the dialog is open. Switching and locating is an explicit action. */
function EntryPreview({
  entry,
  onClose,
  show,
}: {
  entry: SavedPair;
  onClose: () => void;
  show: Inspect;
}) {
  const { t } = useI18n();
  const state = useUiState();
  const scope = state.dictionary_profiles?.target;
  const { entries, error, loading, retry } = useBookEntries(entry.profile);
  const book = profileChoices(state).find((p) => p.id === entry.profile);
  const word = entries?.find((w) => w.id === entry.entry);
  return (
    <Dialog
      open
      width={400}
      title={t("dictionary.learn.view")}
      scrollBody
      hint=""
      onClose={onClose}
      actions={
        <>
          <Button data-autofocus onClick={onClose}>
            {t("dictionary.learn.return")}
          </Button>
          {word && scope && book && (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                show(word.id, { id: book.id, revision: scope.revision });
              }}>
              {t("dictionary.learn.switchView")}
            </Button>
          )}
        </>
      }>
      {loading ? (
        t("dictionary.learn.loading")
      ) : error ? (
        <div>
          {error}
          <Button onClick={retry}>{t("dictionary.learn.retry")}</Button>
        </div>
      ) : word && book ? (
        <div className="learn-entry">
          <div>
            <BookIcon id={book.id} size={24} />
            <b data-user-text>{profileTitle(book, t)}</b>
            <span>
              {t(word.enabled ? "dictionary.filter.enabled" : "dictionary.filter.disabled")}
            </span>
          </div>
          <dl>
            <dt>{t("dictionary.column.term")}</dt>
            <dd data-user-text>{word.term}</dd>
            {word.heard_as.length > 0 && (
              <>
                <dt>{t("dictionary.column.heard")}</dt>
                <dd>
                  {word.heard_as.map((h) => (
                    <span key={h} data-user-text>
                      {h}
                    </span>
                  ))}
                </dd>
              </>
            )}
          </dl>
          <p data-user-text>
            {t("dictionary.learn.stillUsing", { name: activeDictionary(state, t) })}
          </p>
        </div>
      ) : (
        t("dictionary.profiles.stale")
      )}
    </Dialog>
  );
}

function Receipt({
  row,
  action,
  view,
  show,
}: {
  row: Suggestion;
  action: Exclude<RowAction, { kind: "refused" | "failed" }>;
  view: SuggestionsView;
  show: (entry: SavedPair) => void;
}) {
  const { t } = useI18n();
  const state = useUiState();
  if (action.kind === "busy")
    return (
      <div role="status" className="learn-receipt">
        <Line
          tone="busy"
          text={t(
            action.what === "accept"
              ? "dictionary.suggestions.accept"
              : "dictionary.suggestions.ignore",
          )}
        />
      </div>
    );
  const saved = "saved" in action ? action.saved : undefined;
  const book = saved && profileChoices(state).find((p) => p.id === saved.profile);
  const batch = action.kind === "batched" ? action.batch : undefined;
  const undo =
    action.kind === "accepted" ||
    action.kind === "ignored" ||
    (batch &&
      view.batches.some(
        (item) => item.id === batch && item.kind !== "failed" && item.undo && !item.failure,
      ));
  return (
    <div role="status" className="learn-receipt">
      <Icon name="check" size={20} />
      <b data-user-text>
        {book
          ? t("dictionary.learn.saved", { name: profileTitle(book, t) })
          : t("dictionary.learn.ignored")}
      </b>
      {action.kind === "kept" && <Line tone="danger" text={undoFailureText(action.failure, t)} />}
      <div>
        {undo && (
          <Button
            size="sm"
            disabled={view.busy}
            onClick={() => (batch ? view.undoBatch(batch) : view.undo(row))}>
            {t(
              batch
                ? "dictionary.learn.undoBatch"
                : action.kind === "ignored"
                  ? "dictionary.suggestions.ignoredList.unignore"
                  : "dictionary.suggestions.undo",
            )}
          </Button>
        )}
        {saved && (
          <Button size="sm" variant="primary" onClick={() => show(saved)}>
            {t("dictionary.suggestions.showEntry")}
          </Button>
        )}
      </div>
    </div>
  );
}

function DecisionHint({
  view,
  review,
  show,
}: {
  view: SuggestionsView;
  review: Review;
  show: (entry: SavedPair) => void;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { current: row, entries, preview, action, book } = review;
  if (view.missing) return <Line tone="danger" text={t("dictionary.learn.missing")} />;
  if (book.error)
    return (
      <Line
        tone="danger"
        text={book.error}
        link={{ label: t("dictionary.learn.retry"), onClick: book.retry }}
      />
    );
  const first = preview?.items[0]?.result;
  if (!row || !preview || !first) return <Line tone="busy" text={t("dictionary.learn.loading")} />;
  const { create, merge, conflicts } = preview;
  if (preview.items.length > 1)
    return (
      <span className={cx(conflicts.size > 0 && "learn-blocked")}>
        <Icon name={conflicts.size ? "alert" : "check"} size={14} />
        {conflicts.size
          ? t("dictionary.learn.withConflict", { create, merge, conflicts: conflicts.size })
          : t("dictionary.learn.summary", { create, merge })}
      </span>
    );
  const refused =
    action?.kind === "refused"
      ? action.refusal
      : first.kind === "refused"
        ? first.refusal
        : undefined;
  if (refused) {
    const link =
      refused.kind === "entry" && entries?.some((e) => e.id === refused.entry_id)
        ? {
            label: t("dictionary.suggestions.showEntry"),
            onClick: () => show({ profile: view.destination, entry: refused.entry_id }),
          }
        : refused.kind === "rule"
          ? {
              label: t("dictionary.suggestions.openRules"),
              onClick: () => navigate({ name: "rules" }),
            }
          : undefined;
    return <Line tone="warn" text={refusalText(refused, row, t)} link={link} />;
  }
  return (
    <span data-user-text>
      <Icon name={create ? "plus" : "link"} size={14} />
      {t(create ? "dictionary.learn.shortAdd" : "dictionary.learn.shortMerge", {
        term: row.polished,
      })}
    </span>
  );
}

export function SuggestionReview({
  view,
  review,
  onShowEntry,
  back,
}: {
  view: SuggestionsView;
  review: Review;
  onShowEntry: Inspect;
  back: () => void;
}) {
  const { t } = useI18n();
  const state = useUiState();
  const [peek, setPeek] = useState<SavedPair>();
  const opener = useRef<HTMLElement | null>(null);
  const { action, current, other, preview, active } = review;
  if (!current) return null;
  const show = (saved: SavedPair) => {
    if (saved.profile === active) {
      onShowEntry(saved.entry);
      return;
    }
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPeek(saved);
  };
  const n = view.checked.size;
  const multi = n > 1;
  const book = profileChoices(state).find((p) => p.id === view.destination);
  const ready = preview ? preview.create + preview.merge : 0;
  const blocked = !ready || action?.kind === "refused" || view.missing || !book;
  const choose = () => (n ? view.acceptChecked() : view.accept(current));
  return (
    <aside
      className="learn-review"
      aria-label={t("dictionary.learn.details")}
      data-selection={n || undefined}
      data-testid={n ? "suggestions-selection" : undefined}>
      <div className="learn-review-top">
        <h3>
          {n ? t("dictionary.suggestions.selection.count", { n }) : t("dictionary.learn.details")}
        </h3>
        {review.pending && (
          <Button
            variant="text-muted"
            size="sm"
            icon="minus"
            disabled={view.busy}
            aria-label={n ? t("dictionary.suggestions.selection.ignoreLabel", { n }) : undefined}
            onClick={() => (n ? view.ignoreChecked() : view.ignore(current))}>
            {t("dictionary.suggestions.ignore")}
          </Button>
        )}
        <IconButton
          label={t("dictionary.learn.back")}
          className="learn-back"
          icon="x"
          onClick={back}
        />
      </div>
      <div className="learn-review-body" key={multi ? "multiple" : suggestionKey(current)}>
        {multi ? (
          preview && (
            <BatchChecks items={preview.items} remove={(row) => view.select([row], false)} />
          )
        ) : (
          <Originals
            row={current}
            preview={preview}
            details={!other && review.pending}
            expanded={view.expanded === suggestionKey(current)}
            onToggle={() => view.inspect(current, true)}
          />
        )}
      </div>
      <div className="learn-review-bottom">
        {action && action.kind !== "failed" && action.kind !== "refused" ? (
          <Receipt action={action} row={current} view={view} show={show} />
        ) : (
          <>
            <div className="learn-dest-label">
              <b>{t("dictionary.learn.destination")}</b>
              <span data-user-text>
                {other
                  ? t("dictionary.learn.stillUsing", { name: activeDictionary(state, t) })
                  : t("dictionary.learn.default")}
              </span>
            </div>
            <BookChoice
              value={view.destination}
              onChange={view.setDestination}
              disabled={view.busy}
              allowCreate
            />
            <div className="learn-hint" role="status" data-testid="suggestions-preflight">
              {action?.kind === "failed" && (
                <Line
                  tone="danger"
                  text={t("dictionary.suggestions.actionFailed", {
                    message: actionProblem(action.message, t),
                  })}
                />
              )}
              <DecisionHint view={view} review={review} show={show} />
            </div>
            <Button
              icon="plus"
              className="learn-accept"
              variant="primary"
              aria-label={
                n && n === ready && !blocked
                  ? t("dictionary.suggestions.selection.acceptLabel", { n })
                  : undefined
              }
              onClick={choose}
              disabled={view.busy || blocked}>
              <span data-user-text>
                {blocked
                  ? t("dictionary.learn.blocked")
                  : n
                    ? t("dictionary.learn.selection", { n: ready })
                    : other
                      ? t("dictionary.learn.chosen", { name: profileTitle(book, t) })
                      : t("dictionary.suggestions.accept")}
              </span>
            </Button>
          </>
        )}
      </div>
      {peek && (
        <EntryPreview
          entry={peek}
          show={onShowEntry}
          onClose={() => {
            setPeek(undefined);
            opener.current?.focus();
          }}
        />
      )}
    </aside>
  );
}
