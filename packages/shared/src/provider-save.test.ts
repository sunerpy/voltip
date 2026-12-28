// Saving a provider's form (docs/dictation.md §3.19): the key goes first, the settings second, and
// what is said afterwards is what was written.
import { describe, expect, it, vi } from "vitest";
import { providerDraft } from "./engine-drafts";
import { createTranslator } from "./i18n";
import { MockBackend, type MockBackendOptions } from "./mock-backend";
import {
  type SaveMode,
  type SaveResult,
  deleteProviderKey,
  keyDeletedText,
  otherKeyUse,
  saveProvider,
  saveResultText,
  setPolishEnabled,
  switchProvider,
} from "./provider-save";
import { type EngineSettings, defaultEngineSettings } from "./schema";

const KEY = "gsk_example_not_a_real_key";
const NO_STORE = "secret store unavailable: the keychain is locked";
const NO_DISK = "settings: No space left on device (os error 28)";

/** Press a button of Groq's clean-up form with `key` typed in it. */
async function save(backend: MockBackend, mode: SaveMode, key = KEY) {
  const { settings } = await backend.getState();
  const draft = { ...providerDraft(settings.engines, "groq", "llm"), key };
  return saveProvider(backend, { provider: "groq", kind: "llm", draft, mode });
}

/** The commands the core got, in order. */
function written(invoke: { mock: { calls: unknown[][] } }) {
  return invoke.mock.calls.map(([name]) => name).filter((name) => name !== "core_commit");
}

function errorsOf(backend: MockBackend) {
  const errors: string[] = [];
  backend.on((e) => {
    if (e.type === "error") errors.push(e.message);
  });
  return errors;
}

const groqKeySet = (backend: MockBackend) =>
  backend.peek().engines.providers.find((p) => p.id === "groq")?.llm?.key.set;

