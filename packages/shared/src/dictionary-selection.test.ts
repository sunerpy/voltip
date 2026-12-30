import {
  MockBackend,
  sampleHistory,
  MOCK_MIC_READY_MS,
  MOCK_ASR_MS,
  MOCK_REFINE_MS,
  MOCK_DICTATION_DWELL_MS,
} from "./mock-backend";
import {
  PERSONAL_DICTIONARY,
  sceneOverridesSchema,
  type DictionaryTarget,
  type ProfileAction,
} from "./schema";

const p = PERSONAL_DICTIONARY;
const first = { term: "星禾", heard_as: ["星河"], enabled: true };
const other = { term: "星合", heard_as: ["星河", "星和"], enabled: true };
function setup() {
  const sample = sampleHistory(Date.now())[0];
  if (!sample) throw Error("missing sample take");
  const b = new MockBackend({ dictionary: [], history: [{ ...sample, id: p }] });
  const snapshot = () => b.peek().dictionary_profiles;
  const write = (action: ProfileAction) => b.dictionaryManage(snapshot()?.target ?? null, action);
  const target = (id: string): DictionaryTarget => ({
    id,
    revision: snapshot()?.target.revision ?? "",
  });
  const create = async (name: string) => {
    await write({ kind: "create_inactive", name });
    const profile = snapshot()?.profiles.find((book) => book.name === name);
    if (!profile) throw Error("destination not created");
    return profile.id;
  };
  return { b, write, create, target, snapshot };
}

