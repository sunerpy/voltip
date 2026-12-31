import {
  enabledDictionaryIds,
  profileChoices,
  dictionaryNames,
  sceneLabel,
  type DictionaryEntry,
  type DictionaryTarget,
  PERSONAL_DICTIONARY,
  profileProblem,
  MAX_DICTIONARY_ENTRIES,
  type VocabularyHit,
} from "@voltip/shared";
import {
  Button,
  Chip,
  EmptyState,
  IconButton,
  Icon,
  Keycaps,
  LampText,
  Select,
  Tabs,
  Textarea,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import { Changes, Corrections, Search, Trial } from "../features/vocabulary/Workspace";
import { GlossaryNote } from "../features/vocabulary/GlossaryNote";
import { useHitTotals } from "../features/vocabulary/useHitTotals";
import { useVocabularyPreview } from "../features/vocabulary/usePreview";
import { EntryTable, useEntryUndo } from "./dictionary/EntryTable";
import { EntryEditor } from "./dictionary/EntryEditor";
import { MatchingHelp } from "./dictionary/MatchingHelp";
import "./dictionary/dictionary.css";
import { ProfilePicker } from "./dictionary/ProfilePicker";
import { SuggestionsPanel, SuggestionTools } from "./dictionary/Suggestions";
import { useSuggestions } from "./dictionary/useSuggestions";
import { DESKTOP_PAGE } from "../shell/page-margins";

/** `mcp`: the entries an AI tool wrote (docs/dictation.md §25), offered while there are any. */
type Filter = "all" | "enabled" | "disabled" | "mcp" | "history" | "manual";

/** The page's views: the entries, and the learning suggestions (docs/dictation.md §16.10). */
type View = "entries" | "suggestions";

const TAB_ID: Record<View, string> = {
  entries: "dictionary-tab-entries",
  suggestions: "dictionary-tab-suggestions",
};
const PANEL_ID: Record<View, string> = {
  entries: "dictionary-panel-entries",
  suggestions: "dictionary-panel-suggestions",
};

/** The right spelling of the empty list's example. */
const EXAMPLE_TERM = "Coze";

interface Editing {
  target: DictionaryTarget | undefined;
  entry?: DictionaryEntry;
}

/** The personal dictionary (docs/dictation.md §16): the core's `state.dictionary`, in matching
 *  order. Add / edit / enable / reorder / delete go through the `dictionary_*` commands; the hit
 *  counts come from the history rows (`HistoryEntry.vocabulary`); the test panel asks the core
 *  (`vocabulary_preview`), so it corrects exactly as a take would. 学习建议 (§16.10) is the second
 *  view: what AI polish changed in the history, for the dictionary. */
export interface DictionaryProps {
  /** Open on 学习建议 once (`/dictionary/suggestions`, the learn notice's 查看, §35). */
  openSuggestions?: boolean;
}

export function Dictionary(props: DictionaryProps) {
  const { dictionary_profiles: catalog } = useUiState();
  const [sample, setSample] = useState("");
  const [pending, jump] = useState<{ book: string; entry: string }>();
  const current = catalog?.target.id ?? PERSONAL_DICTIONARY;
  // Clear stale editor and learning UI when changing books, but keep the test sentence
  // so switching between two profiles immediately compares their actual corrections.
  return (
    <ActiveDictionary
      {...props}
      sample={sample}
      setSample={setSample}
      key={current}
      reveal={current === pending?.book ? pending.entry : undefined}
      jump={jump}
    />
  );
}

function ActiveDictionary({
  openSuggestions = false,
  sample,
  setSample,
  reveal,
  jump,
}: DictionaryProps & {
  sample: string;
  setSample: (text: string) => void;
  reveal?: string;
  jump: (next?: { book: string; entry: string }) => void;
}) {
  const shell = useShell();
  const { navigate } = useRouter();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const [testScene, setTestScene] = useState("");
  const scopedScenes = state.scenes.filter((s) => s.enabled && s.overrides.dictionary_ids?.length);
  const selectedScene = scopedScenes.find((s) => s.id === testScene);
  const dictionaryIds = selectedScene?.overrides.dictionary_ids;
  const entries = state.dictionary;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | undefined>(reveal);
  const [editing, setEditing] = useState<Editing | undefined>(undefined);
  const onRemove = useEntryUndo(setHighlight);
  const [expanded, expand] = useState<boolean>();
  useEffect(() => {
    if (reveal) jump();
  }, [jump, reveal]);
  const scope = state.dictionary_profiles?.target;
  const trial = useRef<HTMLDivElement>(null);
  const filtered = filter !== "all" || query.trim() !== "";
  const locked = editing !== undefined;
  const clear = () => {
    setQuery("");
    setFilter("all");
  };
  const populate = (text: string) => {
    setSample(text);
    expand(true);
    const input = trial.current?.querySelector("textarea");
    if (input && !input.closest("[hidden]")) input.focus({ preventScroll: true });
    else
      requestAnimationFrame(() =>
        trial.current?.querySelector("textarea")?.focus({ preventScroll: true }),
      );
  };
  const clipboardFailed = () => {
    shell.toast({ message: t("dictionary.test.clipboardFailed"), duration: 2000, tone: "danger" });
  };
  const [view, setView] = useState<View>(openSuggestions ? "suggestions" : "entries");
  // `/dictionary/suggestions` shows the suggestions: adjusted during render when the flag appears
  // (React's pattern for state that follows a prop), then the effect drops the flag from the URL so
  // the next 查看 can ask again.
  const [opening, setOpening] = useState(openSuggestions);
  if (opening !== openSuggestions) {
    setOpening(openSuggestions);
    if (openSuggestions) setView("suggestions");
  }
  useEffect(() => {
    if (openSuggestions) navigate({ name: "dictionary" }, { replace: true });
  }, [openSuggestions, navigate]);
  // Held by the page, so switching views keeps the rows acted on and their 撤销.
  const suggestions = useSuggestions();

  const hits = useHitTotals("corrections");
  const tools = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tabs = tools.current?.querySelector<HTMLElement>('[role="tablist"]');
    if (!tabs) return;
    const position = () => {
      const selected = tabs.querySelector<HTMLElement>("#" + TAB_ID[view]);
      if (!selected) return;
      tabs.style.setProperty("--dict-tab-left", String(selected.offsetLeft) + "px");
      tabs.style.setProperty("--dict-tab-width", String(selected.offsetWidth) + "px");
    };
    position();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(position);
    resize.observe(tabs);
    for (const item of tabs.children) resize.observe(item);
    return () => resize.disconnect();
  }, [view]);

  const enabled = entries.filter((e) => e.enabled).length;
  const fromTools = entries.some((e) => e.source.kind === "mcp");
  // 外部工具 goes with the last such entry (an undo); the whole list shows then, and stays.
  if (filter === "mcp" && !fromTools) setFilter("all");
  const shownFilter: Filter = filter === "mcp" && !fromTools ? "all" : filter;
  const top = useMemo(() => {
    const fired = entries.filter((e) => (hits.get(e.id) ?? 0) > 0);
    fired.sort((a, b) => (hits.get(b.id) ?? 0) - (hits.get(a.id) ?? 0));
    return fired.slice(0, 5);
  }, [entries, hits]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (shownFilter === "enabled" && !e.enabled) return false;
      if (shownFilter === "disabled" && e.enabled) return false;
      if (["mcp", "history", "manual"].includes(shownFilter) && e.source.kind !== shownFilter)
        return false;
      return (
        q.length === 0 ||
        e.term.toLowerCase().includes(q) ||
        e.heard_as.some((h) => h.toLowerCase().includes(q))
      );
    });
  }, [entries, shownFilter, query]);
  const startNew = useCallback(() => {
    if (editing || (entries.length >= MAX_DICTIONARY_ENTRIES && profileChoices(state).length === 1))
      return;
    setView("entries");
    setEditing({ target: scope });
  }, [scope, editing, entries.length, state]);
  /** Changing the primary dictionary is a separate, explicit action in the target viewer. */
  const showEntry = (id: string, destination?: DictionaryTarget) => {
    if (destination && destination.id !== (scope?.id ?? PERSONAL_DICTIONARY)) {
      if (!scope || scope.revision !== destination.revision) {
        shell.toast({ message: t("dictionary.profiles.stale"), tone: "danger" });
        return;
      }
      jump({ book: destination.id, entry: id });
      void backend
        .dictionaryManage(scope, { kind: "select", id: destination.id })
        .catch((error: unknown) => {
          jump();
          shell.toast({ message: profileProblem(error, t), tone: "danger" });
        });
      return;
    }
    setView("entries");
    setHighlight(id);
    clear();
  };
  usePageShortcuts((e) => {
    if (e.isComposing || !withCommand(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "n")
      return false;
    startNew();
    return true;
  });

  const lastRaw = state.history_recent[0]?.raw_text;
  const showTerms = view === "entries";
  const bodyId = PANEL_ID[view];
  return (
    <div
      className={["vocab-page vocab-dictionary", DESKTOP_PAGE].join(" ")}
      data-testid="page-dictionary">
      <ProfilePicker
        locked={locked}
        advanced={
          <MatchingHelp
            hits={hits}
            tryWord={(text) => {
              setTestScene("");
              populate(text);
            }}
          />
        }
      />
      <div className="desktop-card vocab-list">
        <div ref={tools} className="vocab-tools">
          <Tabs
            label={t("dictionary.tabs.label")}
            value={view}
            onChange={setView}
            className="vocab-tabs"
            items={[
              {
                value: "entries",
                label: (
                  <>
                    {t("dictionary.tabs.entries")}
                    <span className="vocab-count" aria-hidden>
                      {entries.length}
                    </span>
                  </>
                ),
                id: TAB_ID.entries,
                panelId: PANEL_ID.entries,
              },
              {
                value: "suggestions",
                label: (
                  <>
                    <span className="sr-only">
                      {suggestions.count
                        ? t("dictionary.tabs.suggestionsCount", { n: suggestions.count })
                        : t("dictionary.tabs.suggestions")}
                    </span>
                    <span aria-hidden>{t("dictionary.tabs.suggestions")}</span>
                    {suggestions.count !== undefined && (
                      <span className="vocab-count" aria-hidden>
                        {suggestions.count}
                      </span>
                    )}
                  </>
                ),
                id: TAB_ID.suggestions,
                panelId: PANEL_ID.suggestions,
              },
            ]}
          />
          {showTerms && entries.length > 0 && (
            <>
              <Search
                label={t("dictionary.searchLabel")}
                placeholder={t("dictionary.searchPlaceholder")}
                query={query}
                onChange={setQuery}
              />
              <Select<Filter>
                aria-label={t("dictionary.filterLabel")}
                className="vocab-filter"
                value={shownFilter}
                onChange={setFilter}
                options={[
                  { value: "all", label: t("dictionary.filter.all") },
                  { value: "enabled", label: t("dictionary.filter.enabled") },
                  { value: "disabled", label: t("dictionary.filter.disabled") },
                  { value: "manual", label: t("dictionary.books.manual") },
                  { value: "history", label: t("dictionary.books.fromHistory") },
                  ...(fromTools
                    ? [{ value: "mcp" as const, label: t("dictionary.filter.mcp") }]
                    : []),
                ]}
              />
            </>
          )}
          {!showTerms && <SuggestionTools view={suggestions} />}
          <Button
            className="vocab-new"
            variant={editing ? "outline" : "primary"}
            icon="plus"
            disabled={
              (entries.length >= MAX_DICTIONARY_ENTRIES && profileChoices(state).length === 1) ||
              locked
            }
            onClick={startNew}>
            {t("dictionary.newEntry")}
          </Button>
        </div>
        <div
          key={bodyId}
          id={bodyId}
          role="tabpanel"
          aria-labelledby={TAB_ID[view]}
          className={
            showTerms ? "vocab-scroll dict-entries-host" : "vocab-scroll dict-suggestions-host"
          }
          data-filled={showTerms && visible.length >= 7}>
          {!showTerms ? (
            <SuggestionsPanel view={suggestions} onShowEntry={showEntry} />
          ) : (
            <>
              {entries.length > 0 ? (
                <EntryTable
                  visible={visible}
                  filtered={filtered}
                  query={query}
                  locked={locked}
                  hits={hits}
                  highlight={highlight}
                  onHighlight={setHighlight}
                  onRemove={onRemove}
                  onEdit={(entry) => setEditing({ target: scope, entry })}
                  onTrial={populate}
                  onClear={clear}
                />
              ) : (
                !editing && (
                  <EmptyState
                    className="vocab-empty"
                    icon="book"
                    title={t("dictionary.empty.title")}>
                    <p>
                      {t("dictionary.empty.example", {
                        heard: t("dictionary.empty.exampleHeard"),
                        term: EXAMPLE_TERM,
                      })}
                    </p>
                    <p className="mt-1 text-aux">{t("dictionary.empty.body")}</p>
                  </EmptyState>
                )
              )}
            </>
          )}
        </div>
        {showTerms && (
          <div className="vocab-footer">
            {entries.length > 0 && (
              <span className="sr-only">{t("dictionary.countBadge", { n: entries.length })}</span>
            )}
            {enabled > 0 && <span>{t("dictionary.enabledBadge", { n: enabled })}</span>}
            {filtered ? (
              <span>{t("dictionary.reorderHint")}</span>
            ) : (
              <span className="vocab-glossary">
                <Icon name="cloud" size={16} />
                <GlossaryNote className="min-w-0" />
              </span>
            )}
            {top.length > 0 && (
              <details
                className="vocab-hits"
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector("summary")?.focus();
                  }
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget))
                    event.currentTarget.open = false;
                }}>
                <summary>
                  {t("dictionary.hitsTitle")} <Icon name="chevronDown" size={14} />
                </summary>
                <div data-testid="dictionary-hits">
                  <span className="sr-only">{t("dictionary.hitsTitle")}</span>
                  {top.map((e) => (
                    <Chip
                      key={e.id}
                      count={"×" + String(hits.get(e.id) ?? 0)}
                      active={highlight === e.id}
                      onClick={() => showEntry(e.id)}>
                      <span data-user-text>{e.term}</span>
                    </Chip>
                  ))}
                </div>
              </details>
            )}
            <span className="vocab-new-key">
              {t("dictionary.newEntry")} <Keycaps keys="Ctrl N" size="sm" />
            </span>
          </div>
        )}
      </div>
      {editing && (
        <EntryEditor
          entry={editing.entry}
          target={editing.target}
          close={() => setEditing(undefined)}
          onSaved={(id) => {
            setEditing(undefined);
            clear();
            setHighlight(id);
          }}
        />
      )}
      <div ref={trial} className="vocab-trial-wrap">
        <Trial
          expanded={expanded ?? showTerms}
          onExpand={expand}
          tools={
            <>
              {scopedScenes.length > 0 && (
                <Select
                  size="sm"
                  className="dict-test-scene"
                  data-user-text=""
                  aria-label={t("dictionary.books.trialScene")}
                  value={selectedScene?.id ?? ""}
                  onChange={(id) => {
                    setTestScene(id);
                    expand(true);
                  }}
                  options={[
                    { value: "", label: t("dictionary.books.trialDefault") },
                    ...scopedScenes.map((s) => ({ value: s.id, label: sceneLabel(s, locale) })),
                  ]}
                />
              )}
              <Button
                variant="text"
                size="sm"
                icon="history"
                disabled={lastRaw === undefined}
                onClick={() => populate(lastRaw ?? "")}>
                {t("dictionary.test.useLast")}
              </Button>
              <Button
                variant="text"
                size="sm"
                icon="paste"
                onClick={() => {
                  if (!navigator.clipboard?.readText) clipboardFailed();
                  else void navigator.clipboard.readText().then(populate, clipboardFailed);
                }}>
                {t("dictionary.test.useClipboard")}
              </Button>
              <Button variant="text" size="sm" disabled={!sample} onClick={() => populate("")}>
                {t("dictionary.test.clear")}
              </Button>
            </>
          }>
          <div className="vocab-stage">
            <div className="vocab-stage-title">
              {t("dictionary.heardLabel")}
              <span>{t("dictionary.automatic")}</span>
            </div>
            <Textarea
              aria-label={t("dictionary.test.inputLabel")}
              rows={2}
              value={sample}
              placeholder={t("dictionary.test.placeholder")}
              onChange={(e) => setSample(e.target.value)}
            />
          </div>
          <Icon name="arrowRight" size={18} />
          <TestResult
            key={JSON.stringify([sample, scope?.revision, dictionaryIds])}
            dictionaryIds={dictionaryIds}
            sample={sample}
            onCopy={(text) => {
              void copyWithToast(shell, text, t("dictionary.test.copiedCorrected"));
            }}
          />
        </Trial>
      </div>
    </div>
  );
}

