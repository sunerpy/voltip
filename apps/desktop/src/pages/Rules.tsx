import {
  MAX_RULES,
  NIL_ID,
  type PreviewDraft,
  type ReplacementRule,
  type RuleDraft,
  type RuleWarning,
  type TFunction,
  type VocabularyPreview,
  pendingRules,
  pendingRulesClient,
  relativeTime,
} from "@voltip/shared";
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  Input,
  Lamp,
  MoreMenu,
  Keycaps,
  RulesExportDialog,
  RulesImportDialog,
  Segmented,
  Table,
  type TableColumn,
  Textarea,
  Toggle,
  useBackend,
  useI18n,
  useNow,
  useUiState,
} from "@voltip/ui";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import { ProfilePicker } from "./dictionary/ProfilePicker";
import {
  Changes,
  Corrections,
  ClearFilters,
  Moves,
  Search,
  Trial,
  useRowMotion,
} from "../features/vocabulary/Workspace";
import { Advanced } from "../features/vocabulary/Advanced";
import { useVocabularyPreview } from "../features/vocabulary/usePreview";
import { useHitTotals } from "../features/vocabulary/useHitTotals";
import { errorText, movedBy, ruleDraftProblem } from "../features/vocabulary/vocabulary";
import { DESKTOP_PAGE } from "../shell/page-margins";

/** The list's filter: every rule, one kind, or the rules an AI tool created that wait for the
 *  user's approval (offered while there are any, docs/dictation.md §25). */
type Kind = "all" | "literal" | "regex" | "pending";

/** The empty list's example. */
const EXAMPLE = { from: "k8s", to: "Kubernetes" };

/** Who wrote a rule, as its waiting line names it. */
function ruleSource(rule: ReplacementRule, t: TFunction): string {
  return rule.source.kind === "mcp"
    ? rule.source.client
    : t(`dictionary.source.${rule.source.kind}`);
}

/** The rule being edited; `id` is absent for a new rule (the editor sits above the table). */
interface Draft extends RuleDraft {
  id: string | undefined;
}

function emptyDraft(): Draft {
  return {
    id: undefined,
    name: "",
    kind: "literal",
    pattern: "",
    replacement: "",
    case_sensitive: true,
    enabled: true,
  };
}

function draftFrom(rule: ReplacementRule): Draft {
  return {
    id: rule.id,
    name: rule.name,
    kind: rule.kind,
    pattern: rule.pattern,
    replacement: rule.replacement,
    case_sensitive: rule.case_sensitive,
    enabled: rule.enabled,
  };
}

function ruleOf({ id: _id, ...rule }: Draft): RuleDraft {
  return rule;
}

type DryRun =
  | { kind: "result"; input: string; preview: VocabularyPreview; withDraft: boolean }
  | { kind: "error"; message: string };

/** A hint as the line under its rule says it. */
function warningText(warning: RuleWarning, t: TFunction): string {
  switch (warning.kind) {
    case "duplicate":
      return t("rules.warnings.duplicate", { name: warning.other_name });
    case "inverse":
      return t("rules.warnings.inverse", { name: warning.other_name });
    case "undoes_entry":
      return t("rules.warnings.undoesEntry", { term: warning.term, heard: warning.heard });
  }
}

/** The hints under the rules (`rules_warnings`, docs/dictation.md §16.10) by rule: a duplicate, two
 *  rules that turn each other back, a rule that undoes a dictionary entry. Asked again whenever the
 *  rules or the dictionary change; a failed answer shows no hints, since they only advise. */
