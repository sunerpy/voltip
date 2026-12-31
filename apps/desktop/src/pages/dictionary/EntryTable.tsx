import {
  type DictionaryEntry,
  type TFunction,
  activeDictionary,
  errorText,
  profileProblem,
  sameDictionary,
  writeDictionary,
  HEARD_AS_JOINER,
} from "@voltip/shared";
import {
  EmptyState,
  FONT_SIZE_DEFAULT,
  Icon,
  IconButton,
  Table,
  type TableColumn,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useAppearance, useSurfaceAppearance } from "../../app/appearance";
import { inTextField, usePageShortcuts, withCommand } from "../../app/page-shortcuts";
import { useShell } from "../../app/shell-context";
import { ClearFilters } from "../../features/vocabulary/Workspace";
import { EntryActions, type EntryAction } from "./EntryActions";
import { useEntryDrag } from "./entry-drag";
import "./entry-table.css";

function failure(error: unknown, t: TFunction) {
  const message = String(error).includes("profile_")
    ? profileProblem(error, t)
    : errorText(error, t);
  return { message: t("app.error", { message }), tone: "danger" as const, duration: 5000 };
}

/** Kept by the page: the table unmounts when removing the last word. The native store
 * owns the undo record, including its neighbours. Never recreate a removed word as
 * a manual entry, which would lose its ID, history hits, source and previous position. */
export function useEntryUndo(onHighlight: (id: string) => void) {
  const { backend } = useBackend();
  const {
    toasts: { toasts, dismiss, push },
  } = useShell();
  const state = useUiState();
  const t = useT();
  const undo = useRef<string | undefined>(undefined);
  const alive = useRef(false);
  const restored = useRef<string | undefined>(undefined);
  // The reply and the dictionary event may arrive in either order. Give back
  // focus only when the row has been drawn and no text field owns it.
  useLayoutEffect(() => {
    const id = restored.current;
    if (!id || !state.dictionary.some((e) => e.id === id)) return;
    restored.current = undefined;
    if (!inTextField(document.activeElement))
      document.getElementById("dictionary-entry-" + id)?.focus();
  });
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (undo.current) dismiss(undo.current);
    };
  }, [dismiss]);
  usePageShortcuts((e) => {
    if (
      e.isComposing ||
      !withCommand(e) ||
      e.shiftKey ||
      e.altKey ||
      e.key.toLowerCase() !== "z" ||
      inTextField(e.target)
    )
      return false;
    const toast = toasts.find((item) => item.id === undo.current);
    if (!toast?.action) return false;
    toast.action.onClick();
    dismiss(toast.id);
    return true;
  });
  return async (entry: DictionaryEntry) => {
    const catalog = state.dictionary_profiles;
    const term = entry.term;
    const name = activeDictionary(state, t);
    await backend.dictionaryManage(catalog?.target ?? null, { kind: "remove", id: entry.id });
    if (!alive.current) return;
    if (undo.current) dismiss(undo.current);
    const restore = async () => {
      undo.current = undefined;
      const latest = (await backend.getState()).dictionary_profiles;
      if (!alive.current) return;
      if (!sameDictionary(catalog, latest)) throw new Error("profile_stale");
      await backend.dictionaryManage(latest?.target ?? null, { kind: "restore", id: entry.id });
      if (!alive.current) return;
      restored.current = entry.id;
      onHighlight(entry.id);
      push({ message: t("dictionary.entry.restored", { term }) });
    };
    undo.current = push({
      duration: 8500,
      message: t("dictionary.entry.removed", { name, term }),
      action: {
        label: t("dictionary.suggestions.undo"),
        keys: "Ctrl Z",
        onClick: () => {
          void restore().catch((err: unknown) => {
            push(failure(err, t));
          });
        },
      },
    });
  };
}

interface Props {
  visible: DictionaryEntry[];
  filtered: boolean;
  locked: boolean;
  hits: ReadonlyMap<string, number>;
  highlight: string | undefined;
  query?: string;
  onHighlight: (id: string) => void;
  onEdit: (entry: DictionaryEntry) => void;
  onRemove: (entry: DictionaryEntry) => Promise<void>;
  onTrial: (heard: string) => void;
  onClear: () => void;
}

