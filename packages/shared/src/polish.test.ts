// The AI polish on the pages (docs/dictation.md §3.19): the services ready to take over from the
// built-in one, and the one thing to say about what the polish does now.
import { describe, expect, it } from "vitest";
import { createTranslator } from "./i18n";
import { MockBackend, type MockBackendOptions } from "./mock-backend";
import {
  configuredPolishServices,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
} from "./polish";
import { type EngineSettings, defaultEngineSettings } from "./schema";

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

describe("polishStatus", () => {
  const zh = createTranslator("zh-CN").t;
  const en = createTranslator("en").t;
  const read = (backend: MockBackend) => {
    const status = polishStatus(backend.peek().engines);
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
    expect(text).toEqual({ label: "已关闭", detail: "直接插入识别原文" });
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
    expect(none.text.detail).toBe("尚未选择 AI 服务，直接插入识别原文");
  });

  it("says that nothing is polished while the text is typed as it is spoken", () => {
    const status = polishStatus({
      ...backendWith({ llm_provider: "groq" }, GROQ).peek().engines,
      effective_output_mode: "live_inject",
    });
    expect(status).toMatchObject({ state: "live_inject", provider: "groq" });
    expect(polishStatusText(status, zh).detail).toContain("整段输出");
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
      standIn: { provider: "aliyun", model: "qwen-plus" },
      reason: "quota",
      retryAtMs: 1_800_000_000_000,
    });
    expect(text).toEqual({
      label: "候补模型接替中",
      detail: "Groq的额度已用完，当前使用 阿里云百炼 · qwen-plus",
    });
    backend.simulateServiceFailed("llm", 1_800_000_060_000);
    const failed = read(backend).status;
    expect(failed.reason).toBe("outage");
    expect(polishStatusText(failed, en).detail).toMatch(/^Groq failed; .+ · qwen-plus is in use$/);
  });
});
