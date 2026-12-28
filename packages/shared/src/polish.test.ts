// The AI polish on the pages (docs/dictation.md §3.19): the services ready to take over from the
// built-in one, the one thing to say about what the polish does now, and the scene and the fallback
// model that decide otherwise than the settings say.
import { describe, expect, it } from "vitest";
import { LOCALES, createTranslator } from "./i18n";
import { MockBackend, type MockBackendOptions, mockMirrorProfile } from "./mock-backend";
import {
  aiServiceMissing,
  configuredPolishServices,
  mirrorPolishStatus,
  polishGap,
  polishNeedsSetup,
  polishService,
  polishStatus,
  polishStatusText,
  sceneInEffect,
  serviceNote,
  standInOf,
  standInText,
} from "./polish";
import { type EngineSettings, type UiState, defaultEngineSettings } from "./schema";
import { settingsSummary } from "./settings-catalog";
import * as settingValues from "./settings-values";

const RETIRED: MockBackendOptions = { builtinRefine: false };
const GROQ: MockBackendOptions = { providerKeys: [{ provider: "groq", kind: "asr" }] };

function backendWith(engines: Partial<EngineSettings>, options: MockBackendOptions = {}) {
  return new MockBackend({
    ...options,
    settings: { engines: { ...defaultEngineSettings(), ...engines } },
  });
}

describe("configuredPolishServices", () => {
  it("lists the user's own services that can run, in the catalogue's order, with where the text goes", () => {
    const backend = backendWith(
      {
        providers: {
          custom: { llm_url: "https://me:secret@llm.example.test:8443/v1", llm_model: "qwen3" },
          ollama: { llm_model: "gemma3" },
        },
      },
      {
        ...RETIRED,
        providerKeys: [
          { provider: "aliyun", kind: "llm" },
          // One key serves both of a vendor's services; a recognition-only vendor polishes nothing.
          { provider: "groq", kind: "asr" },
          { provider: "volcengine_speech", kind: "asr" },
        ],
      },
    );
    const { engines } = backend.peek();
    const services = configuredPolishServices(engines);
    expect(services.map((s) => s.provider)).toEqual(["groq", "aliyun", "ollama", "custom"]);
    expect(services.map((s) => s.provider)).toEqual(
      engines.providers.map((p) => p.id).filter((id) => services.some((s) => s.provider === id)),
    );
    expect(services[0]).toEqual({
      provider: "groq",
      model: engines.providers.find((p) => p.id === "groq")?.llm?.model,
      host: "api.groq.com",
    });
    expect(services.find((s) => s.provider === "ollama")).toEqual({
      provider: "ollama",
      model: "gemma3",
    });
    // Neither the user name nor the password of an address comes out.
    expect(services.find((s) => s.provider === "custom")?.host).toBe("llm.example.test:8443");
  });

  it("offers nothing before one is set up, and never the built-in service", () => {
    expect(configuredPolishServices(backendWith({}, RETIRED).peek().engines)).toEqual([]);
    expect(configuredPolishServices(backendWith({}).peek().engines)).toEqual([]);
  });
});

const zh = createTranslator("zh-CN");
const en = createTranslator("en");

const scene = (over: Partial<UiState["scenes"][number]> = {}): UiState["scenes"][number] => ({
  id: "s1",
  name: "代码",
  enabled: true,
  match: { apps: ["code"], title_contains: [] },
  overrides: { refine_enabled: false },
  created_at_ms: 1,
  updated_at_ms: 1,
  ...over,
});

