import { describe, expect, it } from "vitest";
import { applyProviderDraft, withProvider } from "./engine-drafts";
import { applyEnginePatch, enginePatch } from "./engine-patch";
import { withFallback } from "./fallback";
import { MockBackend } from "./mock-backend";
import { type EngineSettings, type UiEvent, defaultEngineSettings } from "./schema";

const settings = (over: Partial<EngineSettings> = {}): EngineSettings => ({
  ...defaultEngineSettings(),
  ...over,
});

describe("enginePatch", () => {
  it("names the changed fields only, and null for a choice that was taken back", () => {
    const before = settings({ language: "zh", local_threads: 4 });
    const { language: _gone, ...rest } = before;
    expect(enginePatch(before, before)).toEqual({});
    expect(enginePatch(before, { ...before, refine_enabled: false })).toEqual({
      refine_enabled: false,
    });
    expect(enginePatch(before, rest)).toEqual({ language: null });
    // Absent and null are the same "not chosen".
    expect(enginePatch(rest, { ...rest, local_gpu: null })).toEqual({});
    expect(enginePatch(settings({ local_model: "paraformer-zh" }), settings())).toEqual({
      local_model: null,
    });
  });

  it("names each provider whose settings changed, null for one that has none left", () => {
    const before = settings({
      providers: { groq: { asr_model: "whisper-large-v3" }, openai: { llm_model: "gpt-5-mini" } },
    });
    const model = applyProviderDraft(before, "groq", "asr", {
      model: "whisper-large-v3-turbo",
      baseUrl: "",
    });
    expect(enginePatch(before, model)).toEqual({
      providers: { groq: { asr_model: "whisper-large-v3-turbo" } },
    });
    const cleared = applyProviderDraft(before, "openai", "llm", { model: "", baseUrl: "" });
    expect(enginePatch(before, withProvider(cleared, "asr", "groq"))).toEqual({
      asr_provider: "groq",
      providers: { openai: null },
    });
  });

  it("carries a fallback list whole, and an empty one when the settings lost theirs", () => {
    const list = {
      enabled: true,
      on_outage: false,
      models: [{ provider: "groq" as const, model: "whisper-large-v3" }],
    };
    const before = settings();
    const after = withFallback(before, "asr", list);
    expect(enginePatch(before, after)).toEqual({ asr_fallback: list });
    expect(enginePatch(after, before)).toEqual({
      asr_fallback: { enabled: false, on_outage: false, models: [] },
    });
  });
});

describe("applyEnginePatch", () => {
  it("makes the second settings out of the first with the patch between them", () => {
    const before = settings({
      language: "zh",
      output_language: "en",
      providers: { groq: { asr_model: "a" }, openai: { asr_model: "b" } },
    });
    const after = settings({
      asr_provider: "openai",
      inject: "clipboard_only",
      done_dwell_ms: 4000,
      providers: { openai: { asr_model: "c" } },
    });
    expect(applyEnginePatch(before, enginePatch(before, after))).toEqual(after);
    expect(applyEnginePatch(after, enginePatch(after, before))).toEqual(before);
    expect(
      applyEnginePatch(settings({ providers: { groq: {} } }), { providers: { groq: null } }),
    ).toEqual(settings());
  });

  it("refuses a field the settings do not have and a value the field cannot hold", () => {
    const unknown: Record<string, unknown> = { refine: false };
    expect(() => applyEnginePatch(settings(), unknown)).toThrow("refine");
    const wrong: Record<string, unknown> = { inject: "typing" };
    expect(() => applyEnginePatch(settings(), wrong)).toThrow("inject");
  });
});

describe("settings_patch_engines", () => {
  /** What a window shows: its own copy of the settings, which follows the core's events only while
   *  it is let (`deliver`), as a busy webview takes them later than they were sent. */
  function windowOn(backend: MockBackend, start: EngineSettings) {
    let shown = start;
    const queue: UiEvent[] = [];
    backend.on((event) => {
      queue.push(event);
    });
    return {
      settings: () => shown,
      deliver: () => {
        for (const event of queue.splice(0)) if (event.type === "settings") shown = event.engines;
      },
    };
  }

  // The two windows (the main one and 设置's own on Windows and Linux) wrote the whole block back
  // for one switch: 自动润色 off in the main window, then 识别语言 in 设置 before it had taken the
  // first change over, and 自动润色 was on again (found by reading the writers, 2026-12-22).
  it("regression: two windows that change one setting each keep each other's change", async () => {
    const backend = new MockBackend();
    const start = (await backend.getState()).settings.engines;
    const main = windowOn(backend, start);
    const dialog = windowOn(backend, start);
    expect(main.settings().refine_enabled).toBe(true);

    const off = { ...main.settings(), refine_enabled: false };
    await backend.invoke("settings_patch_engines", { patch: enginePatch(main.settings(), off) });
    const english = { ...dialog.settings(), language: "en" };
    await backend.invoke("settings_patch_engines", {
      patch: enginePatch(dialog.settings(), english),
    });
    main.deliver();
    dialog.deliver();
    expect(main.settings()).toEqual({ ...start, refine_enabled: false, language: "en" });
    expect(dialog.settings()).toEqual(main.settings());
  });

  it("is checked like the whole block, and an unknown field is refused at the boundary", async () => {
    const backend = new MockBackend();
    const errors: string[] = [];
    backend.on((event) => {
      if (event.type === "error") errors.push(event.message);
    });
    await backend.invoke("settings_patch_engines", { patch: { done_dwell_ms: 100 } });
    expect(errors.join()).toContain("done_dwell_ms");
    const unknown: Record<string, unknown> = { nope: 1 };
    await expect(backend.invoke("settings_patch_engines", { patch: unknown })).rejects.toThrow(
      "nope",
    );
    expect((await backend.getState()).settings.engines).toEqual(
      (await new MockBackend().getState()).settings.engines,
    );
  });
});