describe("saveProvider", () => {
  // Both forms sent the settings and `provider_key_set` together and read success as
  // soon as the core had them: with a locked keychain the page said 「已切换到 Groq」 while no key was
  // stored and the clean-up no longer ran.
  it("regression: a key the store refuses is reported, and the provider is not switched", async () => {
    const backend = new MockBackend({ keyStoreFailure: NO_STORE });
    const errors = errorsOf(backend);
    const result = await save(backend, "use");
    expect(result).toEqual({ ok: false, saved: [], failed: "key", reason: NO_STORE });
    const { settings, engines } = await backend.getState();
    expect(settings.engines.llm_provider).toBe("builtin");
    expect(engines.refine_ready).toBe(true);
    // The form says it; no toast of an `error` event says it again.
    expect(errors).toEqual([]);
  });

  it("regression: settings that could not be written are reported, with the key that was", async () => {
    const backend = new MockBackend({ settingsFailure: NO_DISK });
    const result = await save(backend, "use");
    expect(result).toEqual({
      ok: false,
      saved: ["key"],
      failed: "settings",
      reason: "No space left on device (os error 28)",
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    expect(groqKeySet(backend)).toBe(true);
  });

  it("regression: the key is written before the settings name its provider", async () => {
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    expect(await save(backend, "use")).toEqual({ ok: true, saved: ["key", "settings"] });
    expect(written(invoke)).toEqual(["provider_key_set", "settings_patch_engines"]);
    expect(backend.peek().settings.engines.llm_provider).toBe("groq");
  });

  it("保存 keeps the provider and the switch, 设为当前 the switch, and 设为当前并开启润色 turns it on", async () => {
    const engines = { ...defaultEngineSettings(), refine_enabled: false };
    const after = async (mode: SaveMode) => {
      const backend = new MockBackend({ settings: { engines } });
      expect((await save(backend, mode)).ok).toBe(true);
      const { llm_provider, refine_enabled } = backend.peek().settings.engines;
      return [llm_provider, refine_enabled];
    };
    expect(await after("save")).toEqual(["builtin", false]);
    expect(await after("use")).toEqual(["groq", false]);
    expect(await after("use_and_polish")).toEqual(["groq", true]);
  });

  it("the recognition's form never turns the polish on", async () => {
    const engines = { ...defaultEngineSettings(), refine_enabled: false };
    const backend = new MockBackend({ settings: { engines } });
    const draft = { ...providerDraft(engines, "groq", "asr"), key: KEY };
    await saveProvider(backend, { provider: "groq", kind: "asr", draft, mode: "use_and_polish" });
    const { asr_provider, refine_enabled } = backend.peek().settings.engines;
    expect([asr_provider, refine_enabled]).toEqual(["groq", false]);
  });

  it("writes no key when none was typed, and keeps what changed since the form opened", async () => {
    const backend = new MockBackend({ providerKeys: [{ provider: "groq", kind: "asr" }] });
    const draft = {
      ...providerDraft(backend.peek().settings.engines, "groq", "llm"),
      model: "openai/gpt-oss-120b",
    };
    // Another window changed the language meanwhile.
    await backend.invoke("settings_patch_engines", { patch: { language: "ja" } });
    const invoke = vi.spyOn(backend, "invoke");
    const result = await saveProvider(backend, {
      provider: "groq",
      kind: "llm",
      draft,
      mode: "use",
    });
    expect(result).toEqual({ ok: true, saved: ["settings"] });
    expect(written(invoke)).toEqual(["settings_patch_engines"]);
    const { settings } = backend.peek();
    expect(settings.engines).toMatchObject({ language: "ja", llm_provider: "groq" });
    expect(settings.engines.providers?.groq?.llm_model).toBe("openai/gpt-oss-120b");
  });

  // Each form wrote the whole block it had read, so the one that was answered last took the other's
  // change back: a model chosen for the recognition went when the clean-up's form was saved.
  it("regression: two forms saved at the same time keep each other's change", async () => {
    const backend = new MockBackend({
      providerKeys: [
        { provider: "groq", kind: "asr" },
        { provider: "deepseek", kind: "llm" },
      ],
    });
    const before = backend.peek();
    let waiting = 2;
    let release = () => {};
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(backend, "getState").mockImplementation(async () => {
      waiting -= 1;
      if (waiting === 0) release();
      await bothRead;
      return before;
    });
    const engines = before.settings.engines;
    const saved = await Promise.all([
      saveProvider(backend, {
        provider: "groq",
        kind: "asr",
        draft: { ...providerDraft(engines, "groq", "asr"), model: "whisper-large-v3" },
        mode: "use",
      }),
      saveProvider(backend, {
        provider: "deepseek",
        kind: "llm",
        draft: { ...providerDraft(engines, "deepseek", "llm"), model: "deepseek-reasoner" },
        mode: "use_and_polish",
      }),
    ]);
    expect(saved.map((r) => r.ok)).toEqual([true, true]);
    expect(backend.peek().settings.engines).toMatchObject({
      asr_provider: "groq",
      llm_provider: "deepseek",
      refine_enabled: true,
      providers: {
        groq: { asr_model: "whisper-large-v3" },
        deepseek: { llm_model: "deepseek-reasoner" },
      },
    });
  });

  it("保存 on a form as it is saved asks for no write and is saved; 设为当前 always names the provider", async () => {
    const backend = new MockBackend({ settingsFailure: NO_DISK });
    const invoke = vi.spyOn(backend, "invoke");
    const draft = providerDraft(backend.peek().settings.engines, "groq", "llm");
    const unchanged = { provider: "groq", kind: "llm", draft, mode: "save" } as const;
    expect(await saveProvider(backend, unchanged)).toEqual({ ok: true, saved: ["settings"] });
    expect(invoke).not.toHaveBeenCalled();
    // The copy at hand may be older than another window's change.
    expect((await switchProvider(backend, "llm", "builtin")).ok).toBe(false);
    expect(invoke).toHaveBeenCalledWith("core_commit", {
      command: { command: "settings_patch_engines", patch: { llm_provider: "builtin" } },
    });
  });

  it("reads the text a shell rejects with, and a state that cannot be read", async () => {
    const backend = new MockBackend();
    // Tauri rejects with the `Err` of a command itself, a string.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    vi.spyOn(backend, "invoke").mockImplementation(() => Promise.reject(NO_DISK));
    const refused = await save(backend, "save");
    expect(refused).toMatchObject({ ok: false, failed: "key", reason: NO_DISK.slice(10) });
    vi.spyOn(backend, "getState").mockRejectedValue(new Error("the core is not running"));
    const draft = providerDraft(defaultEngineSettings(), "groq", "llm");
    expect(
      await saveProvider(backend, { provider: "groq", kind: "llm", draft, mode: "use" }),
    ).toEqual({
      ok: false,
      saved: [],
      failed: "settings",
      reason: "the core is not running",
    });
  });
});

describe("a write the core does not answer in time", () => {
  const zh = createTranslator("zh-CN").t;
  const PENDING = "保存尚未完成，可能正在等待系统钥匙串确认。请稍后查看是否已保存。";
  const text = (result: SaveResult) =>
    saveResultText(result, { provider: "groq", mode: "use" }, zh);

  // macOS asks before the key is stored, and the core stops waiting before the user has answered:
  // the form said 「密钥未保存 … 均未更改」, and the key was stored once the question was allowed.
  it("regression: a key without an answer is neither saved nor refused, and no settings follow it", async () => {
    const backend = new MockBackend({ unanswered: "provider_key_set" });
    const invoke = vi.spyOn(backend, "invoke");
    const result = await save(backend, "use");
    expect(result).toEqual({ ok: false, saved: [], failed: "key", unknown: true });
    expect(text(result)).toBe(PENDING);
    // The provider is not switched while its key may be missing.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    backend.simulateUnanswered(null);
    expect(await save(backend, "use")).toEqual({ ok: true, saved: ["key", "settings"] });
  });

  it("regression: settings without an answer are not reported as unchanged after the key was saved", async () => {
    const backend = new MockBackend({ unanswered: "settings_patch_engines" });
    const result = await save(backend, "use");
    expect(result).toEqual({ ok: false, saved: ["key"], failed: "settings", unknown: true });
    expect(text(result)).toBe(PENDING);
    const switched = await switchProvider(backend, "llm", "groq");
    expect(switched).toEqual({ ok: false, saved: [], failed: "settings", unknown: true });
    expect(text(switched)).toBe(PENDING);
  });

  it("regression: a key whose deletion is not answered is not reported as kept", async () => {
    const backend = new MockBackend({
      providerKeys: [{ provider: "groq", kind: "llm" }],
      unanswered: "provider_key_set",
    });
    const result = await deleteProviderKey(backend, "groq", "llm");
    expect(result).toEqual({ ok: false, saved: [], failed: "key", unknown: true });
    expect(keyDeletedText(result, "groq", zh)).toBe(
      "删除尚未完成，可能正在等待系统钥匙串确认。请稍后查看密钥是否已删除。",
    );
  });

  it("only the opening of the text makes it unknown: anything else is a refusal with its reason", async () => {
    const backend = new MockBackend({ keyStoreFailure: "secret store: unanswered: no" });
    expect(await save(backend, "use")).toEqual({
      ok: false,
      saved: [],
      failed: "key",
      reason: "unanswered: no",
    });
    const deleted = await deleteProviderKey(backend, "groq", "llm");
    expect(keyDeletedText(deleted, "groq", zh)).toBe("密钥未删除：unanswered: no");
    expect(keyDeletedText({ ok: true, saved: ["key"] }, "groq", zh)).toBe("已删除 Groq 的密钥");
  });

  it("is said in every language without a word about what was saved or not", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const { t } = createTranslator(locale);
      const said = saveResultText(
        { ok: false, saved: ["key"], failed: "settings", unknown: true },
        { provider: "groq", mode: "use" },
        t,
      );
      expect(said).toBe(t("engines.saveResult.unknown"));
      expect(said).not.toMatch(/未儲存|未變更|not saved|unchanged|Groq/);
    }
  });
});