describe("polishStatus", () => {
  const read = (backend: MockBackend) => {
    const status = polishStatus(backend.peek());
    return { status, text: polishStatusText(status, zh), setup: polishNeedsSetup(status) };
  };

  it("says ready with the service and its model", () => {
    const { status, text, setup } = read(backendWith({ llm_provider: "groq" }, GROQ));
    expect(status).toMatchObject({ state: "ready", provider: "groq" });
    expect(text).toEqual({ label: "就绪", detail: `Groq · ${status.model}` });
    expect(setup).toBe(false);
  });

  it("says off when the user turned it off, whatever else is wrong, and asks for no setup", () => {
    const { status, text, setup } = read(backendWith({ refine_enabled: false }, RETIRED));
    expect(status).toEqual({ state: "off" });
    expect(text).toEqual({ label: "已关闭", detail: "直接写入识别原文" });
    expect(setup).toBe(false);
  });

  it("says that the built-in service stopped, and that recognition goes on", () => {
    const { status, text, setup } = read(backendWith({}, RETIRED));
    expect(status).toEqual({ state: "builtin_retired", issue: "builtin_retired" });
    expect(text.label).toBe("待配置 · 仅识别");
    expect(text.detail).toContain("语音识别不受影响");
    expect(setup).toBe(true);
  });

  it("names what the chosen service lacks, and that none is chosen in a build without any", () => {
    const missing = read(backendWith({ llm_provider: "groq" }));
    expect(missing.status).toMatchObject({
      state: "unconfigured",
      provider: "groq",
      issue: "key_missing",
    });
    expect(missing.text).toEqual({ label: "待配置 · 仅识别", detail: "Groq：缺少密钥" });
    expect(missing.setup).toBe(true);
    const none = read(backendWith({}, { builtIn: {} }));
    expect(none.status).toEqual({ state: "unconfigured", issue: "no_provider" });
    expect(none.text.detail).toBe("尚未选择 AI 服务，直接写入识别原文");
  });

  it("says that nothing is polished while the text is typed as it is spoken", () => {
    const state = backendWith({ llm_provider: "groq", output_mode: "live_inject" }, GROQ).peek();
    // The mode in effect counts: one that runs as a whole take is polished.
    state.engines.effective_output_mode = "whole_take";
    expect(polishStatus(state).state).toBe("ready");
    state.engines.effective_output_mode = "live_inject";
    const status = polishStatus(state);
    expect(status).toMatchObject({ state: "live_inject", provider: "groq" });
    expect(polishStatusText(status, zh).detail).toBe(
      "边说边输入时不润色，也不翻译。需要润色时，请将输出方式改为整段输出。",
    );
    state.engines.refine_enabled = false;
    expect(polishStatus(state).state).toBe("off");
  });

  it("names the fallback model that stands in, why, and when the chosen one is asked again", () => {
    const backend = backendWith(
      {
        llm_provider: "groq",
        llm_fallback: {
          enabled: true,
          on_outage: true,
          models: [
            { provider: "builtin", model: "" },
            { provider: "aliyun", model: "qwen-plus" },
          ],
        },
      },
      {
        ...RETIRED,
        providerKeys: [
          { provider: "groq", kind: "llm" },
          { provider: "aliyun", kind: "llm" },
        ],
      },
    );
    expect(read(backend).status.state).toBe("ready");
    backend.simulateQuotaExhausted("llm", 1_800_000_000_000);
    const { status, text } = read(backend);
    expect(status).toMatchObject({
      state: "stand_in",
      provider: "groq",
      // The built-in service is still listed first and is passed over.
      standIn: {
        used: { provider: "aliyun", model: "qwen-plus" },
        reason: "quota",
        retryAtMs: 1_800_000_000_000,
      },
    });
    expect(text.label).toBe("备用模型接替中");
    expect(text.detail).toMatch(
      /^首选模型 \S+ 额度已用完，正在使用备用模型 qwen-plus · .+ 起重新尝试首选模型$/,
    );
    backend.simulateServiceFailed("llm", 1_800_000_060_000);
    const failed = read(backend).status;
    expect(failed.standIn?.reason).toBe("outage");
    expect(polishStatusText(failed, en).detail).toMatch(/qwen-plus/);
  });

  it("reads the service alone for voice edit and the presets, which use it with the polish off", () => {
    const off = (engines: Partial<EngineSettings>, options?: MockBackendOptions) =>
      polishService(backendWith({ refine_enabled: false, ...engines }, options).peek().engines);
    expect(off({ llm_provider: "groq" }, GROQ).state).toBe("ready");
    expect(off({ llm_provider: "groq" })).toMatchObject({
      state: "unconfigured",
      provider: "groq",
    });
    expect(off({}, RETIRED).state).toBe("builtin_retired");
  });
});

