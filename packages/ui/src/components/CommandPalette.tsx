import type { ThemeId } from "@voltip/shared";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { Icon, type IconName } from "./Icon";
import { Keycap, Keycaps } from "./Keycap";

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  /** Where the item is, muted after the label (`说话 › 麦克风与录音`). */
  detail?: string;
  icon?: IconName;
  /** A theme's own colours in the icon's place. */
  swatch?: ThemeId;
  /** Other words it answers to; never shown. */
  keywords?: string;
  /** Keyboard shortcut rendered as keycaps, e.g. `Ctrl Alt Space`; a list when a key's name has a
   *  space in it (`["右 Alt"]`). */
  keys?: string | readonly string[];
  /** Another shortcut that does the same, named after the caps of the first. */
  otherKeys?: readonly string[];
  /** Hint on the right when there is no shortcut (`当前`, `系统：明亮`). */
  hint?: string;
  disabled?: boolean;
  disabledHint?: string;
  /** The choices it stands for: it opens them in place instead of running. A word typed outside
   *  finds each of them too. */
  children?: readonly CommandItem[];
  /** Its label outside the list it belongs to (`主题 › 暗黑`). */
  path?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  items: readonly CommandItem[];
  /** More items for what is typed, already matched against it (the settings a word stands for);
   *  they follow `items`. Not asked while the query is blank. */
  search?: (query: string) => readonly CommandItem[];
  /** The same from a source that takes a moment (the history), after everything else; asked once
   *  the typing pauses. */
  searchLater?: (query: string) => Promise<readonly CommandItem[]>;
  onClose: () => void;
  /** Called as the highlighted item changes (theme preview). */
  onHighlight?: (item: CommandItem | undefined) => void;
  placeholder?: string;
}

/** The items `query` names. One with a list of its own answers for itself, and each of its choices
 *  for its own name, so that the word for all of them does not spread them out. */
export function filterCommands(items: readonly CommandItem[], query: string): CommandItem[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...items];
  const says = (...words: (string | undefined)[]) =>
    words
      .filter((word) => word !== undefined)
      .join(" ")
      .toLowerCase()
      .includes(q);
  return items.flatMap((item) => [
    ...(says(item.group, item.label, item.hint, item.keywords) ? [item] : []),
    ...(item.children ?? [])
      .filter((child) => says(child.label, child.hint, child.keywords))
      .map((child) => ({ ...child, group: item.group, label: child.path ?? child.label })),
  ]);
}

/** How long the typing pauses before a slower search is asked. */
const LATER_MS = 150;

/** What `search` finds for `query`, once it has; what the word before found stands until then.
 *  `waiting` while an answer is due. */
function useLater(
  query: string,
  search: CommandPaletteProps["searchLater"],
): { items: readonly CommandItem[]; waiting: boolean } {
  const word = query.trim();
  const [found, setFound] = useState<{ word: string; items: readonly CommandItem[] }>({
    word: "",
    items: [],
  });
  useEffect(() => {
    if (search === undefined || word === "") return undefined;
    let asked = true;
    const timer = setTimeout(() => {
      search(word).then(
        (items) => {
          if (asked) setFound({ word, items });
        },
        () => {
          if (asked) setFound({ word, items: [] });
        },
      );
    }, LATER_MS);
    return () => {
      asked = false;
      clearTimeout(timer);
    };
  }, [word, search]);
  if (search === undefined || word === "") return { items: [], waiting: false };
  return { items: found.items, waiting: found.word !== word };
}

/** A theme's canvas and its accent. */
function Swatch({ theme }: { theme: ThemeId }) {
  return (
    <span
      aria-hidden
      data-theme={theme}
      className="app-canvas grid size-[18px] shrink-0 place-items-center rounded-full border border-border-strong [background-attachment:scroll]">
      <span className="size-2 rounded-full bg-accent" />
    </span>
  );
}

function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const q = query.trim();
  if (q.length === 0) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="underline decoration-fg decoration-1 underline-offset-2">
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
}