function useRuleWarnings(): ReadonlyMap<string, readonly RuleWarning[]> {
  const { backend } = useBackend();
  const { rules, dictionary } = useUiState();
  const [warnings, setWarnings] = useState<readonly RuleWarning[]>([]);
  useEffect(() => {
    let alive = true;
    backend.rulesWarnings().then(
      (answer) => {
        if (alive) setWarnings(answer);
      },
      () => {
        if (alive) setWarnings([]);
      },
    );
    return () => {
      alive = false;
    };
    // The rules and the dictionary are what the hints are about.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [backend, rules, dictionary]);
  return useMemo(() => {
    const byRule = new Map<string, RuleWarning[]>();
    for (const w of warnings) byRule.set(w.rule_id, [...(byRule.get(w.rule_id) ?? []), w]);
    return byRule;
  }, [warnings]);
}

/** Replacement rules (docs/dictation.md §16): the core's `state.rules` in execution order. Add /
 *  edit / enable / reorder / delete go through the `rules_*` commands; the editor has the core
 *  check the draft (`vocabulary_preview` with it), so a regex is judged by the Rust dialect the
 *  pipeline runs; TOML import / export are text dialogs over `rules_import` / `rules_export`; the
 *  dry run is the core's preview of the dictionary plus every enabled rule. */
export interface RulesProps {
  /** Open the editor on a new rule once (`/rules?new=1`, the palette's 新建规则). */
  compose?: boolean;
}

export function Rules({ compose = false }: RulesProps) {
  const shell = useShell();
  const { navigate } = useRouter();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const now = useNow();
  const rules = state.rules;
  const [kind, setKind] = useState<Kind>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [input, setInput] = useState("");
  const [withDraft, setWithDraft] = useState(true);
  const runs = useRef(0);
  const trialInput = useRef<HTMLDivElement>(null);
  const rememberMove = useRowMotion(rules);
  const filtered = kind !== "all" || query.trim() !== "";
  const clear = () => {
    setQuery("");
    setKind("all");
  };
  const [importing, setImporting] = useState(false);
  const [exported, setExported] = useState<string | undefined>(undefined);

  const hits = useHitTotals("rules");
  const warnings = useRuleWarnings();
  const enabled = rules.filter((r) => r.enabled && !r.pending).length;
  // The rules an AI tool created (docs/dictation.md §25): they run once the user turns them on.
  const pending = pendingRules(rules);
  const pendingClient = pendingRulesClient(rules);
  // 待确认 is offered while there are such rules; once the last one is approved or deleted the
  // whole list shows, and stays when a tool writes the next one.
  if (kind === "pending" && pending.length === 0) setKind("all");
  const shownKind: Kind = kind === "pending" && pending.length === 0 ? "all" : kind;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rules.filter((r) => {
      if (shownKind === "pending" ? !r.pending : shownKind !== "all" && r.kind !== shownKind)
        return false;
      return (
        q.length === 0 ||
        r.name.toLowerCase().includes(q) ||
        r.pattern.toLowerCase().includes(q) ||
        r.replacement.toLowerCase().includes(q)
      );
    });
  }, [rules, shownKind, query]);
  const problem = draft
    ? ruleDraftProblem(
        draft.name,
        draft.pattern,
        rules.filter((r) => r.id !== draft.id),
        t,
      )
    : undefined;
  // The core checks the draft itself (a regex is compiled by the pipeline's own engine).
  const previewDraft = useMemo<PreviewDraft | undefined>(
    () => (draft && !problem ? { id: draft.id ?? null, rule: ruleOf(draft) } : undefined),
    [draft, problem],
  );
  const check = useVocabularyPreview("", previewDraft, previewDraft !== undefined);

  // Never label an old preview with the newly selected book, revised rule or different draft.
  const selection = withDraft ? previewDraft : undefined;
  const context = useMemo(
    () => ({
      input,
      selection,
      dictionary: state.dictionary,
      rules,
      revision: state.dictionary_profiles?.target.revision,
    }),
    [input, selection, state.dictionary, rules, state.dictionary_profiles?.target.revision],
  );
  const [lastRun, setLastRun] = useState<{ context: typeof context; answer: DryRun }>();
  const result = lastRun?.context === context ? lastRun.answer : undefined;

  const startNew = useCallback(() => {
    setDraft(emptyDraft());
    setSaveError(undefined);
  }, []);
  // `/rules?new=1` opens the editor on a new rule: adjusted during render when the flag appears
  // (React's pattern for state that follows a prop), then the effect drops the flag from the URL
  // so the palette can ask again and history holds no one-shot flag.
  const [composing, setComposing] = useState(false);
  if (composing !== compose) {
    setComposing(compose);
    if (compose) startNew();
  }
  useEffect(() => {
    if (compose) navigate({ name: "rules" }, { replace: true });
  }, [compose, navigate]);
  // Ctrl N: a new rule (not while a modal is over the page).
  usePageShortcuts((e) => {
    if (e.isComposing || !withCommand(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "n")
      return false;
    if (draft || rules.length >= MAX_RULES) return true;
    startNew();
    return true;
  });

  const run = (action: Promise<void>) => {
    action.catch((e: unknown) => {
      shell.toast({
        message: t("app.error", { message: errorText(e) }),
        duration: 5000,
        tone: "danger",
      });
    });
  };
  const save = async () => {
    if (!draft || problem || check.kind === "error") return;
    try {
      if (draft.id === undefined) await backend.invoke("rules_add", { rule: ruleOf(draft) });
      else await backend.invoke("rules_update", { id: draft.id, rule: ruleOf(draft) });
      setDraft(undefined);
      clear();
      setSaveError(undefined);
    } catch (e) {
      setSaveError(errorText(e));
    }
  };
  const remove = (rule: ReplacementRule) => {
    shell.confirm({
      title: t("rules.confirm.deleteTitle", { name: rule.name }),
      body: t("rules.confirm.deleteBody"),
      confirmLabel: t("common.delete"),
      tone: "danger",
      onConfirm: () => {
        if (draft?.id === rule.id) setDraft(undefined);
        run(backend.invoke("rules_remove", { id: rule.id }));
      },
    });
  };
  // 启用 on a waiting rule approves it: turning it on clears the wait (the core's `rules_update`).
  const approve = (rule: ReplacementRule) => {
    backend
      .invoke("rules_update", { id: rule.id, rule: { ...ruleOf(draftFrom(rule)), enabled: true } })
      .then(
        () => {
          shell.toast({ message: t("rules.pending.enabled", { name: rule.name }), duration: 3000 });
        },
        (e: unknown) => {
          shell.toast({
            message: t("app.error", { message: errorText(e) }),
            duration: 5000,
            tone: "danger",
          });
        },
      );
  };
  const move = (rule: ReplacementRule, delta: -1 | 1) => {
    const ids = rules.map((r) => r.id);
    run(backend.invoke("rules_reorder", { ids: movedBy(ids, ids.indexOf(rule.id), delta) }));
  };
  const dryRun = () => {
    const current = ++runs.current;
    const finish = (answer: DryRun) => {
      if (runs.current === current) setLastRun({ context, answer });
    };
    backend.vocabularyPreview(input, selection).then(
      (preview) => finish({ kind: "result", input, preview, withDraft: selection !== undefined }),
      (error: unknown) => finish({ kind: "error", message: errorText(error) }),
    );
  };
  const openExport = () => {
    backend.rulesExport().then(setExported, (e: unknown) => {
      shell.toast({
        message: t("rules.exportDialog.failed", { message: errorText(e) }),
        duration: 5000,
        tone: "danger",
      });
    });
  };
  const nameOf = (id: string) =>
    id === NIL_ID || (result?.kind === "result" && result.withDraft && id === draft?.id)
      ? t("rules.dryRun.draftName", { name: draft?.name ?? "" })
      : (rules.find((r) => r.id === id)?.name ?? id);

  const columns: TableColumn<ReplacementRule>[] = [
    {
      id: "order",
      header: t("rules.column.order"),
      width: "var(--vocab-order)",
      align: "right",
      cell: (r) => (
        <span className="vocab-order">
          {!r.pending && (
            <Moves
              up={t("rules.row.up", { name: r.name })}
              down={t("rules.row.down", { name: r.name })}
              first={rules[0]?.id === r.id}
              last={rules.at(-1)?.id === r.id}
              disabled={filtered || draft !== undefined}
              onMove={(delta, button) => {
                rememberMove(button);
                move(r, delta);
              }}
            />
          )}
          {rules.indexOf(r) + 1}
        </span>
      ),
    },
    {
      id: "name",
      header: t("rules.column.name"),
      minWidth: 96,
      cell: (r) =>
        r.pending ? (
          // A waiting rule says so and who wrote it when.
          <span className="flex flex-col gap-1 py-1" data-testid="rule-pending">
            <span data-user-text className="text-fg">
              {r.name}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-caption text-fg-muted">
              <Badge tone="warn">{t("rules.pending.badge")}</Badge>
              <span data-user-text className="whitespace-normal break-words">
                {t("rules.pending.source", {
                  client: ruleSource(r, t),
                  time: relativeTime(Math.floor(r.updated_at_ms / 1000), now, locale),
                })}
              </span>
            </span>
          </span>
        ) : (
          <span data-user-text className="vocab-name">
            {r.name}
          </span>
        ),
    },
    {
      id: "kind",
      header: t("rules.column.kind"),
      cell: (r) => t(r.kind === "regex" ? "rules.kind.regex" : "rules.kind.literal"),
    },
    {
      id: "from",
      header: t("rules.column.from"),
      minWidth: 96,
      cell: (r) => (
        <span className="vocab-rule-text">
          {r.kind === "regex" ? (
            <code data-user-text>{r.pattern}</code>
          ) : (
            <span data-user-text>{r.pattern}</span>
          )}
          {!r.case_sensitive && (
            <span className="vocab-case" title={t("rules.caseInsensitive")}>
              Aa
            </span>
          )}
        </span>
      ),
    },
    {
      id: "to",
      header: t("rules.column.to"),
      minWidth: 72,
      cell: (r) =>
        r.replacement.length === 0 ? (
          <span className="text-fg-muted">{t("rules.column.emptyTo")}</span>
        ) : r.replacement === "\n" ? (
          <span className="text-fg-muted">↵ {t("rules.lineBreak")}</span>
        ) : r.kind === "regex" ? (
          <code data-user-text>{r.replacement}</code>
        ) : (
          <span className="whitespace-pre-wrap" data-user-text>
            {r.replacement}
          </span>
        ),
    },
    {
      id: "hits",
      header: t("rules.column.hits"),
      width: "var(--vocab-hits)",
      align: "center",
      cell: (r) => {
        const n = hits.get(r.id) ?? 0;
        return { type: "text", text: n > 0 ? String(n) : "—", muted: n === 0 };
      },
    },
    {
      id: "enabled",
      header: t("rules.column.enabled"),
      width: "var(--vocab-toggle)",
      align: "center",
      // A waiting rule has no switch: approval is explicit.
      cell: (r) =>
        r.pending ? (
          <Button
            size="sm"
            variant="text"
            aria-label={t("rules.row.enable", { name: r.name })}
            data-testid="rule-approve"
            onClick={() => approve(r)}>
            {t("rules.pending.enable")}
          </Button>
        ) : (
          {
            type: "toggle",
            checked: r.enabled,
            label: t("rules.row.enable", { name: r.name }),
            onChange: (next) => {
              run(
                backend.invoke("rules_update", {
                  id: r.id,
                  rule: { ...ruleOf(draftFrom(r)), enabled: next },
                }),
              );
            },
          }
        ),
    },
    {
      id: "actions",
      header: "",
      width: "var(--vocab-actions)",
      align: "right",
      cell: (r) => (
        <span className="vocab-actions">
          {!r.pending && (
            <IconButton
              icon="edit"
              size={28}
              label={t("rules.row.edit", { name: r.name })}
              disabled={draft !== undefined}
              onClick={() => {
                setDraft(draftFrom(r));
                setSaveError(undefined);
              }}
            />
          )}
          <IconButton
            icon="trash"
            size={28}
            label={t("rules.row.delete", { name: r.name })}
            tone="danger"
            onClick={() => remove(r)}
          />
        </span>
      ),
    },
  ];

  /** The hints under a rule, if it has any. */
  const hintsOf = (rule: ReplacementRule): ReactNode => {
    const list = warnings.get(rule.id);
    if (list === undefined || list.length === 0) return null;
    return (
      <ul
        aria-label={t("rules.warnings.label", { name: rule.name })}
        data-testid="rule-warnings"
        className="flex flex-col gap-1 px-2 py-1.5 text-caption text-warning">
        {list.map((w) => (
          <li
            key={`${w.kind}:${"other_id" in w ? w.other_id : w.entry_id}`}
            className="flex items-start gap-1.5">
            <Icon name="alert" size={12} className="mt-0.5 shrink-0" />
            <span data-user-text>{warningText(w, t)}</span>
          </li>
        ))}
      </ul>
    );
  };

  const editorKeys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft(undefined);
    }
  };
  const status =
    saveError ??
    problem?.name ??
    problem?.pattern ??
    (check.kind === "error" ? check.message : undefined);
  const editor = draft && (
    <div
      className="vocab-rule-editor grid grid-cols-2 gap-3"
      data-testid="rule-editor"
      onKeyDown={editorKeys}>
      <div className="vocab-editor-heading" data-user-text={draft.id ? "" : undefined}>
        {t("rules.editor.title", {
          name: draft.id === undefined ? t("rules.editor.newRule") : draft.name,
        })}
      </div>
      <Input
        label={t("rules.editor.name")}
        size="sm"
        value={draft.name}
        autoFocus
        error={problem?.name}
        onChange={(e) => {
          setDraft({ ...draft, name: e.target.value });
          setSaveError(undefined);
        }}
      />
      <div className="vocab-editor-kind">
        <div className="mb-1 text-aux text-fg-muted">{t("rules.editor.kind")}</div>
        <Segmented
          label={t("rules.editor.kind")}
          size="sm"
          value={draft.kind}
          onChange={(k) => {
            setDraft({ ...draft, kind: k });
            setSaveError(undefined);
          }}
          options={[
            { value: "literal", label: t("rules.kind.literal") },
            { value: "regex", label: t("rules.kind.regex") },
          ]}
        />
      </div>
      <Input
        label={t("rules.editor.from")}
        mono
        size="sm"
        value={draft.pattern}
        error={problem?.pattern ?? (check.kind === "error" ? check.message : undefined)}
        onChange={(e) => {
          setDraft({ ...draft, pattern: e.target.value });
          setSaveError(undefined);
        }}
      />
      <div className="vocab-editor-to">
        <Textarea
          label={t("rules.editor.to")}
          mono
          rows={1}
          value={draft.replacement}
          onChange={(e) => {
            setDraft({ ...draft, replacement: e.target.value });
            setSaveError(undefined);
          }}
        />
        <p className="mt-1 text-aux text-fg-subtle">
          {t(draft.kind === "regex" ? "rules.editor.toHelp" : "rules.editor.toHelpPlain")}
        </p>
      </div>
      <Toggle
        checked={draft.case_sensitive}
        onChange={(v) => {
          setDraft({ ...draft, case_sensitive: v });
        }}
        label={t("rules.editor.caseSensitive")}
      />
      <div className="vocab-editor-save flex items-center gap-2">
        <span
          className={`tabular-nums flex-1 text-caption ${status ? "text-danger" : "text-fg-muted"}`}
          role="status"
          data-testid="draft-status">
          {status ?? (check.kind === "ok" ? t("rules.editor.ok") : t("rules.editor.checking"))}
        </span>
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            void save();
          }}
          disabled={problem !== undefined || check.kind === "error"}
          keys="Ctrl S">
          {t("common.save")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setDraft(undefined);
          }}
          keys="Esc">
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );

  return (
    <div className={["vocab-page vocab-rules", DESKTOP_PAGE].join(" ")} data-testid="page-rules">
      <div className="vocab-caption">
        <Icon name="info" size={16} />
        <span>
          {t("rules.intro")} {t("dictionary.profiles.globalRules")}
        </span>
        <Advanced
          data-testid="rules-advanced"
          lines={[
            t("rules.advancedMatch"),
            t("rules.advancedRegex"),
            t("rules.advancedFile"),
            t("rules.dryRun.intro"),
          ]}
        />
      </div>
      <div className="desktop-card vocab-list">
        <div className="vocab-tools">
          {rules.length > 0 && (
            <>
              <Search
                label={t("rules.searchLabel")}
                placeholder={t("rules.searchPlaceholder")}
                query={query}
                onChange={setQuery}
              />
              <Segmented<Kind>
                label={t("rules.kindLabel")}
                value={shownKind}
                onChange={setKind}
                options={[
                  { value: "all", label: t("rules.kind.all") },
                  { value: "literal", label: t("rules.kind.literal") },
                  { value: "regex", label: t("rules.kind.regex") },
                  ...(pending.length > 0
                    ? [
                        {
                          value: "pending" as const,
                          label: t("rules.pending.filter", { n: pending.length }),
                        },
                      ]
                    : []),
                ]}
              />
            </>
          )}
          <Keycaps className="vocab-new-key" size="sm" keys="Ctrl N" />
          <Button
            variant={draft === undefined ? "primary" : "outline"}
            className="vocab-new"
            disabled={rules.length >= MAX_RULES || draft !== undefined}
            icon="plus"
            onClick={startNew}>
            {t("rules.newRule")}
          </Button>
          <MoreMenu
            label={t("rules.more")}
            align="end"
            data-testid="rules-more"
            sections={[
              {
                items: [
                  { kind: "action", id: "import", label: t("rules.importToml"), icon: "upload" },
                  { kind: "action", id: "export", label: t("rules.exportToml"), icon: "download" },
                ],
              },
            ]}
            onSelect={(id) => {
              if (id === "import") setImporting(true);
              else openExport();
            }}
          />
        </div>
        <div className="vocab-scroll" data-filled={visible.length >= 4 && !draft && !warnings.size}>
          {pending.length > 0 && (
            <div
              role="status"
              data-testid="rules-pending-banner"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-inner border border-warning/40 bg-warning-soft px-4 py-2.5 text-body text-warning">
              <Icon name="alert" size={16} className="shrink-0" />
              <span
                className="min-w-0 flex-1"
                data-user-text={pendingClient === undefined ? undefined : ""}>
                {pendingClient === undefined
                  ? t("rules.pending.bannerTools", { n: pending.length })
                  : t("rules.pending.banner", { client: pendingClient, n: pending.length })}
              </span>
              <Button
                size="sm"
                variant="text"
                data-testid="rules-pending-filter"
                onClick={() => {
                  setKind(shownKind === "pending" ? "all" : "pending");
                }}>
                {shownKind === "pending" ? t("rules.pending.showAll") : t("rules.pending.showOnly")}
              </Button>
            </div>
          )}

          {editor}
          {rules.length === 0 ? (
            !draft && (
              <EmptyState className="vocab-empty" icon="sliders" title={t("rules.empty.title")}>
                {t("rules.empty.body", EXAMPLE)}
              </EmptyState>
            )
          ) : visible.length === 0 ? (
            <EmptyState
              compact
              icon="search"
              title={t("rules.empty.noMatch")}
              actions={<ClearFilters clear={clear} />}
            />
          ) : (
            <Table
              label={t("rules.eyebrow")}
              columns={columns}
              rows={visible}
              rowKey={(r) => r.id}
              className="vocab-table"
              selectedKey={draft?.id}
              expandRow={hintsOf}
              rowClassName={(r) =>
                r.pending
                  ? "vocab-row *:bg-warning-soft"
                  : r.enabled
                    ? "vocab-row"
                    : "vocab-row vocab-off"
              }
            />
          )}
        </div>
        {rules.length > 0 && (
          <div className="vocab-footer">
            <span className="sr-only">{t("rules.countBadge", { n: rules.length })}</span>
            <span>{t("rules.footer", { n: rules.length, limit: MAX_RULES })}</span>
            <span>{t("rules.enabledBadge", { n: enabled })}</span>
            <span>{t(filtered ? "dictionary.reorderHint" : "rules.moveHint")}</span>
          </div>
        )}
      </div>
      <Trial
        rules
        tools={
          <>
            {draft && (
              <Toggle
                checked={withDraft}
                onChange={setWithDraft}
                label={t("rules.dryRun.withDraft")}
              />
            )}
            <Button
              size="sm"
              variant="text"
              icon="history"
              disabled={!state.history_recent[0]}
              onClick={() => {
                setInput(state.history_recent[0]?.raw_text ?? "");
                trialInput.current?.querySelector("textarea")?.focus({ preventScroll: true });
              }}>
              {t("rules.dryRun.lastDictation")}
            </Button>
            <Keycaps size="sm" keys="Ctrl ↵" />
            <Button
              size="sm"
              className="vocab-run"
              icon="play"
              variant={input.trim() ? "primary" : "outline"}
              onClick={dryRun}>
              {t("rules.dryRun.run")}
            </Button>
          </>
        }
        note={
          pending.length > 0 && (
            <div className="vocab-note text-warning" data-testid="dry-run-pending">
              <Icon name="info" size={14} />
              <span>{t("rules.pending.dryRunNote")}</span>
            </div>
          )
        }>
        <div className="vocab-stage" ref={trialInput}>
          <div className="vocab-stage-title">{t("rules.dryRun.inputLabel")}</div>
          <Textarea
            aria-label={t("rules.dryRun.inputLabel")}
            rows={3}
            value={input}
            placeholder={t("rules.dryRun.placeholder")}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                dryRun();
              }
            }}
          />
        </div>
        <DryRunResult
          editing={draft !== undefined}
          result={result}
          stale={!!lastRun && !!input}
          nameOf={nameOf}
          onCopy={(text) => {
            void copyWithToast(shell, text, t("rules.dryRun.copiedResult"));
          }}
        />
      </Trial>
      {importing && (
        <RulesImportDialog
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
      {exported !== undefined && (
        <RulesExportDialog
          text={exported}
          onClose={() => {
            setExported(undefined);
          }}
          actions={
            <Button
              size="sm"
              variant="primary"
              icon="copy"
              onClick={() => {
                void copyWithToast(shell, exported, t("rules.exportDialog.copied"));
              }}>
              {t("rules.exportDialog.copy")}
            </Button>
          }
        />
      )}
    </div>
  );
}

