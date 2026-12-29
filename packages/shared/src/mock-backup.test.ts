// The in-memory backend's backup and migration (docs/dictation.md section 4.6): what the UI
// tests and the browser preview run on, with the core's merge rules.
import { type MockBackupFile } from "./backup-merge";
import {
  MOCK_BACKUPS_DIR,
  MOCK_CHOSEN_BACKUPS_DIR,
  MOCK_DEVICE_TAG,
  MOCK_UPDATE_CHECK_MS,
  MOCK_UPDATE_TICK_MS,
  MOCK_UPDATE_TICKS,
  MockBackend,
  sampleBackup,
} from "./mock-backend";
import { AUTO_BACKUP_KEEP, type BackupParts, type UiEvent } from "./schema";

const NOW = 1_760_000_000_000;
const ALL: BackupParts = {
  history: true,
  dictionary: true,
  rules: true,
  scenes: true,
  presets: true,
};

async function openPreview(backend: MockBackend) {
  const opened = await backend.backupOpen("选择备份");
  if (opened.kind !== "preview") throw new Error(`no preview: ${JSON.stringify(opened)}`);
  return opened;
}

describe("MockBackend backups (docs/dictation.md section 4.6)", () => {
  it("regression: restores every dictionary, keeps the active choice on merge, and never restores pending drafts", async () => {
    const backend = new MockBackend({ now: () => NOW, dictionary: [] });
    const entry = backend.peek().history_recent[0];
    if (!entry) throw new Error("expected a history entry");
    const change = { kind: "save", source: "result", text: "Room A310" } as const;
    const edit = await backend.historyEdit({ id: entry.id, expected: null, change });
    await backend.historyEdit({
      id: entry.id,
      expected: edit.revision,
      change: { ...change, kind: "draft", text: "unfinished" },
    });
    await backend.invoke("dictionary_add", {
      entry: { term: "星禾", heard_as: ["星河"], enabled: true },
    });
    await backend.dictionaryManage(null, { kind: "create", name: "Meetings" });
    const target = () => backend.peek().dictionary_profiles?.target ?? null;
    const meeting = target()?.id ?? "";
    await backend.dictionaryManage(target(), {
      kind: "add",
      entry: { term: "星合", heard_as: ["星河"], enabled: true },
    });
    const exported = await backend.backupExport("Two");
    expect(exported).toMatchObject({ kind: "saved", counts: { dictionary: 2 } });
    const personal = backend.peek().dictionary_profiles?.profiles[0]?.id ?? "";
    await backend.dictionaryManage(target(), {
      kind: "delete",
      id: meeting,
      replacement: personal,
    });
    const imported = await backend.backupImport((await openPreview(backend)).token, ALL, "merge");
    expect(imported).toMatchObject({ kind: "done" });
    expect(target()?.id).toBe(personal);
    expect(backend.peek().dictionary_profiles?.profiles).toHaveLength(2);
    expect((await backend.vocabularyPreview("星河")).corrected).toBe("星禾");
    expect((await backend.historyEdits([entry.id]))[entry.id]?.draft?.text).toBe("unfinished");
    await backend.invoke("history_delete", { id: entry.id });
    expect((await backend.historyEdits([entry.id]))[entry.id]).toBeUndefined();
    const replaced = await backend.backupImport((await openPreview(backend)).token, ALL, "replace");
    expect(replaced).toMatchObject({ kind: "done" });
    expect(target()?.id).toBe(meeting);
    expect((await backend.vocabularyPreview("星河")).corrected).toBe("星合");
    expect((await backend.historyEdits([entry.id]))[entry.id]).toMatchObject({
      saved: { text: "Room A310" },
      draft: null,
    });
  });

  it("exports every part as the state holds it, and opens the last export", async () => {
    const backend = new MockBackend({ now: () => NOW });
    await backend.invoke("dictionary_add", {
      entry: { term: "Voltip", heard_as: ["沃提普"], enabled: true },
    });
    const state = backend.peek();
    const saved = await backend.backupExport("Voltip 备份 2025-10-09");
    expect(saved).toEqual({
      kind: "saved",
      path: "/home/you/Documents/Voltip 备份 2025-10-09.voltip-backup",
      counts: {
        history: state.history_total,
        dictionary: 1,
        rules: 0,
        scenes: state.scenes.length,
        presets: 0,
      },
      bytes: expect.any(Number) as number,
    });
    expect(backend.backupExports).toEqual(["Voltip 备份 2025-10-09"]);
    const preview = await openPreview(backend);
    expect(preview.manifest).toMatchObject({
      format: "voltip-backup",
      version: 1,
      device: state.identity?.name,
      platform: "windows",
      created_at_ms: NOW,
    });
    // Everything is here already: nothing is restored, no list is sent again.
    const events = backend.log.length;
    const answer = await backend.backupImport(preview.token, ALL, "merge");
    if (answer.kind !== "done") throw new Error("imported");
    expect(answer.report.parts.map((p) => p.restored)).toEqual([0, 0, 0, 0, 0]);
    expect(answer.report.parts.find((p) => p.part === "history")?.skipped.duplicate).toBe(
      state.history_total,
    );
    expect(backend.log.length).toBe(events);
  });

  it("restores another computer's backup merged, keeping the newest entries the setting allows", async () => {
    const backend = new MockBackend({
      now: () => NOW,
      history: [],
      settings: { history: { enabled: true, keep: 10 } },
      presets: [
        { id: "p-here", name: "周报", prompt: "我的周报", created_at_ms: 1, updated_at_ms: 1 },
      ],
    });
    // Fifteen entries a minute apart, newest first: more than the ten the setting keeps.
    const sample = sampleBackup(NOW);
    const history = Array.from({ length: 15 }, (_, i) => ({
      ...(sample.history[i % sample.history.length] as (typeof sample.history)[number]),
      id: `00000000-0000-4000-9000-1${String(i).padStart(11, "0")}`,
      at_ms: NOW - (i + 1) * 60_000,
    }));
    const file: MockBackupFile = {
      ...sample,
      history,
      manifest: { ...sample.manifest, counts: { ...sample.manifest.counts, history: 15 } },
    };
    backend.simulateBackupFile(file);
    const seen: UiEvent["type"][] = [];
    backend.on((e) => seen.push(e.type));
    const preview = await openPreview(backend);
    expect(preview.manifest.device).toBe("Office-PC");
    expect(backend.peek().dictionary).toEqual([]);
    const answer = await backend.backupImport(preview.token, ALL, "merge");
    if (answer.kind !== "done") throw new Error("imported");
    const part = (name: string) => answer.report.parts.find((p) => p.part === name);
    expect(part("history")).toMatchObject({ in_file: 15, restored: 10, skipped: { older: 5 } });
    expect((await backend.historyQuery({ limit: 200 })).entries.map((e) => e.id)).toEqual(
      history.slice(0, 10).map((e) => e.id),
    );
    expect(part("presets")).toMatchObject({ restored: 0, skipped: { duplicate: 1 } });
    // docs/dictation.md §30.6: the restored dictionary gives the recogniser a glossary.
    expect(seen).toEqual(["scenes", "dictionary", "engines", "rules", "history"]);
    const state = backend.peek();
    expect(state.history_total).toBe(10);
    expect(state.dictionary.map((e) => e.term)).toEqual(["Kubernetes"]);
    expect(state.rules.map((r) => r.name)).toEqual(["句号"]);
    const outlook = state.scenes.find((s) => s.name === "Outlook");
    expect(outlook?.overrides.refine_preset).toBe("p-here");
    expect(state.scenes.indexOf(outlook as never)).toBeLessThan(
      state.scenes.findIndex((s) => s.builtin !== undefined),
    );
    // The statistics follow from the restored entries.
    const stats = await backend.historyStats([NOW - 7 * 86_400_000, NOW + 86_400_000]);
    const dictations = (await backend.historyQuery({ limit: 200 })).entries.filter(
      (e) => e.kind === "dictation",
    ).length;
    expect(stats.total.count).toBe(dictations);
  });

  it("replaces only the chosen parts with the backup's", async () => {
    const backend = new MockBackend({ now: () => NOW });
    await backend.invoke("dictionary_add", {
      entry: { term: "Voltip", heard_as: [], enabled: true },
    });
    const before = backend.peek();
    backend.simulateBackupFile(sampleBackup(NOW));
    const preview = await openPreview(backend);
    const parts = { ...ALL, history: false, scenes: false, presets: false, rules: false };
    const answer = await backend.backupImport(preview.token, parts, "replace");
    expect(answer.kind === "done" && answer.report.parts.map((p) => p.part)).toEqual([
      "dictionary",
    ]);
    const after = backend.peek();
    expect(after.dictionary.map((e) => e.term)).toEqual(["Kubernetes"]);
    expect(after.history_total).toBe(before.history_total);
  });

  it("a token works once, a closed preview is let go, refusals come back as they are, and the phone has no backups", async () => {
    const backend = new MockBackend({ now: () => NOW });
    const preview = await openPreview(backend);
    await backend.backupDiscard(preview.token);
    expect(await backend.backupImport(preview.token, ALL, "merge")).toEqual({
      kind: "failed",
      code: "expired",
    });
    const again = await openPreview(backend);
    expect((await backend.backupImport(again.token, ALL, "merge")).kind).toBe("done");
    expect((await backend.backupImport(again.token, ALL, "merge")).kind).toBe("failed");
    backend.simulateBackupFile({ kind: "failed", code: "too_new", detail: "", version: 2 });
    expect(await backend.backupOpen("x")).toEqual({
      kind: "failed",
      code: "too_new",
      detail: "",
      version: 2,
    });
    backend.simulateBackupFile({ kind: "cancelled" });
    expect(await backend.backupOpen("x")).toEqual({ kind: "cancelled" });
    const phone = new MockBackend({ role: "phone", now: () => NOW });
    expect((await phone.backupExport("x")).kind).toBe("failed");
    expect(await phone.backupOpen("x")).toMatchObject({ code: "unsupported" });
    expect(await phone.backupImport("t", ALL, "merge")).toEqual({
      kind: "failed",
      code: "unsupported",
    });
  });

  it("the sample backup is one the core's checks accept", () => {
    const file: MockBackupFile = sampleBackup(NOW);
    expect(file.manifest.counts).toEqual({
      history: file.history.length,
      dictionary: 1,
      rules: 1,
      scenes: 1,
      presets: 1,
    });
    expect(new Set(file.history.map((e) => e.id)).size).toBe(file.history.length);
    expect(file.history.every((e) => e.at_ms < NOW)).toBe(true);
  });
});