describe("desktop dictionary selections", () => {
  it("regression: the reviewed learning panel can append to another book without making it the next dictation's glossary", async () => {
    const { b, write, target, create, snapshot } = setup();
    const id = await create("Work");
    expect(snapshot()?.target.id).toBe(p);
    const stale = target(id);
    await write({ kind: "add_to", id, entry: other });
    expect(b.peek().dictionary).toEqual([]);
    expect((await b.dictionaryEntries(target(id)))[0]?.term).toBe("星合");
    await expect(b.dictionaryEntries(stale)).rejects.toThrow("profile_stale");
    await expect(b.dictionaryEntries(target("gone"))).rejects.toThrow("profile_missing");
    const pick = { heard: "微提", polished: "Voltip", history_id: p };
    const args = { heard: pick.heard, polished: pick.polished, historyId: p };
    expect(await b.vocabularySuggestionAccept({ ...args, destination: stale })).toEqual({
      kind: "refused",
      refusal: { kind: "failed", message: "profile_stale" },
    });
    const a = await b.vocabularySuggestionAccept({ ...args, destination: target(id) });
    if (a.kind !== "accepted") throw Error("expected success");
    expect(snapshot()?.profiles[1]?.count).toBe(2);
    const one = await b.vocabularySuggestionsAccept(
      [pick, { heard: "朗格", polished: "Lang", history_id: p }],
      target(id),
    );
    expect(one.items.map((x) => x.kind)).toEqual(["refused", "accepted"]);
    expect(snapshot()?.profiles[1]?.count).toBe(3);
    expect(b.peek().dictionary).toEqual([]);
    if (!one.undo) throw Error("expected an undo");
    expect(await b.vocabularySuggestionsUndo(one.undo)).toEqual({ kind: "undone" });
    expect(await b.vocabularySuggestionUndo(a.undo.id)).toEqual({ kind: "undone" });
    expect((await b.dictionaryEntries(target(id))).map((e) => e.term)).toEqual(["星合"]);
    expect(snapshot()?.target.id).toBe(p);
  });
  it("regression: the inline delete restores the original id, order and enabled state exactly once", async () => {
    const { b, write } = setup();
    await write({ kind: "add", entry: { ...first, enabled: false } });
    await write({ kind: "add", entry: { term: "下一条", heard_as: [], enabled: true } });
    const entries = b.peek().dictionary;
    const id = entries[0]?.id;
    if (!id) throw Error("missing entry");
    await write({ kind: "remove", id });
    await write({ kind: "restore", id });
    expect(b.peek().dictionary).toEqual(entries);
    await expect(write({ kind: "restore", id })).rejects.toThrow("profile_stale");
  });
  it("regression: the default list combines enabled books in order, switches the primary and drops removed profiles", async () => {
    const { b, write, create, snapshot } = setup();
    await write({ kind: "add", entry: first });
    const id = await create("团队");
    await write({ kind: "add_to", id, entry: other });
    await write({ kind: "set_enabled", ids: [p, id] });
    expect(snapshot()?.additional_ids).toEqual([id]);
    expect((await b.vocabularyPreview("星河和星和")).corrected).toBe("星禾和星合");
    expect(b.peek().dictionary).toHaveLength(1);
    for (const ids of [[], [p, p], [p, "gone"]]) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(write({ kind: "set_enabled", ids })).rejects.toThrow(/profile_(id|missing)/);
    }
    await write({ kind: "select", id });
    expect(snapshot()?.additional_ids).toEqual([p]);
    expect((await b.vocabularyPreview("星河")).corrected).toBe("星合");
    await write({ kind: "delete", id: p, replacement: null });
    expect(snapshot()?.additional_ids ?? []).toEqual([]);
  });
  it("regression: scene overrides preserve a custom list and reject duplicate or oversized lists", () => {
    const ids = [p, "9c92967a-a2d7-43a7-a8d8-a462c2a09a08"];
    expect(sceneOverridesSchema.parse({ dictionary_ids: ids })).toEqual({ dictionary_ids: ids });
    expect(sceneOverridesSchema.safeParse({ dictionary_ids: [p, p] }).success).toBe(false);
    expect(
      sceneOverridesSchema.safeParse({
        dictionary_ids: Array.from({ length: 33 }, (_, i) => String(i)),
      }).success,
    ).toBe(false);
    expect(sceneOverridesSchema.parse({})).toEqual({});
  });

  it("regression: only terms hit by this trial, including entries outside the visible book, are returned", async () => {
    const { b, write, create, snapshot } = setup();
    await write({ kind: "add", entry: first });
    const id = await create("项目");
    await write({ kind: "add_to", id, entry: other });
    const prev = snapshot()?.target;
    const custom = await b.vocabularyPreview("星河", undefined, [id, p]);
    expect(custom.corrected).toBe("星合");
    expect(Object.values(custom.correction_terms ?? {})).toEqual(["星合"]);
    expect((await b.vocabularyPreview("星河")).corrected).toBe("星禾");
    expect(snapshot()?.target).toEqual(prev);
    b.destroy();
  });

  it("regression: foreground app selects the recording group, kept across default changes until the next take", async () => {
    vi.useFakeTimers();
    const { b, write, create, snapshot } = setup();
    try {
      const word = (term: string) => ({ term, heard_as: ["helper"], enabled: true });
      await write({ kind: "add", entry: word("通用词") });
      const id = await create("研发");
      const spare = await create("文档");
      await write({ kind: "add_to", id, entry: word("项目词") });
      await b.invoke("scenes_add", {
        scene: {
          name: "工作",
          enabled: true,
          match: { apps: ["sample"], title_contains: [] },
          overrides: { refine_enabled: false, dictionary_ids: [id, p] },
        },
      });
      b.setForegroundApp({ id: "sample.exe", name: "Sample" });
      await b.invoke("dictation_start");
      expect(b.peek().dictation.context?.scene?.name).toBe("工作");
      expect(snapshot()?.recording).toMatchObject({ id, additional_ids: [p] });
      await write({ kind: "set_enabled", ids: [p, spare] });
      expect(snapshot()?.recording).toMatchObject({ id, additional_ids: [p] });
      b.setForegroundApp({ id: "other", name: "Other" });
      const finish = async () => {
        vi.advanceTimersByTime(MOCK_MIC_READY_MS + 1000);
        await b.invoke("dictation_stop");
        vi.advanceTimersByTime(MOCK_ASR_MS);
        vi.advanceTimersByTime(MOCK_REFINE_MS);
        await vi.waitFor(() => expect(b.peek().dictation.phase.phase).toBe("done"));
        const entry = b.peek().history_recent[0];
        vi.advanceTimersByTime(MOCK_DICTATION_DWELL_MS);
        return entry;
      };
      expect(await finish()).toMatchObject({
        dictionary_id: id,
        text: expect.stringContaining("项目词"),
      });
      await b.invoke("dictation_start");
      await write({ kind: "set_enabled", ids: [id] });
      expect(snapshot()?.recording).toMatchObject({ id: p, additional_ids: [spare] });
      const entry = await finish();
      expect(entry?.dictionary_id).toBe(p);
      expect(entry?.vocabulary?.corrections?.length).toBe(1);
    } finally {
      b.destroy();
      vi.useRealTimers();
    }
  });
});

it("regression: a history detail resolves only its own fired ids across dictionaries in one revision", async () => {
  const { b, create, target, write } = setup();
  await write({ kind: "add", entry: first });
  const id = await create("Work");
  await write({ kind: "add_to", id, entry: other });
  const active = target(p);
  const made = (await b.dictionaryEntries(target(id)))[0];
  if (!made) throw Error("missing entry");
  expect(await b.dictionaryEntries(active, [made.id, "missing", made.id])).toEqual([made]);
  expect(await b.dictionaryEntries(active, [])).toEqual([]);
  await expect(b.dictionaryEntries(target(id), [made.id])).rejects.toThrow("profile_stale");
  await write({ kind: "rename", id, name: "Dev" });
  await expect(b.dictionaryEntries(active, [made.id])).rejects.toThrow("profile_stale");
  b.destroy();
});

