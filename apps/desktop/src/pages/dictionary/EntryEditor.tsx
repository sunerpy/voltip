import {
  activeDictionary,
  checkDictionary,
  dictionaryDraftProblem,
  errorText,
  MAX_DICTIONARY_ENTRIES,
  MAX_HEARD_AS,
  MAX_TERM_CHARS,
  PERSONAL_DICTIONARY,
  profileChoices,
  profileProblem,
  profileTitle,
  splitHeardAs,
  validateDictionaryDraft,
  writeDictionary,
  type DictionaryEntry,
  type DictionaryTarget,
} from "@voltip/shared";
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  Input,
  Toggle,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShell } from "../../app/shell-context";
import { BookChoice, BookIcon } from "./BookChoice";
import { useBookEntries } from "./useBookEntries";
import "./entry-editor.css";

interface Props {
  entry: DictionaryEntry | undefined;
  target: DictionaryTarget | undefined;
  close: () => void;
  onSaved: (id?: string) => void;
}

/** When one form is edited, its input replaces it in the draft, at the same position.
 * The text being typed counts immediately, even if Save is pressed before Enter. */
function formsWithInput(forms: string[], text: string, index: number) {
  const next = forms.slice();
  next.splice(index, 0, ...splitHeardAs(text));
  return [...new Set(next)];
}

function sameForms(a: string[], b: string[]) {
  return a.length === b.length && a.every((f, i) => f === b[i]);
}

/** The original single dictionary lacks a revision. Another window can still
 * change or remove this word before we save it. */
function wordChanged(entry: DictionaryEntry, words: DictionaryEntry[]) {
  const latest = words.find((w) => w.id === entry.id);
  return (
    !latest ||
    latest.updated_at_ms !== entry.updated_at_ms ||
    latest.term !== entry.term ||
    latest.enabled !== entry.enabled ||
    !sameForms(latest.heard_as, entry.heard_as)
  );
}

function trap(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "Tab") return;
  const buttons = e.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled, input:enabled, select:enabled, [tabindex="0"]',
  );
  const first = buttons[0],
    last = buttons[buttons.length - 1];
  if ((e.shiftKey && e.target === first) || (!e.shiftKey && e.target === last)) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
}