// The home page said 「待配置 · 仅识别」 while the settings' search said 「自动润色 开」 and its services
// 「不可用：内置服务已停止提供」 of the same state.
describe("what every page says of one state", () => {
  const summary = (state: UiState, i18n = zh) => settingsSummary(["refine"], state, i18n);

  it("regression: on with nothing to run it is 待配置 everywhere, never 开 or 不可用", () => {
    const cases: [UiState, string, string][] = [
      [backendWith({}, RETIRED).peek(), "待配置", "内置 AI 润色已停止提供"],
      [backendWith({}, { builtIn: {} }).peek(), "待配置", "尚未选择 AI 服务"],
      [backendWith({ llm_provider: "groq" }).peek(), "Groq · 待配置", "Groq：缺少密钥"],
    ];
    for (const [state, service, why] of cases) {
      const text = polishStatusText(polishStatus(state), zh);
      expect(text.label).toBe("待配置 · 仅识别");
      expect(summary(state)).toBe(`AI 润色：${text.label}`);
      expect(settingValues.refineService(state, zh)).toBe(service);
      expect(serviceNote(state, "llm", zh)).toBe(text.detail);
      expect(text.detail).toContain(why);
    }
  });

  it("says the same in every language: no 'on' beside a service that is not set up", () => {
    for (const locale of LOCALES) {
      const i18n = createTranslator(locale);
      const state = backendWith({}, RETIRED).peek();
      const { label } = polishStatusText(polishStatus(state), i18n);
      expect(summary(state, i18n)).toBe(
        i18n.t("settings.summaryItem", { name: i18n.t("engines.refineToggle"), value: label }),
      );
      expect(serviceNote(state, "llm", i18n)).not.toContain(i18n.t("engines.issue.unavailable"));
    }
  });

  it("says 开 and names the service once one can run, and 关 when it is off", () => {
    const ready = backendWith({ llm_provider: "groq" }, GROQ).peek();
    expect(summary(ready)).toBe("AI 润色：开");
    expect(settingValues.refineService(ready, zh)).toMatch(/^Groq · \S+$/);
    expect(serviceNote(ready, "llm", zh)).toBeUndefined();
    expect(summary(backendWith({ refine_enabled: false }, RETIRED).peek())).toBe("AI 润色：关");
  });

  it("asks for a service while the switch or the scene in effect asks for the polish, and only then", () => {
    expect(polishGap(backendWith({}, RETIRED).peek())?.state).toBe("builtin_retired");
    expect(polishGap(backendWith({ llm_provider: "groq" }).peek())).toMatchObject({
      state: "unconfigured",
      provider: "groq",
    });
    expect(polishGap(backendWith({ llm_provider: "groq" }, GROQ).peek())).toBeUndefined();
    const off = phone();
    off.engines = backendWith({ refine_enabled: false }, RETIRED).peek().engines;
    expect(polishGap(off)).toBeUndefined();
    off.scenes = [scene({ overrides: { refine_enabled: true } })];
    off.settings.pinned_scene = "s1";
    expect(polishGap(off)?.state).toBe("builtin_retired");
  });

  it("a voice edit, a translation and a question miss a service whatever the switch says", () => {
    const missing = (engines: Partial<EngineSettings>, options?: MockBackendOptions) =>
      aiServiceMissing(backendWith(engines, options).peek().engines);
    expect(missing({ refine_enabled: false }, RETIRED)).toBe(true);
    expect(missing({ llm_provider: "groq" })).toBe(true);
    expect(missing({ llm_provider: "groq", refine_enabled: false }, GROQ)).toBe(false);
    expect(missing({ llm_provider: "groq", output_mode: "live_inject" }, GROQ)).toBe(false);
  });

  it("says nothing of the service before the core has reported", () => {
    const state = backendWith({}, RETIRED).peek();
    state.engines = { ...state.engines, providers: [] };
    expect(polishGap(state)).toBeUndefined();
    expect(settingValues.refineService(state, zh)).toBeUndefined();
    expect(serviceNote(state, "llm", zh)).toBeUndefined();
    expect(aiServiceMissing(state.engines)).toBe(false);
  });
});

function desktop(change: (state: UiState) => void = () => undefined): UiState {
  const state = new MockBackend().peek();
  change(state);
  return state;
}

function phone(change: (state: UiState) => void = () => undefined): UiState {
  const state = new MockBackend({ role: "phone" }).peek();
  change(state);
  return state;
}

