import {
  activeDictionary,
  profileChoices,
  profileNameIssue,
  profileProblem,
  profileTitle,
  recordingDictionary,
  sameDictionary,
  writeDictionary,
} from "./dictionary-profiles";
import { zhT } from "./i18n";
import { MockBackend, MOCK_MIC_READY_MS } from "./mock-backend";
import {
  MAX_DICTIONARIES,
  MAX_PROFILE_NAME,
  PERSONAL_DICTIONARY,
  type ProfileAction,
} from "./schema";

const { t } = zhT;
const personal = PERSONAL_DICTIONARY;
const first = { term: "星禾", heard_as: ["星河"], enabled: true };
const second = { ...first, term: "星合" };

function editor(backend: MockBackend) {
  const current = () => backend.peek().dictionary_profiles?.target;
  const apply = (action: ProfileAction) => backend.dictionaryManage(current() ?? null, action);
  return { current, apply };
}

describe("choosing a personal dictionary", () => {
  it("counts whole Unicode characters, rejects control codes and reserves only names in use", () => {
    const backend = new MockBackend({ dictionary: [] });
    const choices = profileChoices(backend.peek());
    expect(choices).toEqual([{ id: personal, name: null, count: 0 }]);
    expect(activeDictionary(backend.peek(), t)).toBe("个人词典");
    expect(profileTitle(undefined, t)).toBe("个人词典");
    for (const bad of ["  ", "医学\n", "A\u007fB", "📝".repeat(MAX_PROFILE_NAME + 1)]) {
      expect(profileNameIssue(bad, choices)).toBe("profile_name");
    }
    expect(profileNameIssue("📝".repeat(MAX_PROFILE_NAME), choices)).toBeUndefined();
    for (const name of ["个人词典", "個人詞典", "PERSONAL", " Personal Dictionary "]) {
      expect(profileNameIssue(name, choices)).toBe("profile_duplicate");
      expect(profileNameIssue(name, choices, personal)).toBeUndefined();
    }
    const named = [{ id: "one", name: "Sales", count: 1 }];
    expect(profileNameIssue("sALES", named)).toBe("profile_duplicate");
    expect(profileNameIssue("sales", named, "one")).toBeUndefined();
    for (const [code, message] of [
      ["profile_stale", "stale"],
      ["profile_missing", "stale"],
      ["profile_duplicate", "duplicateError"],
      ["profile_limit", "limit"],
      ["profile_write", "failed"],
    ] as const)
      expect(profileProblem(new Error(code), t)).toBe(t(`dictionary.profiles.${message}`));
    expect(profileProblem("profile_name", t)).toContain(String(MAX_PROFILE_NAME));
  });

  it("uses legacy entry commands before promotion, then pins writes to a revision", async () => {
    const backend = new MockBackend({ dictionary: [] });
    const { current, apply } = editor(backend);
    await writeDictionary(backend, undefined, { kind: "add", entry: first });
    const id = backend.peek().dictionary[0]?.id;
    if (!id) throw new Error("missing entry");
    await writeDictionary(backend, undefined, {
      kind: "add",
      entry: { ...first, term: "样本", heard_as: [] },
      historyId: null,
    });
    const other = backend.peek().dictionary[1]?.id;
    if (!other) throw new Error("missing second entry");
    await writeDictionary(backend, undefined, { kind: "reorder", ids: [other, id] });
    await writeDictionary(backend, undefined, {
      kind: "update",
      id,
      entry: { ...first, enabled: false },
    });
    await writeDictionary(backend, undefined, { kind: "remove", id: other });
    expect(backend.peek().dictionary).toMatchObject([{ id, enabled: false }]);
    expect(sameDictionary(undefined, undefined)).toBe(true);

    await apply({ kind: "create", name: " Studio " });
    const studio = current();
    if (!studio) throw new Error("no target");
    expect(activeDictionary(backend.peek(), t)).toBe("Studio");
    const before = backend.peek().dictionary_profiles;
    expect(sameDictionary(undefined, before)).toBe(false);
    await expect(
      writeDictionary(backend, undefined, { kind: "add", entry: first }),
    ).rejects.toThrow("profile_stale");
    await writeDictionary(backend, studio, { kind: "add", entry: second, historyId: id });
    expect((await backend.vocabularyPreview("星河")).corrected).toBe("星合");
    await expect(
      backend.dictionaryManage(studio, { kind: "select", id: personal }),
    ).rejects.toThrow("profile_stale");
    await expect(
      backend.dictionaryManage({ ...studio, id: personal }, { kind: "create", name: "other" }),
    ).rejects.toThrow("profile_stale");
    const word = backend.peek().dictionary[0];
    if (!word) throw new Error("missing word");
    expect(word.source).toEqual({ kind: "history", history_id: id });
    await apply({ kind: "add", entry: { term: "新词", heard_as: [], enabled: true } });
    const appended = backend.peek().dictionary[1];
    if (!appended) throw new Error("missing appended word");
    const ids = [appended.id, word.id];
    await apply({ kind: "reorder", ids });
    expect(backend.peek().dictionary.map((e) => e.id)).toEqual(ids);
    await expect(apply({ kind: "reorder", ids: [] })).rejects.toThrow("profile_stale");
    await expect(apply({ kind: "remove", id })).rejects.toThrow("profile_stale");
    await apply({ kind: "update", id: word.id, entry: { ...second, enabled: false } });
    expect((await backend.vocabularyPreview("星河")).corrected).toBe("星河");
    await apply({ kind: "remove", id: word.id });
    expect(backend.peek().dictionary).toMatchObject([{ term: "新词" }]);
    expect(sameDictionary(before, backend.peek().dictionary_profiles)).toBe(true);
    await apply({ kind: "select", id: personal });
    expect(backend.peek().dictionary).toMatchObject([{ id, enabled: false }]);
    expect(sameDictionary(backend.peek().dictionary_profiles, undefined)).toBe(true);
    await apply({ kind: "select", id: studio.id });
    await expect(backend.dictionaryManage(studio, { kind: "remove", id: word.id })).rejects.toThrow(
      "profile_stale",
    );
  });

  it("keeps copies independent, refuses an invalid successor and preserves the last book", async () => {
    const backend = new MockBackend({ dictionary: [] });
    const { apply, current } = editor(backend);
    await expect(apply({ kind: "delete", id: personal, replacement: null })).rejects.toThrow(
      "profile_last",
    );
    await apply({ kind: "create", name: "Meeting" });
    const id = current()?.id ?? "";
    await expect(apply({ kind: "create", name: "MEETING" })).rejects.toThrow("profile_duplicate");
    await expect(apply({ kind: "select", id: "unknown" })).rejects.toThrow("profile_missing");
    await apply({ kind: "add", entry: first });
    const original = backend.peek().dictionary[0]?.id;
    await apply({ kind: "duplicate", id, name: "Meeting 2" });
    const copy = current();
    if (!copy) throw new Error("missing copy");
    expect(backend.peek().dictionary[0]?.id).not.toBe(original);
    await apply({ kind: "select", id: copy.id });
    expect(current()).toEqual(copy);
    await apply({ kind: "rename", id: copy.id, name: " 医学 " });
    expect(activeDictionary(backend.peek(), t)).toBe("医学");
    for (const replacement of [null, copy.id]) {
      await expect(apply({ kind: "delete", id: copy.id, replacement })).rejects.toThrow(
        "profile_replacement",
      );
    }
    await apply({ kind: "delete", id: personal, replacement: null });
    expect(current()?.id).toBe(copy.id);
    await apply({ kind: "delete", id: copy.id, replacement: id });
    expect(current()?.id).toBe(id);
    expect(backend.peek().dictionary[0]?.id).toBe(original);
    for (let i = 1; i < MAX_DICTIONARIES; i++) {
      // Each command requires the revision returned by the previous one.
      // oxlint-disable-next-line no-await-in-loop
      await apply({ kind: "create", name: `Subject ${i}` });
    }
    await expect(apply({ kind: "create", name: "Over limit" })).rejects.toThrow("profile_limit");
  });

  it("shows the dictionary used by a take even across multiple switches, until it ends", async () => {
    vi.useFakeTimers();
    const backend = new MockBackend({ dictionary: [], history: [] });
    const { apply, current } = editor(backend);
    try {
      expect(recordingDictionary(backend.peek(), t)).toBeUndefined();
      await apply({ kind: "create", name: "Before" });
      const id = current()?.id ?? "";
      await backend.invoke("dictation_start");
      vi.advanceTimersByTime(MOCK_MIC_READY_MS + 700);
      await apply({ kind: "rename", id, name: "Work" });
      expect(recordingDictionary(backend.peek(), t)).toBeUndefined();
      await apply({ kind: "create", name: "Next" });
      await apply({ kind: "select", id: personal });
      const state = backend.peek();
      expect(recordingDictionary(state, t)).toBe("Work");
      state.dictation.session += 1;
      expect(recordingDictionary(state, t)).toBeUndefined();
      await apply({ kind: "delete", id, replacement: null });
      expect(recordingDictionary(backend.peek(), t)).toBe(t("dictionary.profiles.previous"));
      await backend.invoke("dictation_cancel");
      expect(recordingDictionary(backend.peek(), t)).toBeUndefined();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

it("regression: an outdated ignore or undo cannot change another dictionary", async () => {
  const backend = new MockBackend({ dictionary: [], history: [] });
  const { apply } = editor(backend);
  const pair = { heard: "维他命", polished: "Voltip" };
  await apply({ kind: "create", name: "Meetings" });
  await expect(backend.vocabularySuggestionsIgnore([pair])).rejects.toThrow("profile_stale");
  await expect(backend.invoke("vocabulary_suggestion_ignore", pair)).rejects.toThrow(
    "profile_stale",
  );
  expect(backend.peek().vocabulary_ignored).toEqual([]);
  const target = backend.peek().dictionary_profiles?.target;
  await backend.invoke("vocabulary_suggestion_ignore", { ...pair, target });
  expect(backend.peek().vocabulary_ignored).toHaveLength(1);
  await apply({ kind: "select", id: personal });
  await expect(
    backend.invoke("vocabulary_suggestion_unignore", { ...pair, target }),
  ).rejects.toThrow("profile_stale");
  expect(backend.peek().vocabulary_ignored).toEqual([]);
  await apply({ kind: "select", id: target?.id ?? "" });
  expect(backend.peek().vocabulary_ignored).toHaveLength(1);
  await backend.invoke("vocabulary_suggestion_unignore", {
    ...pair,
    target: backend.peek().dictionary_profiles?.target,
  });
  expect(backend.peek().vocabulary_ignored).toEqual([]);
});