/** Ctrl K palette: 560 wide, grouped items, ↑↓ Enter Tab Esc, 28 % scrim. An item may hold a list
 *  of its own (the themes), which opens in its place; Esc or an empty Backspace leads back.
 *  Remounts on open so query and cursor start fresh every time. */
export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <PaletteBody {...props} />;
}

function PaletteBody({
  items,
  search,
  searchLater,
  onClose,
  onHighlight,
  placeholder,
}: CommandPaletteProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  // The item whose own list is open.
  const [insideId, setInsideId] = useState<string | undefined>(undefined);
  const inside = items.find((item) => item.id === insideId);
  const inputRef = useRef<HTMLInputElement>(null);
  const { items: later, waiting } = useLater(query, inside === undefined ? searchLater : undefined);
  const results = useMemo(() => {
    const choices = items.find((item) => item.id === insideId)?.children;
    if (choices !== undefined) return filterCommands(choices, query);
    return [
      ...filterCommands(items, query),
      ...(query.trim().length === 0 ? [] : (search?.(query) ?? [])),
      ...later,
    ];
  }, [insideId, items, search, query, later]);
  const groups = useMemo(() => {
    const order: string[] = [];
    for (const r of results) if (!order.includes(r.group)) order.push(r.group);
    return order;
  }, [results]);
  const current = results[Math.min(cursor, Math.max(0, results.length - 1))];

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    onHighlight?.(current);
  }, [current, onHighlight]);

  const move = (delta: number) => {
    if (results.length === 0) return;
    setCursor((c) => (c + delta + results.length) % results.length);
  };
  const jumpGroup = () => {
    if (!current) return;
    const idx = groups.indexOf(current.group);
    const nextGroup = groups[(idx + 1) % groups.length];
    const nextIndex = results.findIndex((r) => r.group === nextGroup);
    if (nextIndex >= 0) setCursor(nextIndex);
  };
  const run = (item: CommandItem | undefined) => {
    if (!item || item.disabled) return;
    if (item.children !== undefined) {
      setInsideId(item.id);
      setQuery("");
      setCursor(0);
      inputRef.current?.focus();
      return;
    }
    item.run();
    onClose();
  };
  const leave = () => {
    setCursor(inside === undefined ? 0 : Math.max(0, items.indexOf(inside)));
    setInsideId(undefined);
    setQuery("");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-24 scrim"
      onClick={onClose}
      data-testid="palette-scrim">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("ui.palette.label")}
        onClick={(e) => {
          e.stopPropagation();
        }}
        className="flex w-[560px] max-h-[424px] flex-col overflow-hidden rounded-float border border-raised-edge bg-raised shadow-pop glass-blur"
        onKeyDown={(e) => {
          // An input method still composing keeps its arrows, its Enter and its Esc.
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            move(1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            move(-1);
          } else if (e.key === "Tab") {
            e.preventDefault();
            jumpGroup();
          } else if (e.key === "Enter") {
            e.preventDefault();
            run(current);
          } else if (e.key === "Escape") {
            e.preventDefault();
            if (inside === undefined) onClose();
            else leave();
          } else if (e.key === "Backspace" && inside !== undefined && query === "") {
            e.preventDefault();
            leave();
          }
        }}>
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
          {inside === undefined ? (
            <Icon name="search" size={16} className="text-fg-subtle" />
          ) : (
            <button
              type="button"
              tabIndex={-1}
              title={t("ui.palette.back")}
              aria-label={`${t("ui.palette.back")} · ${inside.label}`}
              data-testid="palette-inside"
              onClick={() => {
                leave();
                inputRef.current?.focus();
              }}
              className="-ml-1 inline-flex h-control-sm shrink-0 items-center gap-1 rounded-control bg-accent-soft pr-2.5 pl-1.5 text-control font-medium text-accent-text">
              <Icon name="chevronLeft" size={14} />
              {inside.label.replace(/…$/, "")}
            </button>
          )}
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="vt-palette-list"
            aria-activedescendant={current ? `vt-cmd-${current.id}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            placeholder={
              inside === undefined
                ? (placeholder ?? t("ui.palette.placeholder"))
                : t("ui.palette.placeholderInside")
            }
            className="min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-fg-subtle"
          />
          <Keycap size="sm">Esc</Keycap>
        </div>
        <ul id="vt-palette-list" role="listbox" className="flex-1 overflow-y-auto py-1">
          {results.length === 0 && !waiting && (
            <li className="flex flex-col items-center gap-1 py-10 text-center">
              <span className="text-body text-fg-subtle">{t("ui.palette.noMatch")}</span>
              <span className="text-caption text-fg-subtle">{t("ui.palette.tryHint")}</span>
            </li>
          )}
          {groups.map((g) => (
            <li key={g} role="group" aria-label={g}>
              <div aria-hidden className="eyebrow px-4 pt-2 pb-1 text-caption">
                {g}
              </div>
              <ul role="none">
                {results
                  .filter((r) => r.group === g)
                  .map((item) => {
                    const active = item.id === current?.id;
                    return (
                      <li
                        key={item.id}
                        id={`vt-cmd-${item.id}`}
                        role="option"
                        aria-selected={active}
                        aria-disabled={item.disabled || undefined}
                        onMouseEnter={() => {
                          setCursor(results.indexOf(item));
                        }}
                        onClick={() => {
                          run(item);
                        }}
                        className={cx(
                          "mx-2 flex h-10 cursor-pointer items-center gap-3 rounded-control px-2 text-body",
                          active && "row-selected",
                          item.disabled ? "cursor-not-allowed text-fg-subtle" : "text-fg",
                        )}>
                        {item.swatch !== undefined ? (
                          <Swatch theme={item.swatch} />
                        ) : (
                          item.icon && (
                            <Icon
                              name={item.icon}
                              size={16}
                              className={cx(
                                "shrink-0",
                                active ? "text-accent-text" : "text-fg-muted",
                              )}
                            />
                          )
                        )}
                        {/* One line; cut with an ellipsis only when the palette is too narrow,
                            the whole label on hover. */}
                        <span className="min-w-0 flex-1 truncate" title={item.label}>
                          <Highlight text={item.label} query={query} />
                          {item.detail !== undefined && (
                            <span className="ml-2 text-caption text-fg-subtle">{item.detail}</span>
                          )}
                        </span>
                        {item.disabled && item.disabledHint ? (
                          <span className="shrink-0 text-caption whitespace-nowrap text-fg-subtle">
                            {item.disabledHint}
                          </span>
                        ) : item.keys ? (
                          <span className="flex shrink-0 items-center gap-2">
                            <Keycaps keys={item.keys} size="sm" />
                            {item.otherKeys !== undefined && (
                              <span
                                className="text-caption whitespace-nowrap text-fg-subtle"
                                data-testid="palette-other-keys">
                                {t("ui.palette.otherKeys", { keys: item.otherKeys.join(" ") })}
                              </span>
                            )}
                          </span>
                        ) : item.hint ? (
                          <span className="max-w-[45%] shrink-0 truncate text-caption tabular-nums text-fg-muted">
                            {item.hint}
                          </span>
                        ) : null}
                        {item.children !== undefined && (
                          <Icon
                            name="chevronRight"
                            size={14}
                            className="-ml-1 shrink-0 text-fg-subtle"
                          />
                        )}
                      </li>
                    );
                  })}
              </ul>
            </li>
          ))}
        </ul>
        <div className="flex h-8 shrink-0 items-center justify-between border-t border-border px-4 text-caption text-fg-subtle">
          <span>{t(inside === undefined ? "ui.palette.footer" : "ui.palette.footerInside")}</span>
          <span>{t("ui.palette.results", { n: results.length })}</span>
        </div>
      </div>
    </div>
  );
}