describe("switching what is set up already", () => {
  const options: MockBackendOptions = {
    builtinRefine: false,
    providerKeys: [{ provider: "groq", kind: "llm" }],
  };

  it("takes the notice of the built-in clean-up away", async () => {
    const backend = new MockBackend(options);
    expect(backend.peek().refine_retired).toEqual({ scenes: 0 });
    expect(await switchProvider(backend, "llm", "groq")).toEqual({ ok: true, saved: ["settings"] });
    const { engines, refine_retired } = backend.peek();
    expect([engines.llm_provider, engines.refine_ready, refine_retired]).toEqual([
      "groq",
      true,
      undefined,
    ]);
  });

  it("仅使用语音识别 turns the polish off and keeps the service chosen", async () => {
    const backend = new MockBackend(options);
    expect((await setPolishEnabled(backend, false)).ok).toBe(true);
    const { settings, refine_retired } = backend.peek();
    expect([settings.engines.refine_enabled, settings.engines.llm_provider]).toEqual([
      false,
      "builtin",
    ]);
    expect(refine_retired).toBeUndefined();
    backend.simulateSettingsFailure(NO_DISK);
    expect(await setPolishEnabled(backend, true)).toMatchObject({ ok: false, failed: "settings" });
    expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    backend.simulateSettingsFailure(null);
    expect((await setPolishEnabled(backend, true)).ok).toBe(true);
  });
});

