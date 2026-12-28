// The preview of a build whose built-in clean-up stopped (docs/dictation.md §3.19): the mock keeps
// to what the core does (crates/voltip-core/tests/refine_retired.rs), and a dev page's address can
// ask for every state of it.
import { describe, expect, it } from "vitest";
import {
  MOCK_KEY_STORE_FAILURE,
  MOCK_SETTINGS_FAILURE,
  MockBackend,
  type MockBackendOptions,
  mockOptionsFromQuery,
} from "./mock-backend";
import {
  type EngineSettings,
  type SceneDraft,
  type UiEvent,
  applyEvent,
  defaultEngineSettings,
} from "./schema";

function noticesOf(backend: MockBackend) {
  const notices: unknown[] = [];
  backend.on((e) => {
    if (e.type === "refine_retired") notices.push(e.notice);
  });
  return notices;
}

const setEngines = (backend: MockBackend, patch: Partial<EngineSettings>) =>
  backend.invoke("settings_set_engines", {
    engines: { ...backend.peek().settings.engines, ...patch },
  });

const mailScene: SceneDraft = {
  name: "邮件",
  enabled: true,
  match: { apps: ["thunderbird"], title_contains: [] },
  overrides: { refine_enabled: true },
};

describe("a build without the built-in clean-up", () => {
  it("keeps recognising, says why the clean-up cannot run, and leaves the settings alone", () => {
    const backend = new MockBackend({
      builtinRefine: false,
      settings: {
        engines: {
          ...defaultEngineSettings(),
          llm_fallback: { enabled: true, models: [{ provider: "builtin", model: "" }] },
        },
      },
    });
    const { engines, settings, usage, refine_retired } = backend.peek();
    expect([engines.asr_provider, engines.asr_ready]).toEqual(["builtin", true]);
    expect([engines.llm_provider, engines.refine_ready, engines.refine_issue]).toEqual([
      undefined,
      false,
      "builtin_retired",
    ]);
    expect(engines.providers.find((p) => p.id === "builtin")?.llm).toBeUndefined();
    expect(engines.llm_fallback?.models).toEqual([
      { provider: "builtin", model: "", issue: "builtin_retired" },
    ]);
    expect([settings.engines.llm_provider, settings.engines.refine_enabled]).toEqual([
      "builtin",
      true,
    ]);
    expect([usage.builtin, usage.builtin_refine]).toEqual([true, false]);
    expect(refine_retired).toEqual({ scenes: 0 });
  });

  it("has the notice follow the switch, the scenes and the service chosen, once per change", async () => {
    const backend = new MockBackend({
      builtinRefine: false,
      providerKeys: [{ provider: "groq", kind: "llm" }],
    });
    const notices = noticesOf(backend);
    await setEngines(backend, { language: "zh" });
    expect(notices).toEqual([]);
    await setEngines(backend, { refine_enabled: false });
    await backend.invoke("scenes_add", { scene: mailScene });
    await setEngines(backend, { refine_enabled: true });
    await setEngines(backend, { llm_provider: "groq" });
    await setEngines(backend, { llm_provider: "builtin" });
    expect(notices).toEqual([null, { scenes: 1 }, null, { scenes: 1 }]);
  });

  it("stays closed once closed", async () => {
    const backend = new MockBackend({ builtinRefine: false });
    const notices = noticesOf(backend);
    await backend.invoke("refine_retired_close");
    await backend.invoke("refine_retired_close");
    await setEngines(backend, { refine_enabled: false });
    await setEngines(backend, { refine_enabled: true });
    expect(notices).toEqual([null]);
    expect(backend.peek().settings.refine_retired_seen).toBe(true);
    // The settings it starts with say so as well.
    const { settings } = backend.peek();
    expect(new MockBackend({ builtinRefine: false, settings }).peek().refine_retired).toBe(
      undefined,
    );
  });

  it("is a build that has the recognition: one without either names no provider and shows no notice", () => {
    const { engines, refine_retired } = new MockBackend({ builtIn: {} }).peek();
    expect([engines.refine_issue, refine_retired]).toEqual(["no_provider", undefined]);
    const both = new MockBackend().peek();
    expect([both.engines.refine_issue, both.refine_retired]).toEqual([undefined, undefined]);
    expect(both.usage.builtin_refine).toBe(true);
  });

  it("can be switched to and back while the preview runs", () => {
    const backend = new MockBackend();
    const model = backend.peek().engines.refine_model;
    const notices = noticesOf(backend);
    backend.setBuiltinRefine(false);
    expect(backend.peek().engines.refine_issue).toBe("builtin_retired");
    expect(backend.peek().usage.builtin_refine).toBe(false);
    backend.setBuiltinRefine(true);
    expect(backend.peek().engines).toMatchObject({ refine_ready: true, refine_model: model });
    expect(notices).toEqual([{ scenes: 0 }, null]);
    // A preview that started without it has the usual one to bring back.
    const retired = new MockBackend({ builtIn: { asr: { model: "asr", key: true } } });
    retired.setBuiltinRefine(true);
    expect(retired.peek().engines.refine_ready).toBe(true);
  });
});

