import {
  type DictionaryEntry,
  MAX_DICTIONARY_ENTRIES,
  MAX_HEARD_AS,
  type VocabularyHit,
} from "@voltip/shared";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  IconButton,
  Input,
  Lamp,
  LampText,
  Panel,
  Segmented,
  Table,
  type TableColumn,
  Tabs,
  Textarea,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useState } from "react";
import { usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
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
import { SuggestionsPanel } from "./dictionary/Suggestions";
import { useSuggestions } from "./dictionary/useSuggestions";
import { PAGE_MARGINS } from "../shell/page-margins";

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

export function Dictionary({ openSuggestions = false }: DictionaryProps) {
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
  const [sample, setSample] = useState("");
  const preview = useVocabularyPreview(sample);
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

  const startNew = useCallback(() => {
    setView("entries");
    setEditing({ id: undefined, term: "", heard: "" });
    setSaveError(undefined);
    setDeleting(undefined);
  }, []);
  /** 查看词条 on a suggestion's refusal: the entry, picked out in the whole list. */
  const showEntry = (id: string) => {
    setView("entries");
    setHighlight(id);
    setQuery("");
    setFilter("all");
  };
  // Ctrl N: a new entry (not while a modal is over the page).
  usePageShortcuts((e) => {
    if (!withCommand(e) || e.key.toLowerCase() !== "n") return false;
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
      if (editing.id === undefined) await backend.invoke("dictionary_add", { entry });
      else await backend.invoke("dictionary_update", { id: editing.id, entry });
      setEditing(undefined);
      setSaveError(undefined);
    } catch (e) {
      setSaveError(errorText(e));
    }
  };
  const editorKeys = (e: KeyboardEvent) => {
    // The row's own Enter / Space selection must not see the keys typed into its editor.
    e.stopPropagation();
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
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setEditing(undefined);
  };
  const run = (action: Promise<void>) => {
    action.catch((e: unknown) => {
      shell.toast({
        message: t("app.error", { message: errorText(e) }),
        duration: 5000,
        tone: "danger",
      });
    });
  };
  const toggle = (entry: DictionaryEntry, next: boolean) => {
    run(
      backend.invoke("dictionary_update", {
        id: entry.id,
        entry: { term: entry.term, heard_as: entry.heard_as, enabled: next },
      }),
    );
  };
  const move = (entry: DictionaryEntry, delta: -1 | 1) => {
    const ids = entries.map((e) => e.id);
    run(backend.invoke("dictionary_reorder", { ids: movedBy(ids, ids.indexOf(entry.id), delta) }));
  };

  const termInput = (value: Editing) => (
    <Input
      aria-label={t("dictionary.column.term")}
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
      aria-label={t("dictionary.column.heard")}
      mono
      size="sm"
      value={value.heard}
      error={problem?.heard}
      help={t("dictionary.column.heardHelp")}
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
      id: "lamp",
      header: "",
      width: "2rem",
      align: "center",
      cell: (e) => (
        <Lamp
          tone={e.enabled ? "ok" : "idle"}
          label={e.enabled ? t("dictionary.filter.enabled") : t("dictionary.filter.disabled")}
        />
      ),
    },
    {
      id: "term",
      header: t("dictionary.column.term"),
      cell: (e) =>
        editing?.id === e.id ? (
          termInput(editing)
        ) : (
          <span
            data-user-text
            title={e.term}
            className={`font-medium ${e.enabled ? "text-fg" : "text-fg-subtle"}`}>
            {e.term}
          </span>
        ),
    },
    {
      id: "heard",
      header: t("dictionary.column.heard"),
      cell: (e) =>
        editing?.id === e.id ? (
          heardInput(editing)
        ) : (
          <span
            data-user-text
            className={e.enabled ? "text-fg-muted" : "text-fg-subtle"}
            title={e.heard_as.join(HEARD_AS_JOINER)}>
            {e.heard_as.length > 0 ? e.heard_as.join(HEARD_AS_JOINER) : "—"}
          </span>
        ),
    },
    {
      id: "source",
      header: t("dictionary.column.source"),
      // As wide as 手动 or 来自历史; 「外部工具 · Claude Code」 is cut at a readable width.
      ...(fromTools ? { width: "12rem" } : { fit: true }),
      cell: (e) => {
        if (e.source.kind !== "mcp")
          return { type: "badge", text: t(`dictionary.source.${e.source.kind}`), tone: "neutral" };
        const text = t("dictionary.source.mcp", { client: e.source.client });
        return (
          <Badge title={text} className="max-w-full">
            <span data-user-text className="min-w-0 truncate">
              {text}
            </span>
          </Badge>
        );
      },
    },
    {
      id: "hits",
      header: t("dictionary.column.hits"),
      fit: true,
      align: "right",
      cell: (e) => {
        const n = hits.get(e.id) ?? 0;
        return { type: "text", text: n > 0 ? String(n) : "—", muted: n === 0 };
      },
    },
    {
      id: "enabled",
      header: t("dictionary.column.enabled"),
      fit: true,
      align: "center",
      cell: (e) => ({
        type: "toggle",
        checked: e.enabled,
        label: t("dictionary.row.enable", { term: e.term }),
        onChange: (next) => {
          toggle(e, next);
        },
      }),
    },
    {
      id: "actions",
      header: "",
      fit: true,
      align: "right",
      cell: (e) =>
        editing?.id === e.id ? (
          editorButtons
        ) : deleting === e.id ? (
          <span className="inline-flex items-center gap-1 text-aux">
            <span className="text-fg-muted">{t("dictionary.row.deleteAsk", { term: e.term })}</span>
            <Button
              size="sm"
              variant="text-danger"
              onClick={() => {
                setDeleting(undefined);
                run(backend.invoke("dictionary_remove", { id: e.id }));
              }}>
              {t("common.delete")}
            </Button>
            <Button
              size="sm"
              variant="text"
              onClick={() => {
                setDeleting(undefined);
              }}>
              {t("common.cancel")}
            </Button>
          </span>
        ) : (
          <span className="inline-flex gap-0.5">
            <IconButton
              icon="chevronUp"
              label={t("dictionary.row.up", { term: e.term })}
              disabled={entries[0]?.id === e.id}
              onClick={() => {
                move(e, -1);
              }}
            />
            <IconButton
              icon="chevronDown"
              label={t("dictionary.row.down", { term: e.term })}
              disabled={entries.at(-1)?.id === e.id}
              onClick={() => {
                move(e, 1);
              }}
            />
            <IconButton
              icon="edit"
              label={t("dictionary.row.edit", { term: e.term })}
              onClick={() => {
                setEditing({ id: e.id, term: e.term, heard: e.heard_as.join(HEARD_AS_JOINER) });
                setSaveError(undefined);
              }}
            />
            <IconButton
              icon="trash"
              label={t("dictionary.row.delete", { term: e.term })}
              tone="danger"
              onClick={() => {
                setDeleting(e.id);
              }}
            />
          </span>
        ),
    },
  ];

  const lastRaw = state.history_recent[0]?.raw_text;
  const termOf = (hit: VocabularyHit) => entries.find((e) => e.id === hit.id)?.term ?? hit.id;

  return (
    <div
      className={`mx-auto flex min-h-full w-full max-w-[1440px] flex-col gap-4 ${PAGE_MARGINS}`}
      data-testid="page-dictionary">
      <div data-testid="dictionary-explain" className="text-body leading-normal text-fg-muted">
        <p>{t("dictionary.explain")}</p>
        <GlossaryNote className="text-aux leading-normal" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          size="sm"
          label={t("dictionary.tabs.label")}
          value={view}
          onChange={setView}
          items={[
            {
              value: "entries",
              label: t("dictionary.tabs.entries"),
              id: TAB_ID.entries,
              panelId: PANEL_ID.entries,
            },
            {
              value: "suggestions",
              label:
                suggestions.count === undefined || suggestions.count === 0
                  ? t("dictionary.tabs.suggestions")
                  : t("dictionary.tabs.suggestionsCount", { n: suggestions.count }),
              id: TAB_ID.suggestions,
              panelId: PANEL_ID.suggestions,
            },
          ]}
        />
        {entries.length > 0 && (
          <>
            <Badge>{t("dictionary.countBadge", { n: entries.length })}</Badge>
            {enabled > 0 && <Badge tone="ok">{t("dictionary.enabledBadge", { n: enabled })}</Badge>}
          </>
        )}
        {/* Not beside the empty list's own button, and not the main one next to an open editor's. */}
        {!(view === "entries" && entries.length === 0) && (
          <Button
            size="sm"
            className="ml-auto"
            variant={view === "entries" && editing === undefined ? "primary" : "soft"}
            icon="plus"
            keys="Ctrl N"
            disabled={entries.length >= MAX_DICTIONARY_ENTRIES}
            onClick={startNew}>
            {t("dictionary.newEntry")}
          </Button>
        )}
      </div>

      {/* The list on the left, the test panel on the right. The test column follows the window
          between 280 and 360 px; where the list would be cut short, the panel drops under it. 学习建议
          takes the whole width. Both reach the foot of the window. */}
      <div className="@container flex flex-1 flex-col">
        <div
          className={
            view === "entries"
              ? "grid flex-1 grid-cols-1 grid-rows-[1fr_auto] gap-4 @min-[66rem]:grid-cols-[minmax(0,1fr)_minmax(280px,360px)] @min-[66rem]:grid-rows-1"
              : "grid grid-cols-1 gap-4"
          }>
          <div className="flex min-w-0 flex-col gap-4">
            {view === "suggestions" ? (
              <div
                role="tabpanel"
                id={PANEL_ID.suggestions}
                aria-labelledby={TAB_ID.suggestions}
                className="flex min-w-0 flex-col gap-4">
                <SuggestionsPanel view={suggestions} onShowEntry={showEntry} />
              </div>
            ) : (
              <div
                role="tabpanel"
                id={PANEL_ID.entries}
                aria-labelledby={TAB_ID.entries}
                className="flex min-w-0 flex-1 flex-col gap-4">
                {top.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2" data-testid="dictionary-hits">
                    <span className="eyebrow mr-1">{t("dictionary.hitsTitle")}</span>
                    {top.map((e) => (
                      <Chip
                        key={e.id}
                        count={`×${hits.get(e.id) ?? 0}`}
                        active={highlight === e.id}
                        onClick={() => {
                          setHighlight(e.id);
                          setQuery("");
                          setFilter("all");
                        }}>
                        <span data-user-text>{e.term}</span>
                      </Chip>
                    ))}
                  </div>
                )}

                <Card className="flex flex-1 flex-col gap-3">
                  {entries.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Input
                        icon="search"
                        placeholder={t("dictionary.searchPlaceholder")}
                        size="sm"
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value);
                        }}
                        className="max-w-96 min-w-48 flex-1"
                        aria-label={t("dictionary.searchLabel")}
                      />
                      <Segmented
                        label={t("dictionary.filterLabel")}
                        variant="ink"
                        size="sm"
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
                    </div>
                  )}
                  {editing?.id === undefined && editing && (
                    <div
                      className="mb-2 flex items-start gap-2 rounded-inner bg-inset p-2"
                      data-testid="add-row"
                      onKeyDown={cancelOnEscape}>
                      <div className="flex-1">{termInput(editing)}</div>
                      <div className="flex-1">{heardInput(editing)}</div>
                      {editorButtons}
                    </div>
                  )}
                  {entries.length > 0 ? (
                    <Table
                      bleed
                      label={t("dictionary.table")}
                      columns={columns}
                      rows={visible}
                      rowKey={(e) => e.id}
                      selectedKey={highlight}
                      onSelect={(e) => {
                        setHighlight(e.id);
                      }}
                      empty={<EmptyState compact icon="search" title={t("dictionary.noMatch")} />}
                    />
                  ) : (
                    editing === undefined && (
                      <EmptyState
                        className="flex-1"
                        icon="book"
                        title={t("dictionary.empty.title")}
                        actions={
                          <Button variant="primary" icon="plus" onClick={startNew}>
                            {t("dictionary.newEntry")}
                          </Button>
                        }>
                        <p className="text-fg">
                          {t("dictionary.empty.example", {
                            heard: t("dictionary.empty.exampleHeard"),
                            term: EXAMPLE_TERM,
                          })}
                        </p>
                        <p className="mt-1 text-aux">{t("dictionary.empty.body")}</p>
                      </EmptyState>
                    )
                  )}
                  <div className="mt-auto pt-1">
                    <Advanced
                      data-testid="dictionary-advanced"
                      lines={[
                        t("dictionary.legend"),
                        t("dictionary.facts", {
                          limit: MAX_DICTIONARY_ENTRIES,
                          heard: MAX_HEARD_AS,
                        }),
                      ]}
                    />
                  </div>
                </Card>
              </div>
            )}
          </div>

          {view === "entries" && (
            <Panel
              eyebrow={t("dictionary.test.title")}
              className="min-w-0"
              bodyClassName="flex flex-col gap-3">
              <Textarea
                aria-label={t("dictionary.test.inputLabel")}
                rows={6}
                value={sample}
                placeholder={t("dictionary.test.placeholder")}
                onChange={(e) => {
                  setSample(e.target.value);
                }}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={lastRaw === undefined}
                  onClick={() => {
                    setSample(lastRaw ?? "");
                  }}>
                  {t("dictionary.test.useLast")}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard
                      ?.readText()
                      .then((clip) => {
                        setSample(clip);
                      })
                      .catch(() => {
                        shell.toast({
                          message: t("dictionary.test.clipboardFailed"),
                          duration: 2000,
                          tone: "danger",
                        });
                      });
                  }}>
                  {t("dictionary.test.useClipboard")}
                </Button>
                <Button
                  size="sm"
                  variant="text"
                  onClick={() => {
                    setSample("");
                  }}>
                  {t("dictionary.test.clear")}
                </Button>
              </div>
              <TestResult
                preview={preview}
                empty={sample.length === 0}
                termOf={termOf}
                onCopy={(text) => {
                  void copyWithToast(shell, text, t("dictionary.test.copiedCorrected"));
                }}
              />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function TestResult({
  preview,
  empty,
  termOf,
  onCopy,
}: {
  preview: ReturnType<typeof useVocabularyPreview>;
  empty: boolean;
  termOf: (hit: VocabularyHit) => string;
  onCopy: (text: string) => void;
}) {
  const { t } = useI18n();
  if (empty || preview.kind === "idle")
    return <div className="tabular-nums text-aux text-fg-muted">{t("dictionary.test.prompt")}</div>;
  if (preview.kind === "error")
    return (
      <div className="text-aux text-danger" role="status" data-testid="dictionary-test-error">
        {t("dictionary.test.failed", { message: preview.message })}
      </div>
    );
  const { corrected, output, corrections, error } = preview.preview;
  const total = corrections.reduce((sum, hit) => sum + hit.count, 0);
  return (
    <>
      <div className="tabular-nums text-aux text-fg-muted" data-testid="dictionary-test-summary">
        {total === 0 ? t("dictionary.test.noHit") : t("dictionary.test.hits", { n: total })}
      </div>
      {corrections.length > 0 && (
        <ul
          className="flex flex-col divide-y divide-border"
          aria-label={t("dictionary.test.hitList")}>
          {corrections.map((hit) => (
            <li key={hit.id} className="flex items-center justify-between py-2 text-aux">
              <span className="text-fg" data-user-text>
                {termOf(hit)}
              </span>
              <LampText tone="ok" size="sm">
                ×{hit.count}
              </LampText>
            </li>
          ))}
        </ul>
      )}
      <div className="rounded-inner bg-inset p-3">
        <div className="eyebrow mb-1 flex items-center justify-between">
          {t("dictionary.test.after")}
          <IconButton
            icon="copy"
            label={t("dictionary.test.copyCorrected")}
            onClick={() => {
              onCopy(corrected);
            }}
          />
        </div>
        <div className="text-body leading-normal text-fg" data-testid="corrected" data-user-text>
          {corrected}
        </div>
        {output !== corrected && (
          <div className="mt-2 text-aux text-fg-muted" data-testid="corrected-rules">
            <span className="eyebrow block">{t("dictionary.test.afterRules")}</span>
            <span data-user-text>{output}</span>
          </div>
        )}
      </div>
      {error !== undefined && (
        <p className="border-l-2 border-warning pl-2 text-caption text-fg-muted">
          {t("dictionary.test.fallback", { reason: error })}
        </p>
      )}
    </>
  );
}
