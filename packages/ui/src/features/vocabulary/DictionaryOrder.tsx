import {
  profileChoices,
  profileTitle,
  enabledDictionaryIds,
  dictionaryNames,
} from "@voltip/shared";
import { useUiState } from "../../backend/BackendProvider";
import { useT } from "../../i18n/I18nProvider";
import { Checkbox } from "../../components/Checkbox";
import { IconButton } from "../../components/IconButton";
import { Segmented } from "../../components/Segmented";
import { Input } from "../../components/Input";
import { useState, useLayoutEffect, useRef } from "react";

/** A stable cover per dictionary. Its title and a check also identify the selected book. */
export function DictionaryCover({ id, size = 25 }: { id: string; size?: number }) {
  const profiles = profileChoices(useUiState());
  const tone =
    Math.max(
      0,
      profiles.findIndex((p) => p.id === id),
    ) % 6;
  return (
    <span
      aria-hidden
      className="dict-cover"
      data-tone={tone}
      style={{ height: size, width: size * 0.88 }}>
      <svg viewBox="0 0 30 34" width="100%" height="100%" fill="none">
        <path
          d="M7 3H25Q28 3 28 6V30Q28 33 25 33H7A5 5 0 0 1 2 28V8Q2 3 7 3Z"
          fill="currentColor"
        />
        <path d="M6 26H26V31H6C2 31 2 26 6 26Z" fill="white" />
        <path d="M7 29.5H26" stroke="currentColor" strokeOpacity=".35" />
        <path
          d="M7 1H25Q28 1 28 4V27Q28 28 26 28H6Q4 28 2 30V6A5 5 0 0 1 7 1Z"
          fill="var(--cover)"
        />
        <path d="M6.5 2V27" stroke="currentColor" strokeOpacity=".66" />
        <path d="M7.5 2V27" stroke="white" strokeOpacity=".55" />
        <path d="M17 1h6v11l-3-2-3 2Z" fill="white" fillOpacity=".94" />
        <path
          d="M3.5 10V6Q3.5 2.25 7 2.25H25"
          stroke="white"
          strokeOpacity=".46"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

interface OrderProps {
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

/** The order is part of the choice. Reordering only within the checked group keeps
 * unchecked dictionaries out even if an active book is later removed. */
export function DictionaryOrder({ value, onChange, disabled = false }: OrderProps) {
  const state = useUiState(),
    t = useT();
  const [query, setQuery] = useState("");
  const profiles = profileChoices(state);
  const list = [...value, ...profiles.map((p) => p.id).filter((id) => !value.includes(id))];
  const missing = value.some((id) => !profiles.some((p) => p.id === id));
  // At either end the pressed arrow becomes disabled. Keep the user on that
  // dictionary, ready to move it back or save with the scene keyboard shortcut.
  const moving = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const button = moving.current;
    if (!button) return;
    moving.current = null;
    const target = button.disabled
      ? button.parentElement?.querySelector<HTMLButtonElement>("button:enabled")
      : button;
    target?.focus();
    target?.scrollIntoView?.({ block: "nearest" });
  });
  const move = (button: HTMLButtonElement, index: number, offset: number) => {
    const ids = value.slice();
    const id = ids[index];
    if (!id || index + offset < 0 || index + offset >= ids.length) return;
    moving.current = button;
    ids.splice(index, 1);
    ids.splice(index + offset, 0, id);
    onChange(ids);
  };
  const shown = list.filter((id) => {
    const book = profiles.find((p) => p.id === id);
    return !book || profileTitle(book, t).toLowerCase().includes(query.trim().toLowerCase());
  });
  return (
    <div className="dictionary-order">
      <p>{t("dictionary.books.order")}</p>
      {profiles.length > 6 && (
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          size="sm"
          aria-label={t("dictionary.profiles.search")}
          placeholder={t("dictionary.profiles.search")}
        />
      )}
      <div
        role="group"
        aria-label={t("dictionary.books.enabled")}
        className="dictionary-order-list">
        {!shown.length && <p>{t("dictionary.profiles.empty")}</p>}
        {shown.map((id) => {
          const book = profiles.find((p) => p.id === id);
          const title = book ? profileTitle(book, t) : t("dictionary.profiles.previous");
          const index = value.indexOf(id);
          return (
            <div key={id} className="dictionary-order-item" data-included={index !== -1}>
              <label>
                <Checkbox
                  label={title}
                  checked={index !== -1}
                  disabled={disabled}
                  onChange={(next) =>
                    onChange(next ? [...value, id] : value.filter((b) => b !== id))
                  }
                />
                <DictionaryCover id={id} size={22} />
                <span data-user-text title={title}>
                  {title}
                </span>
              </label>
              {index !== -1 ? (
                <>
                  <span className="dictionary-rank">
                    {index === 0 ? t("dictionary.books.primary") : index + 1}
                  </span>
                  <IconButton
                    label={t("dictionary.books.earlier", { name: title })}
                    icon="chevronUp"
                    size={28}
                    disabled={disabled || index === 0 || !!query.trim()}
                    onClick={(event) => move(event.currentTarget, index, -1)}
                  />
                  <IconButton
                    label={t("dictionary.books.later", { name: title })}
                    icon="chevronDown"
                    size={28}
                    disabled={disabled || index === value.length - 1 || !!query.trim()}
                    onClick={(event) => move(event.currentTarget, index, 1)}
                  />
                </>
              ) : (
                <small>{t("dictionary.books.count", { n: book?.count ?? 0 })}</small>
              )}
            </div>
          );
        })}
      </div>
      {(missing || !value.length) && (
        <p role="alert">{t(missing ? "dictionary.books.missing" : "dictionary.books.selectOne")}</p>
      )}
    </div>
  );
}

/** Only desktop app matching displays the control. Unrelated edits on mobile retain the ids. */
export function SceneDictionaries({
  value,
  onChange,
}: {
  value?: string[];
  onChange: (ids?: string[]) => void;
}) {
  const state = useUiState(),
    t = useT(),
    defaults = enabledDictionaryIds(state);
  return (
    <fieldset className="scene-dictionaries">
      <legend>{t("dictionary.books.scene")}</legend>
      <Segmented
        size="sm"
        value={value === undefined ? "follow" : "custom"}
        label={t("dictionary.books.scene")}
        options={[
          { value: "follow", label: t("dictionary.books.follow") },
          { value: "custom", label: t("dictionary.books.custom") },
        ]}
        onChange={(mode) => {
          if (mode === "follow") onChange();
          else if (value === undefined) onChange(defaults);
        }}
      />
      {value === undefined ? (
        <p data-user-text>{dictionaryNames(state, defaults, t)}</p>
      ) : (
        <>
          <p>{t("dictionary.books.override")}</p>
          <DictionaryOrder value={value} onChange={onChange} />
        </>
      )}
    </fieldset>
  );
}