export function EntryEditor({ entry, target, close, onSaved }: Props) {
  const t = useT();
  const state = useUiState();
  const { backend } = useBackend();
  const shell = useShell();
  const source = target?.id ?? PERSONAL_DICTIONARY;
  const [destination, choose] = useState(source);
  const book = useBookEntries(destination);
  const [term, setTerm] = useState(entry?.term ?? "");
  const [forms, setForms] = useState(entry?.heard_as ?? []);
  const [input, setInput] = useState("");
  const [index, setIndex] = useState<number>();
  const [enabled, setEnabled] = useState(entry?.enabled ?? true);
  const [refusal, setRefusal] = useState<string>();
  const [discard, setDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const selectForm = useRef(false);
  const composing = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const formId = useId();
  const ready = formsWithInput(forms, input, index ?? forms.length);
  const old = entry?.heard_as ?? [];
  const changed =
    term !== (entry?.term ?? "") || enabled !== (entry?.enabled ?? true) || !sameForms(ready, old);
  const title = profileTitle(
    profileChoices(state).find((p) => p.id === destination),
    t,
  );
  const snapshot = state.dictionary_profiles?.target;
  const stale =
    target?.id !== snapshot?.id ||
    target?.revision !== snapshot?.revision ||
    (!target && !!entry && wordChanged(entry, state.dictionary));
  const others = (book.entries ?? []).filter((word) => word.id !== entry?.id);
  const invalid = dictionaryDraftProblem(term, ready, others, t);
  const full = !entry && others.length >= MAX_DICTIONARY_ENTRIES;
  const problem = stale
    ? t("dictionary.profiles.stale")
    : full
      ? t("dictionary.entry.full")
      : (book.error ?? refusal);
  const blocked =
    discard ||
    saving ||
    stale ||
    !book.entries ||
    book.loading ||
    !!book.error ||
    full ||
    !!invalid;

  useLayoutEffect(() => {
    const invoker = document.activeElement;
    return () => {
      if (invoker instanceof HTMLElement && invoker.isConnected)
        invoker.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (discard) content.current?.querySelector<HTMLButtonElement>("[data-continue]")?.focus();
  }, [discard]);
  // Select the new value after React has written the chosen form to the input.
  useLayoutEffect(() => {
    if (!selectForm.current) return;
    selectForm.current = false;
    field.current?.focus();
    field.current?.select();
  });

  const resetError = () => {
    setDiscard(false);
    setRefusal(undefined);
  };
  const cancel = () => {
    if (saving || composing.current) return;
    if (discard) {
      setDiscard(false);
      field.current?.focus();
      return;
    }
    if (changed) setDiscard(true);
    else close();
  };
  const save = async () => {
    if (blocked || composing.current) return;
    setSaving(true);
    try {
      const draft = validateDictionaryDraft({ term, heard_as: ready, enabled });
      // The legacy single-book command reports collisions by event *after* the
      // request resolves. Check only the pairs involving our draft before closing.
      const candidate: DictionaryEntry = {
        ...draft,
        id: entry?.id ?? "",
        source: { kind: "manual" },
        created_at_ms: 0,
        updated_at_ms: 0,
      };
      for (const other of others) {
        try {
          checkDictionary([other, candidate]);
        } catch (error) {
          setRefusal(t("app.error", { message: errorText(error, t) }));
          return;
        }
      }
      if (entry) {
        await writeDictionary(backend, target, { kind: "update", id: entry.id, entry: draft });
      } else if (destination === source) {
        await writeDictionary(backend, target, { kind: "add", entry: draft });
      } else {
        await backend.dictionaryManage(target ?? null, {
          kind: "add_to",
          id: destination,
          entry: draft,
        });
      }
      shell.toast({
        message: entry
          ? t("dictionary.entry.saved", { term: draft.term })
          : t("dictionary.entry.added", { term: draft.term, name: title }),
      });
      onSaved(entry?.id);
    } catch (error) {
      setRefusal(
        String(error).includes("profile_") ? profileProblem(error, t) : errorText(error, t),
      );
    } finally {
      setSaving(false);
    }
  };

  const commit = (next: string[]) => {
    resetError();
    setForms(next);
    setInput("");
    setIndex(undefined);
  };
  const revise = (form: string) => {
    resetError();
    setIndex(ready.indexOf(form));
    setForms(ready.filter((f) => f !== form));
    selectForm.current = true;
    setInput(form);
  };
  const drop = (form: string) => {
    resetError();
    const i = forms.indexOf(form);
    setForms(forms.filter((f) => f !== form));
    if (index !== undefined && i < index) setIndex(index - 1);
    field.current?.focus();
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || composing.current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.currentTarget === field.current && input.trim() && !e.ctrlKey && !e.metaKey)
        commit(ready);
      else void save();
    } else if (
      e.currentTarget === field.current &&
      e.key === "Backspace" &&
      !input &&
      forms.length
    ) {
      e.preventDefault();
      const last = forms.at(-1);
      if (last) revise(last);
    }
  };
  return createPortal(
    <div
      ref={content}
      className="dict-entry-editor"
      data-testid={entry ? "edit-row" : "add-row"}
      onCompositionStartCapture={() => {
        composing.current = true;
      }}
      onCompositionEndCapture={() => {
        composing.current = false;
      }}
      onKeyDown={trap}>
      <Dialog
        open
        scrollBody
        width={456}
        onClose={cancel}
        hint=""
        title={
          <span className="dict-editor-title">
            <span>
              <Icon name={entry ? "edit" : "plus"} size={17} />
            </span>
            {entry ? t("dictionary.entry.editor") : t("dictionary.newEntry")}
            <IconButton
              icon="x"
              label={t("common.close")}
              size={28}
              onClick={cancel}
              disabled={saving}
            />
          </span>
        }
        actions={
          discard ? (
            <>
              <Button
                data-continue=""
                onClick={() => {
                  setDiscard(false);
                  field.current?.focus();
                }}>
                {t("dictionary.entry.continue")}
              </Button>
              <Button variant="danger" onClick={close}>
                {t("dictionary.entry.discard")}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={cancel} disabled={saving}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  void save();
                }}
                loading={saving}
                disabled={blocked}>
                {t("common.save")}
              </Button>
            </>
          )
        }>
        <div className="dict-editor-body">
          {entry ? (
            <div className="dict-editor-book">
              <BookIcon id={source} size={23} />
              <span>{t("dictionary.entry.destination")}</span>
              <strong data-user-text>{activeDictionary(state, t)}</strong>
            </div>
          ) : (
            <div className="dict-editor-destination">
              <span>{t("dictionary.entry.destination")}</span>
              <BookChoice
                value={destination}
                onChange={(id) => {
                  resetError();
                  choose(id);
                }}
                disabled={saving || stale}
              />
            </div>
          )}
          <div className="dict-editor-term">
            <Input
              label={t("dictionary.column.term")}
              data-autofocus=""
              autoComplete="off"
              value={term}
              disabled={saving}
              onKeyDown={keys}
              onChange={(event) => {
                resetError();
                setTerm(event.target.value);
              }}
              error={term ? invalid?.term : undefined}
            />
            <small aria-hidden>
              {Array.from(term.trim()).length} / {MAX_TERM_CHARS}
            </small>
          </div>
          <div className="dict-editor-forms">
            <label htmlFor={formId}>{t("dictionary.column.heard")}</label>
            <small aria-hidden>
              {ready.length} / {MAX_HEARD_AS}
            </small>
          </div>
          <div
            className="dict-entry-tags"
            onClick={(event) => {
              if (event.target === event.currentTarget) field.current?.focus();
            }}>
            {forms.map((form) => (
              <span key={form} className="dict-entry-tag">
                <button
                  type="button"
                  title={form}
                  data-user-text
                  disabled={saving}
                  onClick={() => revise(form)}
                  aria-label={t("dictionary.entry.editForm", { form })}>
                  {form}
                </button>
                <IconButton
                  label={t("dictionary.entry.removeForm", { form })}
                  icon="x"
                  size={24}
                  disabled={saving}
                  onClick={() => drop(form)}
                />
              </span>
            ))}
            <input
              id={formId}
              ref={field}
              value={input}
              disabled={saving}
              aria-invalid={!!invalid?.heard}
              autoComplete="off"
              placeholder={t(
                forms.length ? "dictionary.entry.formHint" : "dictionary.entry.formsHint",
              )}
              onChange={(event) => {
                resetError();
                setInput(event.target.value);
              }}
              onKeyDown={keys}
              onPaste={(event) => {
                const raw = event.clipboardData.getData("text/plain");
                if (!/[·,，、;；\r\n]/.test(raw)) return;
                event.preventDefault();
                const start = event.currentTarget.selectionStart ?? 0;
                const end = event.currentTarget.selectionEnd ?? start;
                commit(
                  formsWithInput(
                    forms,
                    input.slice(0, start) + raw.replaceAll("\r", "\n") + input.slice(end),
                    index ?? forms.length,
                  ),
                );
              }}
            />
          </div>
          {invalid?.heard && <p role="alert">{invalid.heard}</p>}
          <div className="dict-editor-example">
            {ready[0] && term.trim() ? (
              <>
                <span title={ready[0]} data-user-text>
                  {ready[0]}
                </span>
                <Icon name="arrowRight" size={14} />
                <strong title={term.trim()} data-user-text>
                  {term.trim()}
                </strong>
                {forms.length > 0 && <span>{t("dictionary.entry.formEdit")}</span>}
              </>
            ) : (
              !ready.length && <span>{t("dictionary.entry.empty")}</span>
            )}
          </div>
          <div className="dict-editor-toggle">
            <label htmlFor={formId + "-on"}>{t("dictionary.entry.enable")}</label>
            <Toggle
              id={formId + "-on"}
              checked={enabled}
              disabled={saving}
              ariaLabel={t("dictionary.entry.enable")}
              onChange={(v) => {
                resetError();
                setEnabled(v);
              }}
            />
          </div>
          {(discard || problem) && (
            <p role="alert">
              {discard ? t("dictionary.entry.unsaved") : problem}
              {!discard && !stale && book.error && (
                <Button variant="text" size="sm" onClick={book.retry}>
                  {t("common.retry")}
                </Button>
              )}
            </p>
          )}
        </div>
      </Dialog>
    </div>,
    document.body,
  );
}