function spelling(text: string, needle: string) {
  const i = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

export function EntryTable({
  visible,
  filtered,
  locked,
  hits,
  highlight,
  query,
  onHighlight,
  onEdit,
  onRemove,
  onTrial,
  onClear,
}: Props) {
  const { backend } = useBackend();
  const shell = useShell();
  const state = useUiState();
  const t = useT();
  const { motion } = useSurfaceAppearance();
  const entries = state.dictionary;
  const target = state.dictionary_profiles?.target;
  const needle = query?.trim().toLowerCase() ?? "";
  const maxHits = Math.max(1, ...entries.map((item) => hits.get(item.id) ?? 0));
  const [action, setAction] = useState<EntryAction>();
  const dismiss = useCallback(() => {
    setAction(undefined);
  }, []);
  const popup =
    action && !locked && visible.includes(action.entry) && (action.kind !== "move" || !filtered)
      ? action
      : undefined;
  if (action && !popup) setAction(undefined);
  const [announcement, announce] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const {
    local: { density, fontSizePx },
  } = useAppearance();
  // Fill the viewport with whole rows without stretching a short list or
  // cutting off the extra lines a term with many spellings may need.
  useLayoutEffect(() => {
    const el = panel.current;
    const viewport = el?.closest<HTMLElement>(".vocab-scroll");
    const head = el?.querySelector("thead");
    if (!el || !viewport || !head || typeof ResizeObserver === "undefined") return;
    const resize = () => {
      const height = viewport.clientHeight - head.offsetHeight;
      const compact = density === "compact";
      const ideal = ((compact ? 42 : 51) * fontSizePx) / FONT_SIZE_DEFAULT;
      const count = Math.max(
        1,
        Math.min(Math.floor(height / (compact ? 40 : 46)), Math.round(height / ideal)),
      );
      const rowHeight = Math.min(ideal + 7, Math.floor((height / count) * 64) / 64);
      if (rowHeight > 0) el.style.setProperty("--dict-fit", String(rowHeight) + "px");
    };
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    observer.observe(head);
    resize();
    return () => observer.disconnect();
  }, [density, fontSizePx]);
  const moving = useRef<
    { order: string; focus: HTMLElement | null; positions: Map<HTMLElement, number> } | undefined
  >(undefined);
  const order = visible.map((item) => item.id).join(",");
  const gripDisabled = locked || filtered || entries.length < 2;
  const rows = () =>
    Array.from(panel.current?.querySelectorAll<HTMLTableRowElement>("tbody tr") ?? []);

  const remember = (focus: HTMLElement | null) => {
    const positions = new Map<HTMLElement, number>();
    if (motion) for (const row of rows()) positions.set(row, row.getBoundingClientRect().top);
    moving.current = { order, focus, positions };
  };
  useLayoutEffect(() => {
    const move = moving.current;
    if (!move || move.order === order) return;
    moving.current = undefined;
    for (const [row, top] of move.positions) {
      if (!row.isConnected || !motion) continue;
      const dy = top - row.getBoundingClientRect().top;
      if (Math.abs(dy) > 1)
        row.animate?.(
          [{ transform: "translateY(" + String(dy) + "px)" }, { transform: "translateY(0px)" }],
          { duration: 205, easing: "cubic-bezier(.22,.84,.21,1)" },
        );
    }
    if (move.focus?.isConnected) {
      move.focus.focus({ preventScroll: true });
      move.focus.closest("tr")?.scrollIntoView?.({ block: "nearest" });
    }
  }, [order, motion]);
  useLayoutEffect(() => {
    if (highlight && !moving.current) {
      panel.current
        ?.querySelector('[data-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [highlight]);

  const run = (request: Promise<void>, anchor?: HTMLButtonElement) => {
    void request.catch((error: unknown) => {
      moving.current = undefined;
      if (anchor?.isConnected && document.activeElement === document.body)
        anchor.focus({ preventScroll: true });
      shell.toast(failure(error, t));
    });
  };
  const move = (from: number, to: number, handle: HTMLButtonElement) => {
    const entry = entries[from];
    if (gripDisabled || !entry || from === to || to < 0 || to >= entries.length) return;
    const ids = entries.map((e) => e.id);
    ids.splice(from, 1);
    ids.splice(to, 0, entry.id);
    remember(handle);
    dismiss();
    onHighlight(entry.id);
    run(
      writeDictionary(backend, target, { kind: "reorder", ids }).then(() =>
        announce(t("dictionary.entry.moved", { term: entry.term, position: to + 1 })),
      ),
    );
  };
  const drag = useEntryDrag(entries, gripDisabled, move);
  const show = (kind: EntryAction["kind"], entry: DictionaryEntry, anchor: HTMLButtonElement) => {
    setAction((current) => (current?.anchor === anchor ? undefined : { kind, entry, anchor }));
  };
  const columns: TableColumn<DictionaryEntry>[] = [
    {
      id: "move",
      header: "",
      align: "center",
      width: "var(--dict-grip)",
      cell: (entry, i) => (
        <IconButton
          label={t("dictionary.entry.order", { term: entry.term })}
          title={filtered ? t("dictionary.reorderHint") : t("dictionary.entry.grip")}
          icon="drag"
          size={28}
          className="dict-entry-grip"
          disabled={gripDisabled}
          aria-haspopup="dialog"
          aria-expanded={popup?.kind === "move" && popup.entry === entry}
          {...drag}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            move(i, i + (e.key === "ArrowDown" ? 1 : -1), e.currentTarget);
          }}
          onClick={(e) => {
            e.stopPropagation();
            show("move", entry, e.currentTarget);
          }}
        />
      ),
    },
    {
      id: "term",
      width: "var(--dict-term)",
      header: t("dictionary.column.term"),
      cell: (entry) => (
        <button
          type="button"
          data-user-text
          id={"dictionary-entry-" + entry.id}
          className="dict-entry-name"
          title={t("dictionary.row.edit", { term: entry.term })}
          disabled={locked}
          onClick={(e) => {
            e.stopPropagation();
            onEdit(entry);
          }}>
          {spelling(entry.term, needle)}
        </button>
      ),
    },
    {
      id: "heard",
      header: t("dictionary.column.heard"),
      cell: (entry) => (
        <span className="dict-entry-forms" title={entry.heard_as.join(HEARD_AS_JOINER)}>
          {entry.heard_as.length === 0 ? (
            <span>{t("dictionary.entry.useTerm")}</span>
          ) : (
            entry.heard_as.map((form) => (
              <button
                type="button"
                data-user-text
                key={form}
                aria-label={t("dictionary.entry.try", { heard: form })}
                title={t("dictionary.entry.try", { heard: form })}
                disabled={locked}
                onClick={(e) => {
                  e.stopPropagation();
                  onTrial(form);
                }}>
                {spelling(form, needle)}
              </button>
            ))
          )}
        </span>
      ),
    },
    {
      id: "source",
      width: "var(--dict-source)",
      header: t("dictionary.column.source"),
      cell: (entry) => {
        const source = entry.source;
        if (source.kind === "mcp") {
          const label = t("dictionary.source.mcp", { client: source.client });
          return (
            <span className="dict-entry-source" title={label} data-user-text>
              {label}
            </span>
          );
        }
        return (
          <span className="dict-entry-source">
            {source.kind === "history" && <Icon name="history" size={14} />}
            {t(`dictionary.source.${source.kind}`)}
          </span>
        );
      },
    },
    {
      id: "hits",
      header: t("dictionary.entry.hits"),
      align: "center",
      width: "var(--dict-count)",
      cell: (entry) => {
        const n = hits.get(entry.id) ?? 0;
        return (
          <span className="dict-entry-count">
            <span aria-hidden>
              <i style={{ width: String((n / maxHits) * 100) + "%" }} />
            </span>
            <span>{n || t("common.none")}</span>
          </span>
        );
      },
    },
    {
      id: "enabled",
      header: t("dictionary.column.enabled"),
      align: "center",
      width: "var(--dict-switch)",
      cell: (entry) => ({
        type: "toggle",
        checked: entry.enabled,
        disabled: locked,
        label: t("dictionary.row.enable", { term: entry.term }),
        onChange: (enabled) =>
          run(
            writeDictionary(backend, target, {
              kind: "update",
              id: entry.id,
              entry: { term: entry.term, heard_as: entry.heard_as, enabled },
            }),
          ),
      }),
    },
    {
      id: "actions",
      header: t("dictionary.entry.actions"),
      width: "var(--dict-tools)",
      align: "center",
      cell: (entry) => (
        <span className="dict-entry-tools">
          <IconButton
            icon="edit"
            size={28}
            disabled={locked}
            label={t("dictionary.row.edit", { term: entry.term })}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(entry);
            }}
          />
          <IconButton
            icon="trash"
            tone="danger"
            size={28}
            disabled={locked}
            label={t("dictionary.row.delete", { term: entry.term })}
            aria-haspopup="dialog"
            aria-expanded={popup?.kind === "remove" && popup.entry === entry}
            onClick={(e) => {
              e.stopPropagation();
              show("remove", entry, e.currentTarget);
            }}
          />
        </span>
      ),
    },
  ];

  return (
    <div ref={panel} className="dict-entry-grid">
      <span className="sr-only" aria-live="polite" data-user-text>
        {announcement}
      </span>
      <Table
        label={t("dictionary.table")}
        className="vocab-table dict-entry-table"
        columns={columns}
        rows={visible}
        rowKey={(entry) => entry.id}
        selectedKey={highlight}
        onSelect={(entry) => onHighlight(entry.id)}
        rowClassName={(entry) =>
          "vocab-row" +
          (entry.enabled ? "" : " vocab-off") +
          (popup?.kind === "remove" && popup.entry === entry ? " is-removing" : "")
        }
        empty={
          <EmptyState
            compact
            icon="search"
            title={t("dictionary.noMatch")}
            actions={<ClearFilters clear={onClear} />}
          />
        }
      />
      {popup && (
        <EntryActions
          action={popup}
          close={dismiss}
          move={(to) => move(entries.indexOf(popup.entry), to, popup.anchor)}
          remove={() => {
            const i = visible.indexOf(popup.entry),
              neighbours = rows();
            const next = neighbours[i + 1] ?? neighbours[i - 1];
            if (next) remember(next.querySelector(".dict-entry-name"));
            dismiss();
            // With no row left, the entire table and this portal disappear.
            if (!next)
              panel.current
                ?.closest(".vocab-list")
                ?.querySelector<HTMLButtonElement>(".vocab-new")
                ?.focus({ preventScroll: true });
            run(onRemove(popup.entry), popup.anchor);
          }}
        />
      )}
    </div>
  );
}