describe("a key both of a vendor's services use", () => {
  const withEngines = (engines: Partial<EngineSettings>, kind: "asr" | "llm" = "asr") =>
    new MockBackend({
      providerKeys: [
        { provider: "groq", kind },
        { provider: "custom", kind: "asr" },
      ],
      settings: { engines: { ...defaultEngineSettings(), ...engines } },
    });

  it("names the other service that would stop with it", () => {
    const use = (engines: Partial<EngineSettings>, provider: "groq" | "custom" = "groq") =>
      otherKeyUse(withEngines(engines).peek().engines, provider, "llm");
    expect(use({ asr_provider: "groq" })).toEqual({ service: "asr", as: "selected" });
    expect(use({})).toBeUndefined();
    const models = [{ provider: "groq" as const, model: "whisper-large-v3" }];
    expect(use({ asr_fallback: { enabled: true, models } })).toEqual({
      service: "asr",
      as: "fallback",
    });
    expect(use({ asr_fallback: { enabled: false, models } })).toBeUndefined();
    // The custom provider keeps one key per service.
    expect(use({ asr_provider: "custom" }, "custom")).toBeUndefined();
    const other = withEngines({ llm_provider: "groq" }).peek().engines;
    expect(otherKeyUse(other, "groq", "asr")).toEqual({ service: "llm", as: "selected" });
    expect(otherKeyUse(other, "aliyun", "asr")).toBeUndefined();
  });

  it("is deleted for both, or the refusal is said", async () => {
    const backend = withEngines({});
    backend.simulateKeyStoreFailure(NO_STORE);
    expect(await deleteProviderKey(backend, "groq", "llm")).toEqual({
      ok: false,
      saved: [],
      failed: "key",
      reason: NO_STORE,
    });
    expect(groqKeySet(backend)).toBe(true);
    backend.simulateKeyStoreFailure(null);
    expect(await deleteProviderKey(backend, "groq", "llm")).toEqual({ ok: true, saved: ["key"] });
    expect(groqKeySet(backend)).toBe(false);
  });
});

describe("saveResultText", () => {
  const zh = createTranslator("zh-CN").t;
  it("says what was done, and on a failure what was saved and what was not", () => {
    const text = (result: Parameters<typeof saveResultText>[0], mode: SaveMode = "use") =>
      saveResultText(result, { provider: "groq", mode }, zh);
    expect(text({ ok: true, saved: ["settings"] }, "save")).toBe("已保存 · Groq");
    expect(text({ ok: true, saved: ["settings"] })).toBe("已切换到 Groq");
    expect(text({ ok: true, saved: ["key", "settings"] }, "use_and_polish")).toBe(
      "已切换到 Groq，并开启 AI 润色 · 密钥已写入系统钥匙串",
    );
    expect(text({ ok: false, saved: [], failed: "key", reason: "钥匙串已锁定。" })).toBe(
      "密钥未保存：钥匙串已锁定。设置和当前服务商均未更改。",
    );
    expect(text({ ok: false, saved: ["key"], failed: "settings", reason: "磁盘已满" })).toBe(
      "密钥已保存，但设置未保存：磁盘已满。当前服务商未更改，可以重试。",
    );
    expect(text({ ok: false, saved: [], failed: "settings", reason: "磁盘已满" })).toBe(
      "设置未保存：磁盘已满。当前服务商未更改。",
    );
  });
});