describe("MockBackend automatic backups (docs/dictation.md section 4.6.1)", () => {
  it("the weekly switch and the folder are settings; the default folder is saved as none", async () => {
    const backend = new MockBackend({ now: () => NOW });
    expect(backend.peek().auto_backup).toEqual({
      available: true,
      device: MOCK_DEVICE_TAG,
      folder: MOCK_BACKUPS_DIR,
      default_folder: MOCK_BACKUPS_DIR,
      custom: false,
      last: null,
      failure: null,
      notice: null,
    });
    await backend.invoke("settings_set_backup", { weekly: false });
    expect(backend.peek().settings.backup).toEqual({ weekly: false, folder: null });
    expect(await backend.backupFolderChoose("选择位置")).toEqual({
      kind: "chosen",
      folder: MOCK_CHOSEN_BACKUPS_DIR,
    });
    expect(backend.peek().settings.backup).toEqual({
      weekly: false,
      folder: MOCK_CHOSEN_BACKUPS_DIR,
    });
    expect(backend.peek().auto_backup).toMatchObject({
      folder: MOCK_CHOSEN_BACKUPS_DIR,
      custom: true,
    });
    backend.simulateBackupFolder({ unwritable: "Read-only file system (os error 30)" });
    expect(await backend.backupFolderChoose("选择位置")).toEqual({
      kind: "failed",
      detail: "Read-only file system (os error 30)",
    });
    backend.simulateBackupFolder(null);
    expect(await backend.backupFolderChoose("选择位置")).toEqual({ kind: "cancelled" });
    expect(backend.peek().settings.backup.folder).toBe(MOCK_CHOSEN_BACKUPS_DIR);
    await backend.backupFolderOpen();
    // The same folder again changes nothing.
    const events = backend.log.length;
    backend.simulateBackupFolder(MOCK_CHOSEN_BACKUPS_DIR);
    await backend.backupFolderChoose("选择位置");
    expect(backend.log).toHaveLength(events);
    // Choosing the default folder is the default again.
    backend.simulateBackupFolder(MOCK_BACKUPS_DIR);
    await backend.backupFolderChoose("选择位置");
    expect(backend.peek().settings.backup.folder).toBeNull();
    expect(backend.peek().auto_backup.custom).toBe(false);
    backend.simulateBackupFolder(MOCK_CHOSEN_BACKUPS_DIR);
    await backend.backupFolderChoose("选择位置");
    await backend.invoke("backup_folder_reset");
    expect(backend.peek().auto_backup).toMatchObject({ folder: MOCK_BACKUPS_DIR, custom: false });
    await backend.backupFolderOpen();
    expect(backend.backupFoldersOpened).toEqual([MOCK_CHOSEN_BACKUPS_DIR, MOCK_BACKUPS_DIR]);
  });

  it("a settings.json folder is where the backups go from the start; the phone makes none", async () => {
    const backend = new MockBackend({
      settings: { backup: { weekly: true, folder: "/sync/Voltip" } },
    });
    expect(backend.peek().auto_backup).toMatchObject({ folder: "/sync/Voltip", custom: true });
    const phone = new MockBackend({ role: "phone" });
    expect(phone.peek().auto_backup.available).toBe(false);
    await expect(phone.backupFolderChoose("选择位置")).rejects.toThrow("手机端不提供自动备份");
    await expect(phone.backupFolderOpen()).rejects.toThrow("手机端不提供自动备份");
  });

  it("names each backup as the core does, with this computer's tag, and keeps the newest five; a failure stays until one is written", async () => {
    let now = NOW;
    const backend = new MockBackend({ now: () => now });
    // User decision D23: the tag is the start of the desktop identity's fingerprint, lower case.
    const fingerprint = backend.peek().identity?.fingerprint ?? "";
    expect(MOCK_DEVICE_TAG).toBe(
      fingerprint
        .replaceAll(/[^0-9A-F]/g, "")
        .slice(0, 8)
        .toLowerCase(),
    );
    expect(backend.peek().auto_backup.device).toBe("a7c4198e");
    for (let i = 0; i < AUTO_BACKUP_KEEP + 2; i += 1) {
      backend.simulateWeeklyBackup();
      now += 60_000;
    }
    expect(backend.autoBackups).toHaveLength(AUTO_BACKUP_KEEP);
    expect(
      backend.autoBackups.every((b) =>
        /^voltip-auto-\d{8}-\d{6}-weekly-a7c4198e\.voltip-backup$/.test(b.name),
      ),
    ).toBe(true);
    expect(backend.peek().auto_backup.last).toEqual(backend.autoBackups[0]);
    backend.simulateAutoBackupFails("No space left on device (os error 28)");
    backend.simulateWeeklyBackup();
    expect(backend.peek().auto_backup.failure).toEqual({
      kind: "weekly",
      at_ms: now,
      detail: "No space left on device (os error 28)",
    });
    expect(backend.peek().auto_backup.notice).toBeNull();
    backend.simulateAutoBackupFails(undefined);
    backend.simulateWeeklyBackup();
    expect(backend.peek().auto_backup.failure).toBeNull();
  });

  it("a replacing import backs up first; refused during a take or when that fails, its preview stays", async () => {
    const backend = new MockBackend({ now: () => NOW });
    backend.simulateBackupFile(sampleBackup(NOW));
    const { token } = await openPreview(backend);
    await backend.invoke("dictation_start");
    expect(await backend.backupImport(token, ALL, "replace")).toEqual({
      kind: "failed",
      code: "busy",
    });
    await backend.invoke("dictation_cancel");
    backend.simulateAutoBackupFails("Access is denied. (os error 5)");
    expect(await backend.backupImport(token, ALL, "replace")).toEqual({
      kind: "failed",
      code: "snapshot_failed",
      detail: "Access is denied. (os error 5)",
    });
    expect(backend.peek().dictionary).toEqual([]);
    backend.simulateAutoBackupFails(undefined);
    const done = await backend.backupImport(token, ALL, "replace");
    if (done.kind !== "done") throw new Error(JSON.stringify(done));
    const [snapshot] = backend.autoBackups;
    expect(snapshot?.kind).toBe("import");
    expect(done.report.snapshot).toBe(`${MOCK_BACKUPS_DIR}/${snapshot?.name ?? ""}`);
    expect(await backend.backupImport(token, ALL, "replace")).toEqual({
      kind: "failed",
      code: "expired",
    });
    // Nothing chosen, or merged: nothing is replaced and nothing is backed up.
    backend.simulateBackupFile(sampleBackup(NOW));
    const none = { history: false, dictionary: false, rules: false, scenes: false, presets: false };
    const empty = await backend.backupImport((await openPreview(backend)).token, none, "replace");
    expect(empty.kind === "done" ? empty.report.snapshot : "not done").toBeUndefined();
    backend.simulateBackupFile(sampleBackup(NOW));
    const merged = await backend.backupImport((await openPreview(backend)).token, ALL, "merge");
    expect(merged.kind === "done" ? merged.report.snapshot : "not done").toBeUndefined();
    expect(backend.autoBackups).toHaveLength(1);
  });

  it("an update backs up before it installs; a failed backup does not stop it and leaves home's notice", async () => {
    vi.useFakeTimers();
    try {
      const backend = new MockBackend({ now: () => NOW });
      await backend.invoke("update_check");
      vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
      await backend.invoke("update_install");
      vi.advanceTimersByTime(MOCK_UPDATE_TICK_MS * (MOCK_UPDATE_TICKS + 1));
      expect(backend.peek().update.state).toBe("installing");
      expect(backend.autoBackups.map((b) => b.kind)).toEqual(["update"]);

      const failing = new MockBackend({ now: () => NOW });
      failing.simulateAutoBackupFails("Access is denied. (os error 5)");
      await failing.invoke("update_check");
      vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
      await failing.invoke("update_install");
      vi.advanceTimersByTime(MOCK_UPDATE_TICK_MS * MOCK_UPDATE_TICKS);
      expect(failing.peek().update.state).toBe("ready");
      // An install from ready backs up first too.
      await failing.invoke("update_install");
      expect(failing.peek().update.state).toBe("installing");
      const notice = { kind: "update", at_ms: NOW, detail: "Access is denied. (os error 5)" };
      expect(failing.peek().auto_backup).toMatchObject({ failure: notice, notice });
      await failing.invoke("backup_notice_dismiss");
      expect(failing.peek().auto_backup).toMatchObject({ failure: notice, notice: null });
      const events = failing.log.length;
      await failing.invoke("backup_notice_dismiss");
      expect(failing.log).toHaveLength(events);
    } finally {
      vi.useRealTimers();
    }
  });
});