/** A title is only available at capture time. No window text belongs in the retained take. */
async function projectTake() {
  const ctx = setup();
  const { b, write, create } = ctx;
  const id = await create("专用");
  const word = (term: string) => ({ term, heard_as: ["helper"], enabled: true });
  await write({ kind: "add", entry: word("通用词") });
  await write({ kind: "add_to", id, entry: word("场景词") });
  await b.invoke("scenes_add", {
    scene: {
      name: "专栏",
      enabled: true,
      match: { apps: ["sample"], title_contains: ["Review"] },
      overrides: { refine_enabled: false, dictionary_ids: [id] },
    },
  });
  b.setForegroundApp({ id: "sample.exe", name: "Sample", title: "Review" });
  await b.invoke("dictation_start");
  vi.advanceTimersByTime(MOCK_MIC_READY_MS + 1000);
  await b.invoke("dictation_stop");
  await vi.waitFor(() => expect(b.peek().dictation.phase.phase).toBe("done"));
  const entry = b.peek().history_recent[0];
  const audio = b.peek().audio_cache.recordings[0];
  if (!entry || !audio) throw Error("test expected a cached take");
  expect(entry.dictionary_id).toBe(id);
  expect(entry.text).toContain("场景词");
  expect(audio.app).not.toHaveProperty("title");
  vi.advanceTimersByTime(MOCK_DICTATION_DWELL_MS);
  return { ...ctx, id, entry, audio };
}

describe("learning and retained takes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("regression: a learned pair goes into the foreground scene's dictionary with its own revision and undo", async () => {
    const { b, id, entry, write, target, snapshot } = await projectTake();
    try {
      const pair = { history_id: entry.id, heard: "Quinn for", polished: "Qwen 4" };
      const show = (n: number) =>
        b.showLearnNotice({
          id: n,
          outcome: { kind: "learned", pairs: [pair], safe: true },
          shown: true,
        });
      show(4);
      await b.invoke("learn_notice_accept", { id: 4 });
      await vi.waitFor(() =>
        expect(b.peek().learn_notice?.accepted).toMatchObject({ added: 1, refused: 0 }),
      );
      expect(snapshot()?.target.id).toBe(p);
      expect((await b.dictionaryEntries(target(id))).map((e) => e.term)).toEqual([
        "场景词",
        "Qwen 4",
      ]);
      await b.invoke("learn_notice_undo", { id: 4 });
      await vi.waitFor(() => expect(b.peek().learn_notice?.undone).toEqual({ kind: "undone" }));
      expect((await b.dictionaryEntries(target(id))).map((e) => e.term)).toEqual(["场景词"]);
      show(5);
      await write({ kind: "rename", id, name: "团队" });
      await b.invoke("learn_notice_accept", { id: 5 });
      await vi.waitFor(() =>
        expect(b.peek().learn_notice?.accepted).toMatchObject({ added: 0, refused: 1 }),
      );
      show(6);
      const scene = b.peek().scenes.find((s) => s.name === "专栏");
      if (!scene) throw Error("missing scene");
      await b.invoke("scenes_remove", { id: scene.id });
      await b.invoke("learn_notice_accept", { id: 6 });
      expect(b.peek().learn_notice).toBeNull();
      expect(b.peek().dictionary).toHaveLength(1);
    } finally {
      b.destroy();
    }
  });
  it("regression: a retained take never falls back to the wrong glossary after leaving a window title match", async () => {
    const { b, audio, id, write } = await projectTake();
    try {
      b.setForegroundApp(null);
      const trial = async () => {
        await b.invoke("recognition_trial");
        await vi.waitFor(() => expect(b.peek().recognition_trial?.state).toBe("done"));
        return b.peek().recognition_trial;
      };
      expect(await trial()).toMatchObject({ text: expect.stringContaining("场景词") });
      await b.invoke("audio_retake", { id: audio.id });
      await vi.waitFor(() => expect(b.peek().dictation.phase.phase).toBe("done"));
      expect(b.peek().history_recent[0]).toMatchObject({
        dictionary_id: id,
        text: expect.stringContaining("场景词"),
      });
      await write({ kind: "delete", id, replacement: null });
      const after = await trial();
      expect(after).toMatchObject({ glossary_sent: false });
      expect(after?.state === "done" && after.text).not.toContain("通用词");
    } finally {
      b.destroy();
    }
  });
  it("regression: a lone personal list cannot learn another book's history restored separately", async () => {
    const e = sampleHistory(Date.now())[0];
    if (!e) throw Error("no take");
    const b = new MockBackend({ dictionary: [], history: [{ ...e, dictionary_id: "removed" }] });
    expect(await b.vocabularySuggestions()).toMatchObject({ scanned: 0 });
    expect(
      await b.vocabularySuggestionAccept({
        historyId: e.id,
        heard: "Quinn for",
        polished: "Qwen 4",
      }),
    ).toMatchObject({ kind: "refused" });
    b.destroy();
  });
});