describe("the notice's event", () => {
  it("sets and clears `UiState.refine_retired`", () => {
    const state = new MockBackend().peek();
    const shown: UiEvent = { type: "refine_retired", notice: { scenes: 2 } };
    const with2 = applyEvent(state, shown);
    expect(with2.refine_retired).toEqual({ scenes: 2 });
    expect("refine_retired" in applyEvent(with2, { type: "refine_retired", notice: null })).toBe(
      false,
    );
  });
});

describe("a dev page's address", () => {
  const options = (query: string): MockBackendOptions =>
    mockOptionsFromQuery(new URLSearchParams(query));

  it("changes nothing without parameters, or with ones it does not know", () => {
    expect(options("")).toEqual({});
    expect(
      options("refine=on&keys=nobody&llm=nobody&polish=on&keystore=ok&scenes=1&start=again"),
    ).toEqual({});
  });

  it("asks for a new install's first start, by itself or with a service", () => {
    expect(options("start=new")).toEqual({ settings: { setup_guide_pending: true } });
    const { settings } = new MockBackend(options("start=new&llm=groq")).peek();
    expect([settings.setup_guide_pending, settings.engines.llm_provider]).toEqual([true, "groq"]);
  });

  it("asks for the notice with the services set up already and a scene that polishes by itself", () => {
    const backend = new MockBackend({
      // What a page passes besides: the address wins over it.
      builtIn: { asr: { model: "asr", key: true }, llm: { model: "llm", key: true } },
      ...options("refine=retired&keys=groq,aliyun&scenes=polish"),
    });
    const { engines, refine_retired } = backend.peek();
    expect(refine_retired).toEqual({ scenes: 1 });
    const ready = engines.providers.filter((p) => p.llm !== undefined && p.llm.issue === undefined);
    expect(ready.map((p) => p.id)).toEqual(["groq", "aliyun"]);
  });

  it("asks for the polish off, for another service, and for what cannot be written", async () => {
    const off = new MockBackend(options("refine=retired&polish=off")).peek();
    expect([off.settings.engines.refine_enabled, off.refine_retired]).toEqual([false, undefined]);
    const groq = new MockBackend(options("llm=groq")).peek().engines;
    expect([groq.llm_provider, groq.refine_issue]).toEqual(["groq", "key_missing"]);
    const broken = new MockBackend(options("keystore=fail&settings=fail"));
    const key = { provider: "groq", kind: "llm", value: "gsk_example" } as const;
    await expect(
      broken.invoke("core_commit", { command: { command: "provider_key_set", ...key } }),
    ).rejects.toThrow(MOCK_KEY_STORE_FAILURE);
    await expect(
      broken.invoke("core_commit", {
        command: { command: "settings_patch_engines", patch: { refine_enabled: false } },
      }),
    ).rejects.toThrow(MOCK_SETTINGS_FAILURE);
  });
});
