import {
  activeDictionary,
  type DictionaryEntry,
  type DictionaryTarget,
  PERSONAL_DICTIONARY,
  profileProblem,
  writeDictionary,
  MAX_DICTIONARY_ENTRIES,
  MAX_HEARD_AS,
  type VocabularyHit,
} from "@voltip/shared";
import {
  Button,
  Chip,
  EmptyState,
  IconButton,
  Input,
  Icon,
  Keycaps,
  LampText,
  Select,
  Table,
  type TableColumn,
  Tabs,
  Textarea,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import {
  Corrections,
  ClearFilters,
  Moves,
  Search,
  Trial,
  useRowMotion,
} from "../features/vocabulary/Workspace";
import { Advanced } from "../features/vocabulary/Advanced";
import { GlossaryNote } from "../features/vocabulary/GlossaryNote";
import { useHitTotals } from "../features/vocabulary/useHitTotals";
import { useVocabularyPreview } from "../features/vocabulary/usePreview";
import {
  HEARD_AS_JOINER,
  dictionaryDraftProblem,
  errorText,
  movedBy,
  splitHeardAs,
} from "../features/vocabulary/vocabulary";
import { ProfilePicker } from "./dictionary/ProfilePicker";
import { SuggestionsPanel, SuggestionTools } from "./dictionary/Suggestions";
import { useSuggestions } from "./dictionary/useSuggestions";
import { DESKTOP_PAGE } from "../shell/page-margins";

/** `mcp`: the entries an AI tool wrote (docs/dictation.md §25), offered while there are any. */
type Filter = "all" | "enabled" | "disabled" | "mcp";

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

/** The row being edited; `id` is absent for a new entry (shown above the table). */
interface Editing {
  target: DictionaryTarget | undefined;
  id: string | undefined;
  term: string;
  heard: string;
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
  // Clear stale editor and learning UI when changing books, but keep the test sentence
  // so switching between two profiles immediately compares their actual corrections.
  return (
    <ActiveDictionary
      {...props}
      sample={sample}
      setSample={setSample}
      key={catalog?.target.id ?? PERSONAL_DICTIONARY}
    />
  );
}

function ActiveDictionary({
  openSuggestions = false,
  sample,
  setSample,
}: DictionaryProps & { sample: string; setSample: (text: string) => void }) {
  const shell = useShell();
  const { navigate } = useRouter();
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const entries = state.dictionary;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<Editing | undefined>(undefined);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState<string | undefined>(undefined);
  const scope = state.dictionary_profiles?.target;
  const trial = useRef<HTMLDivElement>(null);
  const rememberMove = useRowMotion(entries);
  const filtered = filter !== "all" || query.trim() !== "";
  const locked = editing !== undefined || deleting !== undefined;
  const clear = () => {
    setQuery("");
    setFilter("all");
  };
  const populate = (text: string) => {
    setSample(text);
    trial.current?.querySelector("textarea")?.focus({ preventScroll: true });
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
      if (shownFilter === "mcp" && e.source.kind !== "mcp") return false;
      return (
        q.length === 0 ||
        e.term.toLowerCase().includes(q) ||
        e.heard_as.some((h) => h.toLowerCase().includes(q))
      );
    });
  }, [entries, shownFilter, query]);
  if (deleting && (view !== "entries" || !visible.some((e) => e.id === deleting))) {
    setDeleting(undefined);
  }

  const startNew = useCallback(() => {
    if (editing || entries.length >= MAX_DICTIONARY_ENTRIES) return;
    setView("entries");
    setEditing({ target: scope, id: undefined, term: "", heard: "" });
    setSaveError(undefined);
    setDeleting(undefined);
  }, [scope, editing, entries.length]);
  /** 查看词条 on a suggestion's refusal: the entry, picked out in the whole list. */
  const showEntry = (id: string) => {
    setView("entries");
    setHighlight(id);
    setQuery("");
    setFilter("all");
  };
  // Ctrl N: a new entry (not while a modal is over the page).
  usePageShortcuts((e) => {
    if (e.isComposing) return false;
    if (e.key === "Escape" && deleting) {
      setDeleting(undefined);
      return true;
    }
    if (!withCommand(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "n") return false;
    startNew();
    return true;
  });

  const heardAs = editing ? splitHeardAs(editing.heard) : [];
  const problem = editing
    ? dictionaryDraftProblem(
        editing.term,
        heardAs,
        entries.filter((e) => e.id !== editing.id),
        t,
      )
    : undefined;

  const save = async () => {
    if (!editing || problem) return;
    const current = entries.find((e) => e.id === editing.id);
    const entry = {
      term: editing.term.trim(),
      heard_as: heardAs,
      enabled: current?.enabled ?? true,
    };
    try {
      await writeDictionary(
        backend,
        editing.target,
        editing.id === undefined
          ? { kind: "add", entry }
          : { kind: "update", id: editing.id, entry },
      );
      setEditing(undefined);
      clear();
      setSaveError(undefined);
    } catch (e) {
      setSaveError(String(e).includes("profile_") ? profileProblem(e, t) : errorText(e));
    }
  };
  const editorKeys = (e: KeyboardEvent) => {
    // The row's own Enter / Space selection must not see the keys typed into its editor.
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setEditing(undefined);
    }
  };
  /** Escape anywhere in the editor (its buttons included) cancels it. */
  const cancelOnEscape = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.key !== "Escape") return;
    e.stopPropagation();
    setEditing(undefined);
  };
  const run = (action: Promise<void>) => {
    action.catch((e: unknown) => {
      shell.toast({
        message: t("app.error", { message: errorText(e, t) }),
        duration: 5000,
        tone: "danger",
      });
    });
  };
  const toggle = (entry: DictionaryEntry, next: boolean) => {
    run(
      writeDictionary(backend, scope, {
        kind: "update",
        id: entry.id,
        entry: { term: entry.term, heard_as: entry.heard_as, enabled: next },
      }),
    );
  };
  const move = (entry: DictionaryEntry, delta: -1 | 1) => {
    const ids = entries.map((e) => e.id);
    run(
      writeDictionary(backend, scope, {
        kind: "reorder",
        ids: movedBy(ids, ids.indexOf(entry.id), delta),
      }),
    );
  };

  const termInput = (value: Editing) => (
    <Input
      label={t("dictionary.column.term")}
      mono
      size="sm"
      value={value.term}
      error={problem?.term ?? saveError}
      autoFocus
      onKeyDown={editorKeys}
      onChange={(e) => {
        setEditing({ ...value, term: e.target.value });
        setSaveError(undefined);
      }}
    />
  );
  const heardInput = (value: Editing) => (
    <Input
      label={t("dictionary.column.heard")}
      mono
      size="sm"
      value={value.heard}
      error={problem?.heard}
      onKeyDown={editorKeys}
      onChange={(e) => {
        setEditing({ ...value, heard: e.target.value });
        setSaveError(undefined);
      }}
    />
  );
  const editorButtons = (
    <span className="inline-flex gap-1" onKeyDown={cancelOnEscape}>
      <Button
        size="sm"
        variant="primary"
        onClick={() => {
          void save();
        }}
        disabled={problem !== undefined}>
        {t("common.save")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setEditing(undefined);
        }}>
        {t("common.cancel")}
      </Button>
    </span>
  );

  const columns: TableColumn<DictionaryEntry>[] = [
    {
      id: "move",
      header: "",
      width: "var(--vocab-move)",
      align: "center",
      cell: (e) => (
        <Moves
          up={t("dictionary.row.up", { term: e.term })}
          down={t("dictionary.row.down", { term: e.term })}
          first={entries[0]?.id === e.id}
          last={entries.at(-1)?.id === e.id}
          disabled={locked || filtered}
          onMove={(delta, button) => {
            rememberMove(button);
            move(e, delta);
          }}
        />
      ),
    },
    {
      id: "term",
      header: t("dictionary.column.term"),
      cell: (e) => (
        <span data-user-text title={e.term} className="vocab-name">
          {e.term}
        </span>
      ),
    },
    {
      id: "heard",
      header: t("dictionary.column.heard"),
      cell: (e) => (
        <span className="vocab-forms" title={e.heard_as.join(HEARD_AS_JOINER)}>
          {e.heard_as.length === 0
            ? "—"
            : e.heard_as.map((form) => (
                <span key={form} data-user-text>
                  {form}
                </span>
              ))}
        </span>
      ),
    },
    {
      id: "source",
      header: t("dictionary.column.source"),
      cell: (e) => {
        if (e.source.kind !== "mcp") return t(`dictionary.source.${e.source.kind}`);
        const text = t("dictionary.source.mcp", { client: e.source.client });
        return (
          <span data-user-text title={text}>
            {text}
          </span>
        );
      },
    },
    {
      id: "hits",
      header: t("dictionary.column.hits"),
      align: "center",
      width: "var(--vocab-hits)",
      cell: (e) => hits.get(e.id) || "—",
    },
    {
      id: "enabled",
      header: t("dictionary.column.enabled"),
      align: "center",
      width: "var(--vocab-toggle)",
      cell: (e) => ({
        type: "toggle",
        checked: e.enabled,
        label: t("dictionary.row.enable", { term: e.term }),
        onChange: (next) => toggle(e, next),
      }),
    },
    {
      id: "actions",
      header: "",
      width: "var(--vocab-actions)",
      align: "right",
      cell: (e) => (
        <span className="vocab-actions">
          <IconButton
            icon="edit"
            size={28}
            label={t("dictionary.row.edit", { term: e.term })}
            disabled={!!editing && !!(editing.id || editing.term || editing.heard)}
            onClick={() => {
              setEditing({
                target: scope,
                id: e.id,
                term: e.term,
                heard: e.heard_as.join(HEARD_AS_JOINER),
              });
              setDeleting(undefined);
              setSaveError(undefined);
            }}
          />
          <IconButton
            icon="trash"
            size={28}
            label={t("dictionary.row.delete", { term: e.term })}
            tone="danger"
            disabled={editing !== undefined}
            onClick={() => setDeleting(e.id)}
          />
        </span>
      ),
    },
  ];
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
          <Advanced
            data-testid="dictionary-advanced"
            lines={[
              <span key="explain" data-testid="dictionary-explain">
                {t("dictionary.explain")}
              </span>,
              t("dictionary.legend"),
              t("dictionary.facts", { limit: MAX_DICTIONARY_ENTRIES, heard: MAX_HEARD_AS }),
            ]}
          />
        }
      />
      <div className="desktop-card vocab-list">
        <div className="vocab-tools">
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
            variant={showTerms && !editing ? "primary" : "outline"}
            icon="plus"
            disabled={entries.length >= MAX_DICTIONARY_ENTRIES || editing !== undefined}
            onClick={startNew}>
            {t("dictionary.newEntry")}
          </Button>
        </div>
        <div
          key={bodyId}
          id={bodyId}
          role="tabpanel"
          aria-labelledby={TAB_ID[view]}
          className="vocab-scroll"
          data-filled={showTerms && visible.length >= 7}>
          {!showTerms ? (
            <SuggestionsPanel view={suggestions} onShowEntry={showEntry} />
          ) : (
            <>
              {editing && (
                <div
                  className="vocab-editor"
                  data-testid={editing.id ? "edit-row" : "add-row"}
                  onKeyDown={cancelOnEscape}>
                  <div className="vocab-editor-title">
                    <strong data-user-text={editing.id ? "" : undefined}>
                      {editing.id
                        ? t("dictionary.row.edit", {
                            term: entries.find((e) => e.id === editing.id)?.term ?? editing.term,
                          })
                        : t("dictionary.newEntry")}
                    </strong>
                    <span>{t("dictionary.column.heardHelp")}</span>
                    {editorButtons}
                  </div>
                  <div className="vocab-fields">
                    {termInput(editing)}
                    {heardInput(editing)}
                  </div>
                </div>
              )}
              {entries.length > 0 ? (
                <Table
                  label={t("dictionary.table")}
                  columns={columns}
                  className="vocab-table"
                  rows={visible}
                  rowKey={(e) => e.id}
                  selectedKey={highlight}
                  onSelect={(e) => setHighlight(e.id)}
                  rowClassName={(e) => (e.enabled ? "vocab-row" : "vocab-row vocab-off")}
                  expandRow={(e) =>
                    deleting === e.id ? (
                      <div className="vocab-confirm">
                        <strong data-user-text>
                          {t("dictionary.row.deleteAsk", { term: e.term })}
                        </strong>
                        <Button size="sm" onClick={() => setDeleting(undefined)}>
                          {t("common.cancel")}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setDeleting(undefined);
                            run(writeDictionary(backend, scope, { kind: "remove", id: e.id }));
                          }}>
                          {t("common.delete")}
                        </Button>
                      </div>
                    ) : null
                  }
                  empty={
                    <EmptyState
                      compact
                      icon="search"
                      title={t("dictionary.noMatch")}
                      actions={<ClearFilters clear={clear} />}
                    />
                  }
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
      <div ref={trial} className="vocab-trial-wrap">
        <Trial
          tools={
            <>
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
            key={sample}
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

function TestResult({ sample, onCopy }: { sample: string; onCopy: (text: string) => void }) {
  const { t } = useI18n();
  const state = useUiState();
  const preview = useVocabularyPreview(sample.trim() ? sample : "");
  const ready = preview.kind === "ok" ? preview.preview : undefined;
  const total = ready?.corrections.reduce((sum, hit) => sum + hit.count, 0) ?? 0;
  const termOf = (hit: VocabularyHit) =>
    state.dictionary.find((e) => e.id === hit.id)?.term ?? hit.id;
  return (
    <div className="vocab-stage">
      <div className="vocab-stage-title">
        {t("dictionary.test.after")}
        {ready && (
          <span data-user-text title={activeDictionary(state, t)}>
            {activeDictionary(state, t)}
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
              <Corrections before={sample} after={ready.corrected} />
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
                {ready.corrections.map((hit) => (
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
