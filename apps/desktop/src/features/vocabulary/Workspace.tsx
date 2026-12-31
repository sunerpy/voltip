import { diffSegments, dictionaryForms } from "@voltip/shared";
import { Button, Icon, IconButton, Input, useT, useUiState } from "@voltip/ui";
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef } from "react";
import { useSurfaceAppearance } from "../../app/appearance";
import { usePageShortcuts, withCommand } from "../../app/page-shortcuts";
import { useRouter } from "../../app/router";

/** Use the existing page shortcut guards so settings, the palette and IME own their keys. */
export function Search({
  label,
  placeholder,
  query,
  onChange,
}: {
  label: string;
  placeholder?: string;
  query: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const t = useT();
  usePageShortcuts((event) => {
    if (
      !withCommand(event) ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing ||
      event.key.toLowerCase() !== "f"
    )
      return false;
    document.getElementById(id)?.focus();
    return true;
  });
  return (
    <Input
      id={id}
      icon="search"
      aria-label={label}
      placeholder={placeholder ?? label}
      value={query}
      className="vocab-search"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (query && !event.nativeEvent.isComposing && event.key === "Escape") {
          event.preventDefault();
          onChange("");
        }
      }}
      trailing={
        query ? (
          <IconButton
            icon="close"
            label={t("settingsSearch.clear")}
            onClick={() => {
              onChange("");
              document.getElementById(id)?.focus();
            }}
          />
        ) : undefined
      }
    />
  );
}

export function ClearFilters({ clear }: { clear: () => void }) {
  const t = useT();
  return (
    <Button variant="text" size="sm" onClick={clear}>
      {t("dictionary.clearFilters")}
    </Button>
  );
}

/** Remember only the user's own move, until the new order arrives from the core. */
export function useRowMotion(rows: readonly unknown[]) {
  const { motion } = useSurfaceAppearance();
  const last = useRef<{ row: HTMLTableRowElement; y: number; previous: readonly unknown[] } | null>(
    null,
  );
  useLayoutEffect(() => {
    const move = last.current;
    if (move?.previous === rows) return;
    last.current = null;
    if (!motion || !move?.row.isConnected) return;
    const dy = move.y - move.row.offsetTop;
    if (!dy) return;
    const animation = move.row.animate?.(
      [{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0)" }],
      { duration: 210, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [rows, motion]);
  return (element: HTMLElement) => {
    const row = element.closest("tr");
    if (motion && row) last.current = { row, y: row.offsetTop, previous: rows };
  };
}

export function Moves({
  up,
  down,
  first,
  last,
  disabled,
  onMove,
}: {
  up: string;
  down: string;
  first: boolean;
  last: boolean;
  disabled: boolean;
  onMove: (delta: -1 | 1, button: HTMLButtonElement) => void;
}) {
  return (
    <span className="vocab-moves">
      <IconButton
        icon="chevronUp"
        label={up}
        disabled={disabled || first}
        onClick={(e) => onMove(-1, e.currentTarget)}
      />
      <IconButton
        icon="chevronDown"
        label={down}
        disabled={disabled || last}
        onClick={(e) => onMove(1, e.currentTarget)}
      />
    </span>
  );
}

/** Highlight the complete matched terms, even when only one character changed.
 * The core owns the text. If the lists changed during the IPC, never reconstruct a
 * different result from the current entries. */
export function Corrections({ before, after }: { before: string; after: string }) {
  const { dictionary } = useUiState();
  return useMemo(() => {
    if (before === after) return after;
    const terms = new Map(dictionary.map((d) => [d.id, d.term]));
    const parts: ReactNode[] = [];
    let source = 0;
    let result = 0;
    for (const hit of dictionaryForms(dictionary, before)) {
      const prefix = before.slice(source, hit.start);
      const term = terms.get(hit.entryId);
      if (!term || !after.startsWith(prefix + term, result)) return after;
      parts.push(prefix, <ins key={hit.start}>{term}</ins>);
      result += prefix.length + term.length;
      source = hit.end;
    }
    if (before.slice(source) !== after.slice(result)) return after;
    return (
      <>
        {parts}
        {after.slice(result)}
      </>
    );
  }, [before, after, dictionary]);
}

/** Show exactly the backend's string. Bound the LCS cost on pasted transcripts. */
export function Changes({ before, after }: { before: string; after: string }) {
  return useMemo(() => {
    if (before === after || !before || !after || before.length * after.length > 1_000_000) {
      return after;
    }
    return diffSegments({ rawText: before, text: after }).map(({ kind, text }, i) =>
      kind === "del" ? null : kind === "add" ? <ins key={i}>{text}</ins> : text,
    );
  }, [before, after]);
}

export function Trial({
  rules = false,
  expanded = true,
  onExpand,
  tools,
  children,
  note,
}: {
  rules?: boolean;
  expanded?: boolean;
  onExpand?: (next: boolean) => void;
  tools: ReactNode;
  children: ReactNode;
  note?: ReactNode;
}) {
  const t = useT();
  const { navigate } = useRouter();
  const id = useId();
  return (
    <section aria-labelledby={id} className="vocab-trial">
      <header className="vocab-trial-head">
        {onExpand ? (
          <button
            type="button"
            className="dict-trial-toggle"
            aria-expanded={expanded}
            onClick={() => onExpand(!expanded)}
            aria-label={t(expanded ? "dictionary.books.collapse" : "dictionary.books.expand")}>
            <Icon name="wave" size={18} />
            <strong id={id} data-panel-title="">
              {t("dictionary.test.title")}
            </strong>
            <Icon name={expanded ? "chevronDown" : "chevronUp"} size={15} />
          </button>
        ) : (
          <strong id={id} data-panel-title="">
            {t(rules ? "rules.dryRun.title" : "dictionary.test.title")}
          </strong>
        )}
        <div className="vocab-trial-tools">{tools}</div>
      </header>
      <div hidden={!expanded} className="desktop-card vocab-stages">
        {children}
      </div>
      <div hidden={!expanded} className="vocab-note">
        <Icon name={rules ? "shield" : "info"} size={15} />
        <span>
          {rules ? (
            t("rules.localTrial")
          ) : (
            <>
              {t("dictionary.compare")} {t("dictionary.profiles.globalRules")}
            </>
          )}
        </span>
        <Button
          size="sm"
          variant="text"
          onClick={() => navigate({ name: rules ? "dictionary" : "rules" })}>
          {t(rules ? "rules.viewDictionary" : "dictionary.viewRules")}
          <Icon name="chevronRight" size={14} />
        </Button>
      </div>
      {note}
    </section>
  );
}