function DryRunResult({
  editing,
  result,
  stale,
  nameOf,
  onCopy,
}: {
  editing: boolean;
  result: DryRun | undefined;
  stale: boolean;
  nameOf: (id: string) => string;
  onCopy: (text: string) => void;
}) {
  const { t } = useI18n();
  const ready = result?.kind === "result" ? result : undefined;
  const data = ready?.preview;
  const changes = data?.rules.reduce((sum, hit) => sum + hit.count, 0) ?? 0;
  return (
    <>
      <Icon name="arrowRight" size={18} />
      <div className="vocab-stage">
        <div className="vocab-stage-title">
          {t("rules.dryRun.corrected")}
          <ProfilePicker trial locked={editing} />
        </div>
        <div className="vocab-output">
          {ready ? (
            <span data-user-text data-testid="dry-run-corrected">
              {ready.preview.correction_terms ? (
                <Changes before={ready.input} after={ready.preview.corrected} />
              ) : (
                <Corrections before={ready.input} after={ready.preview.corrected} />
              )}
            </span>
          ) : (
            <span className="text-fg-subtle">—</span>
          )}
        </div>
      </div>
      <Icon name="arrowRight" size={18} />
      <div className="vocab-stage" data-testid={ready ? "dry-run-result" : undefined}>
        <div className="vocab-stage-title">
          {t("rules.dryRun.after")}
          {data && (
            <IconButton
              icon="copy"
              label={t("rules.dryRun.copyResult")}
              onClick={() => onCopy(data.output)}
            />
          )}
        </div>
        <div className="vocab-output" role="status">
          {data && ready ? (
            <>
              <div data-testid="dry-run-after" data-user-text>
                <Changes before={data.corrected} after={data.output} />
              </div>
              {!data.output && <span className="text-fg-muted">{t("rules.emptyResult")}</span>}
              <span className="text-aux text-fg-muted">
                {data.rules.length === 0 && data.output === ready.input
                  ? t("rules.dryRun.noChange")
                  : t("rules.dryRun.summary", { hits: data.rules.length, changes })}
              </span>
              {data.rules.length > 0 && (
                <ul className="vocab-hit-list" aria-label={t("rules.dryRun.hitList")}>
                  {data.rules.map((hit, i) => (
                    <li key={hit.id}>
                      <Lamp tone="ok" size={6} />
                      <span>{i + 1}</span>
                      <span data-user-text>{nameOf(hit.id)}</span>
                      <span>×{hit.count}</span>
                    </li>
                  ))}
                </ul>
              )}
              {data.error !== undefined && (
                <p className="text-warning text-aux">
                  {t("rules.dryRun.fallback", { reason: data.error })}
                </p>
              )}
            </>
          ) : result?.kind === "error" ? (
            <span data-testid="dry-run-error" className="text-danger text-aux">
              {t("rules.dryRun.failed", { message: result.message })}
            </span>
          ) : (
            <span className="text-aux text-fg-muted">
              {t(stale ? "rules.runAgain" : "rules.dryRun.prompt")}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
