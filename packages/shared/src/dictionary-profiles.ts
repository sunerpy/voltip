import type { Backend } from "./backend";
import type { TFunction } from "./i18n";
import {
  PERSONAL_DICTIONARY,
  MAX_PROFILE_NAME,
  type DictionaryCatalog,
  type DictionaryProfile,
  type DictionaryTarget,
  type WordAction,
  type UiState,
} from "./schema";

/** Before the first change, present the existing dictionary without rewriting it. */
export function profileChoices(
  state: Pick<UiState, "dictionary" | "dictionary_profiles">,
): DictionaryProfile[] {
  return (
    state.dictionary_profiles?.profiles ?? [
      { id: PERSONAL_DICTIONARY, name: null, count: state.dictionary.length },
    ]
  );
}

export function profileTitle(profile: DictionaryProfile | undefined, t: TFunction): string {
  return profile?.name ?? t("dictionary.profiles.personal");
}

export function activeDictionary(
  state: Pick<UiState, "dictionary" | "dictionary_profiles">,
  t: TFunction,
): string {
  const id = state.dictionary_profiles?.target.id ?? PERSONAL_DICTIONARY;
  return profileTitle(
    profileChoices(state).find((p) => p.id === id),
    t,
  );
}

export function recordingDictionary(state: UiState, t: TFunction): string | undefined {
  const live = state.dictionary_profiles?.recording;
  const { phase, session } = state.dictation;
  if (
    !live ||
    live.session !== session ||
    (live.id === state.dictionary_profiles?.target.id &&
      (live.additional_ids ?? []).join() ===
        (state.dictionary_profiles?.additional_ids ?? []).join()) ||
    phase.phase === "idle" ||
    phase.phase === "done" ||
    phase.phase === "failed" ||
    phase.phase === "cancelled" ||
    phase.phase === "answered" ||
    phase.phase === "replied"
  )
    return undefined;
  return dictionaryNames(state, [live.id, ...(live.additional_ids ?? [])], t);
}

/** Validate a name before asking the core. Selection and entry conflicts are still checked at commit. */
export function profileNameIssue(
  name: string,
  profiles: DictionaryProfile[],
  except?: string,
): "profile_name" | "profile_duplicate" | undefined {
  const value = name.trim();
  if (
    !value ||
    Array.from(value).length > MAX_PROFILE_NAME ||
    Array.from(name).some((c) => {
      const n = c.codePointAt(0) ?? 0;
      return n < 32 || (n >= 127 && n <= 159);
    })
  )
    return "profile_name";
  const key = value.toLowerCase();
  if (
    profiles.some(
      (p) =>
        p.id !== except &&
        (p.name === null
          ? ["个人词典", "個人詞典", "personal", "personal dictionary"].includes(key)
          : p.name.toLowerCase() === key),
    )
  )
    return "profile_duplicate";
  return undefined;
}

export function profileProblem(error: unknown, t: TFunction): string {
  const message = String(error);
  if (message.includes("profile_read")) return t("dictionary.profiles.unreadable");
  if (message.includes("profile_stale") || message.includes("profile_missing"))
    return t("dictionary.profiles.stale");
  if (message.includes("profile_name"))
    return t("dictionary.profiles.nameError", { max: MAX_PROFILE_NAME });
  if (message.includes("profile_duplicate")) return t("dictionary.profiles.duplicateError");
  if (message.includes("profile_limit")) return t("dictionary.profiles.limit");
  return t("dictionary.profiles.failed");
}

/** Current UI writes always address the displayed snapshot. The lone legacy list still accepts
 *  the original commands; the core rejects them once the installation has switched to profiles. */
export async function writeDictionary(
  backend: Backend,
  target: DictionaryTarget | undefined,
  action: WordAction,
): Promise<void> {
  if (target) return backend.dictionaryManage(target, action);
  switch (action.kind) {
    case "add":
      return backend.invoke("dictionary_add", {
        entry: action.entry,
        ...(action.historyId === undefined ? {} : { historyId: action.historyId }),
      });
    case "update":
      return backend.invoke("dictionary_update", { id: action.id, entry: action.entry });
    case "remove":
      return backend.invoke("dictionary_remove", { id: action.id });
    case "reorder":
      return backend.invoke("dictionary_reorder", { ids: action.ids });
  }
}

/** A notice may outlive the profile it refers to. Never undo an addition in a different book. */
export function sameDictionary(
  before: DictionaryCatalog | undefined,
  after: DictionaryCatalog | undefined,
): boolean {
  return (before?.target.id ?? PERSONAL_DICTIONARY) === (after?.target.id ?? PERSONAL_DICTIONARY);
}

/** The active profile is both the editable book and first in the default dictation order. */
export function enabledDictionaryIds(state: Pick<UiState, "dictionary_profiles">): string[] {
  const library = state.dictionary_profiles;
  return library ? [library.target.id, ...(library.additional_ids ?? [])] : [PERSONAL_DICTIONARY];
}

export function dictionaryNames(
  state: Pick<UiState, "dictionary" | "dictionary_profiles">,
  ids: readonly string[],
  t: TFunction,
): string {
  const choices = profileChoices(state);
  return ids
    .map((id) => {
      const book = choices.find((p) => p.id === id);
      return book ? profileTitle(book, t) : t("dictionary.profiles.previous");
    })
    .join(" · ");
}