function TestResult({
  sample,
  onCopy,
  dictionaryIds,
}: {
  sample: string;
  dictionaryIds?: string[];
  onCopy: (text: string) => void;
}) {
  const { t } = useI18n();
  const state = useUiState();
  const preview = useVocabularyPreview(
    sample.trim() ? sample : "",
    undefined,
    false,
    dictionaryIds,
  );
  const books = dictionaryNames(state, dictionaryIds ?? enabledDictionaryIds(state), t);
  const ready = preview.kind === "ok" ? preview.preview : undefined;
  const total = ready?.corrections.reduce((sum, hit) => sum + hit.count, 0) ?? 0;
  const termOf = (hit: VocabularyHit) =>
    ready?.correction_terms?.[hit.id] ?? state.dictionary.find((e) => e.id === hit.id)?.term;
  return (
    <div className="vocab-stage">
      <div className="vocab-stage-title">
        {t("dictionary.test.after")}
        {ready && (
          <span data-user-text className="dict-preview-books" title={books}>
            {books}
          </span>
        )}
        {ready && (
          <span data-testid="dictionary-test-summary">
            {total === 0 ? t("dictionary.test.noHit") : t("dictionary.test.hits", { n: total })}
          </span>
        )}
        {ready && (
          <IconButton
            icon="copy"
            label={t("dictionary.test.copyCorrected")}
            onClick={() => onCopy(ready.corrected)}
          />
        )}
      </div>
      <div className="vocab-output" role="status">
        {ready ? (
          <>
            <div data-testid="corrected" data-user-text>
              {ready.correction_terms ? (
                <Changes before={sample} after={ready.corrected} />
              ) : (
                <Corrections before={sample} after={ready.corrected} />
              )}
            </div>
            {ready.output !== ready.corrected && (
              <div className="vocab-follow" data-testid="corrected-rules">
                <span>{t("dictionary.test.afterRules")}</span>
                <span data-user-text>{ready.output}</span>
              </div>
            )}
            {ready.error !== undefined && (
              <p className="text-warning text-aux">
                {t("dictionary.test.fallback", { reason: ready.error })}
              </p>
            )}
            {total > 0 && (
              <ul className="vocab-hit-list" aria-label={t("dictionary.test.hitList")}>
                {ready.corrections.filter(termOf).map((hit) => (
                  <li key={hit.id}>
                    <span data-user-text>{termOf(hit)}</span>
                    <LampText tone="ok" size="sm">
                      ×{hit.count}
                    </LampText>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : preview.kind === "error" ? (
          <span className="text-aux text-danger" data-testid="dictionary-test-error">
            {t("dictionary.test.failed", { message: preview.message })}
          </span>
        ) : (
          <span className="text-aux text-fg-muted">{t("dictionary.test.prompt")}</span>
        )}
      </div>
    </div>
  );
}