describe("a scene and a fallback model that decide otherwise", () => {
  const take = (s: UiState, id: string) => {
    s.dictation.context = { app: { id: "code", name: "Code" }, scene: { id, name: "代码" } };
  };

  it("names the scene the newest take matched, when it decides otherwise", () => {
    const state = desktop((s) => {
      s.scenes = [scene()];
      take(s, "s1");
    });
    expect(polishStatus(state)).toMatchObject({
      state: "ready",
      scene: { on: false, from: "matched", scene: { id: "s1" } },
    });
    state.engines.refine_enabled = false;
    expect(polishStatus(state)).toMatchObject({ state: "off" });
    expect(polishStatus(state).scene).toBeUndefined();
    state.scenes = [scene({ overrides: { refine_enabled: true } })];
    expect(polishStatus(state)).toMatchObject({ state: "off", scene: { on: true } });
  });

  it("does not guess: no take yet, a scene that is gone or off, or one that leaves polish alone", () => {
    const base = (change: (s: UiState) => void) =>
      desktop((s) => {
        s.scenes = [scene()];
        change(s);
      });
    expect(polishStatus(base(() => undefined)).scene).toBeUndefined();
    expect(polishStatus(base((s) => take(s, "gone"))).scene).toBeUndefined();
    expect(
      polishStatus(
        base((s) => {
          s.scenes = [scene({ enabled: false })];
          take(s, "s1");
        }),
      ).scene,
    ).toBeUndefined();
    expect(
      polishStatus(
        base((s) => {
          s.scenes = [scene({ overrides: {} })];
          take(s, "s1");
        }),
      ).scene,
    ).toBeUndefined();
  });

  it("goes by the picked scene on a phone only", () => {
    const pin = (s: UiState) => {
      s.scenes = [scene({ enabled: false })];
      s.settings.pinned_scene = "s1";
    };
    expect(sceneInEffect(phone(pin))).toMatchObject({ from: "picked", scene: { id: "s1" } });
    expect(sceneInEffect(phone((s) => void (s.settings.pinned_scene = "gone")))).toBeUndefined();
    expect(sceneInEffect(desktop(pin))).toBeUndefined();
  });

  it("names the selected model, the one standing in for it and why", () => {
    const state = desktop((s) => {
      s.engines.llm_provider = "groq";
      s.engines.refine_model = "openai/gpt-oss-120b";
      s.engines.llm_fallback = {
        enabled: true,
        in_use: true,
        selected_retry_at_ms: 5000,
        selected_retry_reason: "quota",
        models: [{ provider: "deepseek", model: "deepseek-chat" }],
      } as never;
    });
    expect(standInOf(state.engines, "llm")).toEqual({
      selected: { provider: "groq", model: "openai/gpt-oss-120b" },
      used: { provider: "deepseek", model: "deepseek-chat" },
      reason: "quota",
      retryAtMs: 5000,
    });
    expect(standInOf({ ...state.engines, llm_fallback: undefined }, "llm")).toBeUndefined();
    expect(standInOf({ ...state.engines, llm_provider: undefined }, "llm")).toBeUndefined();
  });

  it("says in one line which model stands in and why, or what keeps the service from running", () => {
    const state = desktop((s) => {
      s.engines.asr_provider = "groq";
      s.engines.asr_model = "whisper-large-v3";
      s.engines.asr_ready = true;
      s.models = [{ id: "sensevoice-small", name: "SenseVoice Small" } as never];
      s.engines.asr_fallback = {
        enabled: true,
        in_use: true,
        selected_retry_at_ms: 5000,
        models: [{ provider: "local", model: "sensevoice-small" }],
      } as never;
    });
    const line = (reason?: string) => {
      state.engines.asr_fallback = {
        ...state.engines.asr_fallback,
        selected_retry_reason: reason,
      } as never;
      return serviceNote(state, "asr", zh);
    };
    // A local model is named as the library names it.
    expect(line("quota")).toMatch(
      /^首选模型 whisper-large-v3 额度已用完，正在使用备用模型 SenseVoice Small · .+ 起重新尝试首选模型$/,
    );
    expect(line("outage")).toMatch(/服务出错/);
    expect(line()).toMatch(/暂不可用/);
    expect(standInText(state, "asr", zh)).toBe(serviceNote(state, "asr", zh));
    // The service itself comes first: it does not run at all.
    state.engines.asr_ready = false;
    state.engines.asr_issue = "key_missing";
    expect(serviceNote(state, "asr", zh)).toBe("不可用：缺少密钥");
    state.engines.asr_issue = undefined;
    expect(serviceNote(state, "asr", zh)).toMatch(/^不可用：/);
    // Nothing to say while it runs.
    state.engines = desktop().engines;
    expect(serviceNote(state, "llm", zh)).toBeUndefined();
  });
});

describe("mirrorPolishStatus", () => {
  const groq = { ...mockMirrorProfile(), refine_enabled: true, llm_provider: "groq" as const };
  const words = (profile: typeof groq) => polishStatusText(mirrorPolishStatus(profile), zh);

  it("says what the computer's service lacks", () => {
    expect(mirrorPolishStatus(groq).state).toBe("ready");
    expect(words({ ...groq, refine_issue: "key_missing" })).toEqual({
      label: "待配置 · 仅识别",
      detail: "Groq：缺少密钥",
    });
    expect(words({ ...groq, refine_issue: "builtin_retired" }).detail).toMatch(/已停止提供/);
    // Off is the user's choice, whatever the service lacks.
    expect(
      mirrorPolishStatus({ ...groq, refine_enabled: false, refine_issue: "key_missing" }).state,
    ).toBe("off");
  });

  it("knows only a missing service of a computer that sends no reason", () => {
    const { llm_provider: _, ...none } = groq;
    expect(polishStatusText(mirrorPolishStatus(none), zh).detail).toMatch(/^尚未选择 AI 服务/);
    expect(mirrorPolishStatus({ ...none, refine_enabled: false })).toEqual({ state: "off" });
  });
});
