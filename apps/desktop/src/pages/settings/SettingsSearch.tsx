import { type SettingEntry, type SettingHit, searchSettings } from "@voltip/shared";
import { Icon, IconButton, Input, useI18n, useUiState } from "@voltip/ui";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useState } from "react";

const FIELD_ID = "vt-settings-search";
const RESULTS_ID = "vt-settings-results";
const optionId = (entry: SettingEntry) => `vt-setting-${entry.id}`;

export function focusSettingsSearch(): void {
  document.getElementById(FIELD_ID)?.focus();
}

export interface SettingsSearch {
  query: string;
  /** Something is typed: the results take the group's place. */
  searching: boolean;
  hits: SettingHit[];
  /** The hit Enter opens. */
  cursor: number;
  setQuery: (query: string) => void;
  setCursor: (cursor: number) => void;
  clear: () => void;
}

/** The settings' search (docs/frontend.md §4): what is typed, what it finds in the settings
 *  catalogue, and the hit the keyboard is on. */
export function useSettingsSearch(): SettingsSearch {
  const i18n = useI18n();
  const state = useUiState();
  const [query, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const searching = query.trim().length > 0;
  const hits = useMemo(
    () => (searching ? searchSettings(query, { platform: "desktop", state, i18n }) : []),
    [searching, query, state, i18n],
  );
  const setQuery = useCallback((next: string) => {
    setText(next);
    setCursor(0);
  }, []);
  const clear = useCallback(() => {
    setQuery("");
  }, [setQuery]);
  return {
    query,
    searching,
    hits,
    cursor: Math.min(cursor, Math.max(0, hits.length - 1)),
    setQuery,
    setCursor,
    clear,
  };
}

/** The field over the groups. The focus stays in it: ↑/↓ move through the results, Enter opens
 *  one; Esc is the panel's (it clears the search first, then closes). */
export function SettingsSearchField({
  search,
  disabled,
  onOpen,
  onLeave,
}: {
  search: SettingsSearch;
  disabled?: boolean;
  onOpen: (hit: SettingHit) => void;
  /** ↓ with nothing typed: to the groups below. */
  onLeave: () => void;
}) {
  const { t } = useI18n();
  const { query, searching, hits, cursor } = search;
  const current = hits[cursor];
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // An input method still composing keeps its arrows and its Enter.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!searching) {
        if (e.key === "ArrowDown") onLeave();
      } else if (hits.length > 0)
        search.setCursor((cursor + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current !== undefined) onOpen(current);
    }
  };
  return (
    <Input
      id={FIELD_ID}
      disabled={disabled}
      size="sm"
      icon="search"
      role="combobox"
      aria-label={t("settingsSearch.placeholder")}
      aria-expanded={searching}
      aria-controls={searching ? RESULTS_ID : undefined}
      aria-autocomplete="list"
      aria-activedescendant={current === undefined ? undefined : optionId(current.entry)}
      placeholder={t("settingsSearch.placeholder")}
      data-testid="settings-search"
      value={query}
      onChange={(e) => {
        search.setQuery(e.target.value);
      }}
      onKeyDown={onKeyDown}
      trailing={
        query.length > 0 ? (
          <IconButton
            icon="x"
            label={t("settingsSearch.clear")}
            onClick={() => {
              search.clear();
              focusSettingsSearch();
            }}
          />
        ) : undefined
      }
    />
  );
}

/** What the search found: each setting's name, where it is, and its value now. */
export function SettingsSearchResults({
  search,
  onOpen,
}: {
  search: SettingsSearch;
  onOpen: (hit: SettingHit) => void;
}) {
  const { t } = useI18n();
  const { query, hits, cursor } = search;
  const current = hits[cursor];
  const currentId = current === undefined ? undefined : optionId(current.entry);
  useEffect(() => {
    if (currentId === undefined) return;
    document.getElementById(currentId)?.scrollIntoView?.({ block: "nearest" });
  }, [currentId]);
  if (hits.length === 0) {
    return (
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center"
        data-testid="settings-search-empty">
        <span className="max-w-full truncate text-body text-fg">
          {t("settingsSearch.empty", { query: query.trim() })}
        </span>
        <span className="text-aux text-fg-muted">{t("settingsSearch.emptyHint")}</span>
      </div>
    );
  }
  return (
    <>
      <ul
        id={RESULTS_ID}
        role="listbox"
        aria-label={t("settingsSearch.results")}
        className="min-h-0 flex-1 overflow-auto px-3 pb-3"
        data-testid="settings-search-results">
        {hits.map((hit, i) => {
          const active = i === cursor;
          return (
            <li
              key={hit.entry.id}
              id={optionId(hit.entry)}
              role="option"
              aria-selected={active}
              data-setting-id={hit.entry.id}
              onMouseMove={() => {
                if (!active) search.setCursor(i);
              }}
              // The focus stays in the field.
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => {
                onOpen(hit);
              }}
              className={`flex min-h-[52px] cursor-pointer items-center gap-4 rounded-control px-3 py-2 ${
                active ? "bg-accent-soft" : ""
              }`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-fg">{hit.label}</span>
                <span className="mt-0.5 block truncate text-aux text-fg-muted">{hit.location}</span>
              </span>
              {hit.value !== undefined && (
                <span className="max-w-[45%] shrink-0 truncate text-aux text-fg-muted">
                  {hit.value}
                </span>
              )}
              <Icon name="chevronRight" size={15} className="shrink-0 text-fg-subtle" />
            </li>
          );
        })}
      </ul>
      <div className="tabular-nums shrink-0 border-t border-border px-6 py-2 text-caption text-fg-subtle">
        {t("settingsSearch.footer")}
      </div>
    </>
  );
}
