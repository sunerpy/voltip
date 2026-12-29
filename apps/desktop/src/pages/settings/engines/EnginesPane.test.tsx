import {
  type ProviderId,
  type ServiceKind,
  createTranslator,
  defaultEngineSettings,
  engineReady,
  providerStatus,
} from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_DICTATION_TEXT,
  MOCK_ENGINE_BUILTIN,
  MOCK_MODEL_CATALOGUE,
  MOCK_MODEL_FILE,
  MOCK_REFINE_MS,
  MOCK_MODEL_TICK_MS,
  MOCK_MODEL_TICKS,
  MOCK_MODELS_ROOT,
  MOCK_PROBE_MS,
  MOCK_GPU_HARDWARE,
  MOCK_MEDICAL_MODEL_ID,
  MOCK_STREAMING_MODEL_ID,
  MOCK_TERMS_PAGES,
  MockBackend,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../../test/render";
import {
  activateLocalModel,
  applyProviderDraft,
  checkProviderDraft,
  downloadFraction,
  formatBytes,
  languageSummary,
  livePreviewState,
  livePreviewStateText,
  modelAction,
  modelChoices,
  modelDescription,
  modelEngineLabel,
  modelStateCell,
  offlineModelsByTier,
  probeText,
  providerDraft,
  providersFor,
  serviceTarget,
  streamingModel,
  withProvider,
} from "./helpers";
import { gpuLabel, threadChoices } from "./LocalCompute";

const FIXED_WIDTH = /(^|\s)w-\[\d+px\]/;
const FIXED_HEIGHT = /(^|\s)h-\[\d+px\]/;
const PX_GRID_COLUMN = /grid-cols-\[[^\]]*\d+px/;
const SENSE_VOICE_BYTES = 239_549_735;

type User = ReturnType<typeof userEvent.setup>;

/** The page the model panes live on (AI 与模型, a page of the main layout since 2026-09-28). */
function modelsPage() {
  return screen.getByRole("main");
}

function modelCard(name: string) {
  return within(screen.getByTestId("local-models")).getByRole("article", { name });
}

function providerCard(kind: ServiceKind, id: ProviderId) {
  return screen.getByTestId(`provider-${kind}-${id}`);
}

/** The drawer a provider card opens: the provider's settings. */
function providerDetail(kind: ServiceKind, id: ProviderId) {
  return screen.getByTestId(`provider-${kind}-${id}-detail`);
}

/** AI 与模型's tab by its name, reached like a user would: Esc closes a settings dialog over the
 *  page, and the sidebar opens the page from anywhere else. */
async function openTab(user: User, name: string) {
  if (screen.queryByRole("dialog", { name: /^(设置|Settings)$/ }) !== null)
    await user.keyboard("{Escape}");
  if (screen.queryByRole("tab", { name }) === null) {
    await user.click(await screen.findByRole("button", { name: /^(AI 与模型|AI and models)$/ }));
  }
  await user.click(await screen.findByRole("tab", { name }));
  await screen.findByRole("tab", { name, selected: true });
}

/** 设置 › 说话 (docs/frontend.md §4), where the recognition language, the script, the output
 *  mode and the live preview are set: 语音模型 leads there. */
async function openOptions(user: User) {
  if (screen.queryByTestId("speech-options-link") === null) await openTab(user, "语音模型");
  await user.click(await screen.findByTestId("speech-options-link"));
  await screen.findByTestId("speak-pane");
}

/** 设置 › AI 与模型, where the switch, the output language and the presets are: 润色与问答模型 leads there. */
async function openPolish(user: User) {
  await openTab(user, "润色与问答模型");
  await user.click(await screen.findByTestId("ai-polish-link"));
  await screen.findByTestId("part-polish");
}

/** Opens a provider's drawer with a click on its card, as a user would; the drawer. */
async function openCard(user: User, kind: ServiceKind, id: ProviderId) {
  const card = await screen.findByTestId(`provider-${kind}-${id}`);
  if (card.getAttribute("data-open") !== "true") {
    const open = card.querySelector("button[aria-haspopup='dialog']");
    if (!(open instanceof HTMLElement)) throw new Error(`no way to open ${id}`);
    await user.click(open);
  }
  return screen.findByTestId(`provider-${kind}-${id}-detail`);
}

async function openLocalCard(user: User) {
  await openCard(user, "asr", "local");
  await screen.findByTestId("local-models");
}

describe("Settings · 语音模型 / 润色与问答模型（服务商卡片）", () => {
  it("regression: the local card's 运行设备 writes device, GPU and threads through settings_patch_engines, and offers a GPU only when the build has one (docs/dictation.md section 10.6)", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ hardware: MOCK_GPU_HARDWARE });
    renderApp({ path: "/speech", backend });
    await openLocalCard(user);
    const compute = await screen.findByTestId("local-compute");
    expect(compute).toHaveAttribute("data-device", "auto");
    const device = within(compute).getByRole("radiogroup", { name: "设备" });
    expect(
      within(compute).getByText("自动：有 GPU 时用 GPU，GPU 不可用时退回 CPU。"),
    ).toBeInTheDocument();
    await user.click(within(device).getByRole("radio", { name: "GPU" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_device).toBe("gpu");
    });
    expect(backend.peek().settings.engines.local_gpu).toBe("Vulkan0");
    const which = within(compute).getByRole("combobox", { name: "使用的 GPU" });
    expect(
      within(which)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["NVIDIA L40S · 45 GB 显存", "Intel UHD Graphics 770 · 集成显卡"]);
    await user.selectOptions(which, "Vulkan1");
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_gpu).toBe("Vulkan1");
    });
    const threads = within(compute).getByRole("combobox", { name: "CPU 线程数" });
    expect(within(compute).getAllByText("CPU 线程数")).toHaveLength(1);
    expect(within(compute).getAllByText("使用的 GPU")).toHaveLength(1);
    expect(
      within(threads)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["自动（由模型决定）", "1", "2", "4", "8", "16"]);
    expect(within(compute).getByText("这台电脑有 16 个逻辑处理器。")).toBeInTheDocument();
    await user.selectOptions(threads, "4");
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_threads).toBe(4);
    });
    await user.selectOptions(threads, "auto");
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_threads).toBeUndefined();
    });
    await user.click(within(device).getByRole("radio", { name: "CPU" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_device).toBe("cpu");
    });
    expect(within(compute).queryByRole("combobox", { name: "使用的 GPU" })).toBeNull();
  });

  it("regression: a CPU-only build says the models run on the CPU and never offers the GPU", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    await openLocalCard(user);
    const compute = await screen.findByTestId("local-compute");
    expect(
      within(compute).getByText(
        "未找到本地模型可用的 GPU（Windows 和 Linux 需要支持 Vulkan 的显卡驱动），模型将在 CPU 上运行。",
      ),
    ).toBeInTheDocument();
    expect(within(compute).getByRole("radio", { name: "GPU" })).toBeDisabled();
    expect(threadChoices(8)).toEqual([1, 2, 4, 8]);
    expect(threadChoices(6)).toEqual([1, 2, 4, 6]);
    expect(threadChoices(0)).toEqual([]);
    // Regression: the core refuses more than MAX_LOCAL_THREADS (256); a bigger machine is offered
    // no count the save would reject.
    expect(threadChoices(256)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256]);
    expect(threadChoices(384)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256]);
    expect(
      gpuLabel(
        { name: "Metal", description: "", kind: "metal", memory_mb: 0, integrated: false },
        (k) => k,
      ),
    ).toBe("Metal · metal");
  });

  it("regression: /engines and the old settings groups open the 语音模型 page, no dialog", async () => {
    for (const path of ["/engines", "/settings/speech", "/settings/engine"]) {
      const { unmount } = renderApp({ path });
      const page = await screen.findByTestId("page-speech");
      expect(screen.getByRole("tab", { name: "语音模型", selected: true })).toBeInTheDocument();
      expect(within(page).getByTestId("speech-pane")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
      expect(screen.queryByTestId("page-background")).toBeNull();
      unmount();
    }
  });

  it("regression: the old /settings/refine deep link lands on the 润色与问答模型 page", async () => {
    for (const path of ["/settings/refine", "/ai"]) {
      const { unmount } = renderApp({ path });
      const page = await screen.findByTestId("page-ai");
      expect(within(page).getByTestId("ai-pane")).toBeInTheDocument();
      expect(
        screen.getByRole("tab", { name: "润色与问答模型", selected: true }),
      ).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
      unmount();
    }
  });

  it("lists the recognition providers as cards in catalogue order, those never set up under 更多服务商, the one in use tinted and marked 使用中", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    const list = await screen.findByRole("list", { name: "语音识别服务商" });
    const names = (cards: HTMLElement[]) => cards.map((c) => c.getAttribute("aria-label"));
    expect(names(within(list).getAllByRole("article"))).toEqual(["内置服务", "本机"]);
    expect(screen.getByRole("heading", { name: "更多服务商" })).toBeInTheDocument();
    // The desktop starts with six choices. Check the entire ordered catalogue after expanding it.
    const showAll = screen.getByRole("button", { name: "查看全部" });
    expect(showAll).toHaveAttribute("aria-expanded", "false");
    await user.click(showAll);
    expect(showAll).toHaveAttribute("aria-expanded", "true");
    expect(
      names(within(screen.getByRole("list", { name: "更多服务商" })).getAllByRole("article")),
    ).toEqual([
      "OpenAI",
      "Groq",
      "xAI Grok",
      "Mistral AI",
      "硅基流动",
      "阿里云百炼",
      "火山引擎豆包语音",
      "腾讯云语音识别",
      "讯飞语音听写",
      "讯飞实时语音转写",
      "百度智能云语音",
      "阶跃星辰",
      "智谱 GLM",
      "小米 MiMo",
      "自定义接口",
    ]);
    const builtin = providerCard("asr", "builtin");
    expect(builtin).toHaveAttribute("data-selected", "true");
    expect(within(builtin).getByText("使用中")).toBeInTheDocument();
    // Once: the badge says it, the card's foot does not repeat it.
    expect(within(builtin).queryByText("当前使用")).toBeNull();
    expect(within(builtin).queryByRole("button", { name: "设为当前" })).toBeNull();
    expect(within(builtin).getByText("随应用提供，无需密钥")).toBeInTheDocument();
    // A vendor nobody set up says so quietly, under the host its requests would go to; nothing is
    // open until a card is clicked.
    const groq = providerCard("asr", "groq");
    expect(within(groq).getByText("未配置")).toHaveAttribute("data-tone", "muted");
    expect(within(groq).getByText("api.groq.com")).toBeInTheDocument();
    expect(within(groq).getByText("whisper-large-v3-turbo")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(providerCard("asr", "local")).getByText("在这台电脑上运行")).toBeInTheDocument();
    // The built-in service's drawer explains itself.
    const detail = await openCard(user, "asr", "builtin");
    expect(within(detail).getByText(/内置服务的地址和密钥已包含在应用中/)).toBeInTheDocument();
    // The card in use says 使用中, and the title bar has its model: no 「当前：…」 over the cards too.
    expect(within(builtin).getByText("使用中")).toBeInTheDocument();
    expect(modelsPage()).not.toHaveTextContent("当前：");
    expect(screen.getByTestId("privacy-asr")).toHaveTextContent("音频发送到内置服务");
    // No provider card for services a provider does not offer.
    expect(screen.queryByTestId("provider-asr-deepseek")).toBeNull();
    expect(screen.queryByTestId("provider-asr-ollama")).toBeNull();
    expect(modelsPage().textContent).not.toMatch(/计划中|尚未接入|示例/);
  });

  it("docs/dictation.md section 30.5: 试识别 recognises the newest kept recording and shows what a take would get, delivering nothing", async () => {
    const user = userEvent.setup();
    const recording = {
      id: "r1",
      at_ms: 1_758_699_000_000,
      duration_ms: 4200,
      bytes: 134_444,
      status: { kind: "cancelled" as const },
    };
    const { backend } = renderApp({
      path: "/speech",
      mock: { history: [], audioCache: [recording] },
    });
    const trial = await screen.findByTestId("recognition-trial");
    expect(trial).toHaveTextContent("录音时长 4.2 s");
    await user.click(within(trial).getByRole("button", { name: "用最近一条录音试识别" }));
    expect(within(trial).getByRole("button", { name: "正在识别…" })).toBeDisabled();
    const result = await within(trial).findByTestId(
      "recognition-trial-result",
      {},
      { timeout: (MOCK_ASR_MS + MOCK_REFINE_MS) * 4 },
    );
    expect(within(result).getByText(MOCK_DICTATION_TEXT)).toHaveAttribute("data-user-text");
    expect(result).toHaveTextContent(`识别服务内置服务 · ${backend.peek().engines.asr_model}`);
    expect(result).toHaveTextContent(`识别耗时${MOCK_ASR_MS} ms`);
    // The dictionary is empty: no glossary went out.
    expect(result).toHaveTextContent("术语表没有发给识别服务");
    expect(result).toHaveTextContent(`AI 润色内置服务 · ${backend.peek().engines.refine_model}`);
    expect(within(trial).getByRole("button", { name: "用最近一条录音试识别" })).toBeEnabled();
    // Shown here only: no entry, and the take's state was left alone.
    expect(backend.peek().history_recent).toEqual([]);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
  });

  it("regression: docs/dictation.md section 30.5: 试识别 in 边说边输入 is not cleaned up, and says why", async () => {
    const user = userEvent.setup();
    const recording = {
      id: "r1",
      at_ms: 1_758_699_000_000,
      duration_ms: 4200,
      bytes: 134_444,
      status: { kind: "cancelled" as const },
    };
    const { backend } = renderApp({
      path: "/speech",
      mock: {
        history: [],
        audioCache: [recording],
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
        engines: { effective_output_mode: "live_inject" },
      },
    });
    expect(backend.peek().settings.engines.refine_enabled).toBe(true);
    const trial = await screen.findByTestId("recognition-trial");
    await user.click(within(trial).getByRole("button", { name: "用最近一条录音试识别" }));
    const result = await within(trial).findByTestId(
      "recognition-trial-result",
      {},
      { timeout: MOCK_ASR_MS * 4 },
    );
    expect(result).toHaveTextContent("AI 润色边说边输入时不润色");
    expect(result).not.toHaveTextContent("未开启");
  });

  it("docs/dictation.md section 30.5: 试识别 is off, and says why, while no recording can be tried; a failure says why too", async () => {
    const recording = {
      id: "r1",
      at_ms: 1_758_699_000_000,
      duration_ms: 4200,
      bytes: 134_444,
      status: { kind: "cancelled" as const },
    };
    const long = { ...recording, id: "long", duration_ms: 300_000, format: "opus" as const };
    const cases: [Parameters<typeof renderApp>[0], string][] = [
      [{ path: "/speech", mock: { history: [], audioCache: [] } }, "录音缓存中没有可用的录音"],
      // A long take is not tried.
      [{ path: "/speech", mock: { history: [], audioCache: [long] } }, "录音缓存中没有可用的录音"],
      [
        {
          path: "/speech",
          mock: {
            history: [],
            settings: { audio_cache: { enabled: false, keep: 20, max_mb: 200 } },
          },
        },
        "开启「在本机保留录音」",
      ],
      [
        {
          path: "/speech",
          mock: {
            history: [],
            audioCache: [recording],
            settings: { history: { enabled: false, keep: 200 } },
          },
        },
        "开启「保存听写历史」和「在本机保留录音」",
      ],
    ];
    for (const [options, why] of cases) {
      const view = renderApp(options);
      const trial = await screen.findByTestId("recognition-trial");
      expect(within(trial).getByRole("button", { name: "用最近一条录音试识别" })).toBeDisabled();
      expect(trial).toHaveTextContent(why);
      view.unmount();
    }
    // A recogniser that cannot run: the failure says why, in place.
    const user = userEvent.setup();
    renderApp({
      path: "/speech",
      mock: {
        history: [],
        audioCache: [recording],
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      },
    });
    const trial = await screen.findByTestId("recognition-trial");
    await user.click(within(trial).getByRole("button", { name: "用最近一条录音试识别" }));
    expect(await within(trial).findByRole("alert")).toHaveTextContent("识别服务出错：");
  });

  it("docs/dictation.md section 30.6: under the recognition cards, whether the service in use receives the glossary", async () => {
    const entry = {
      id: "00000000-0000-4000-8000-0000000000d1",
      term: "Voltip",
      heard_as: [],
      enabled: true,
      source: { kind: "manual" as const },
      created_at_ms: 1,
      updated_at_ms: 1,
    };
    const cases: [Parameters<typeof renderApp>[0], string][] = [
      // The built-in service takes it as its prompt.
      [{ path: "/speech", mock: { dictionary: [entry] } }, "当前识别服务会收到术语表。"],
      [
        { path: "/speech", mock: { dictionary: [{ ...entry, enabled: false }] } },
        "没有启用的词条，目前不会向识别服务发送术语表。",
      ],
      [
        {
          path: "/speech",
          mock: {
            dictionary: [entry],
            settings: { engines: { ...defaultEngineSettings(), asr_provider: "local" } },
          },
        },
        "本地模型不接收术语表，词典只在识别之后纠正。",
      ],
      [
        {
          path: "/speech",
          mock: {
            dictionary: [entry],
            providerKeys: [{ provider: "aliyun", kind: "asr" }],
            settings: {
              engines: {
                ...defaultEngineSettings(),
                asr_provider: "aliyun",
                providers: { aliyun: { asr_model: "qwen3-asr-flash" } },
              },
            },
          },
        },
        "当前识别服务不接收术语表，词典只在识别之后纠正。",
      ],
    ];
    for (const [options, sentence] of cases) {
      const { unmount } = renderApp(options);
      expect(await screen.findByTestId("glossary-note")).toHaveTextContent(sentence);
      unmount();
    }
  });

  it("regression: docs/dictation.md section 30.6: with no enabled entry, an enabled built-in scene's terms still go out in its applications, and the note says so", async () => {
    const preview = new MockBackend();
    const coding = preview.peek().scenes.find((s) => s.builtin === "coding");
    preview.destroy();
    if (!coding) throw new Error("the 编程 scene");
    const { backend } = renderApp({
      path: "/speech",
      mock: { dictionary: [], scenes: [{ ...coding, enabled: true }] },
    });
    expect(backend.peek().engines.glossary).toBe("prompt");
    expect(await screen.findByTestId("glossary-note")).toHaveTextContent(
      "词典没有启用的词条；在已启用的内置场景里，当前识别服务会收到该场景的术语表。",
    );
  });

  it("regression: the built-in service's host is never shown, in the pane, the title bar or the state", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await screen.findByTestId("providers-asr");
    await openTab(user, "润色与问答模型");
    await screen.findByTestId("providers-llm");
    const everything = [
      document.body.textContent ?? "",
      JSON.stringify(backend.peek().engines),
      [...document.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).join(" "),
    ].join(" ");
    expect(everything).not.toMatch(/voltip\.example|https?:\/\/[^ ]*builtin/);
    expect(backend.peek().engines.asr_host).toBe("");
    expect(backend.peek().engines.refine_host).toBe("");
    expect(providerStatus(backend.peek().engines, "builtin")?.asr?.base_url).toBeUndefined();
  });

  it("设为当前 switches the recognition provider; a vendor needs its key, which goes to provider_key_set and is never echoed", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await screen.findByTestId("provider-asr-groq");
    // Without its key the card leads to the key field; nothing is switched.
    await user.click(within(providerCard("asr", "groq")).getByRole("button", { name: "填写密钥" }));
    let detail = await screen.findByTestId("provider-asr-groq-detail");
    expect(backend.peek().settings.engines).toEqual(defaultEngineSettings());
    expect(engineReady(backend.peek().engines)).toBe(true);
    let form = within(detail).getByTestId("provider-form");
    // The key field opens empty and stays a password field; saving without a key is refused.
    let key = within(form).getByLabelText("API 密钥");
    expect(key).toHaveFocus();
    expect(key).toHaveValue("");
    expect(key).toHaveAttribute("type", "password");
    expect(key).toHaveAttribute("placeholder", "尚未设置");
    expect(within(form).getByText("Groq 的语音识别与 AI 润色共用此密钥。")).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(within(form).getByTestId("provider-problem")).toHaveTextContent("请填写 API 密钥");
    await user.type(key, "gsk_secret_value_1234");
    await user.click(within(form).getByRole("button", { name: "显示密钥" }));
    expect(key).toHaveAttribute("type", "text");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/已保存 · Groq · 密钥已写入系统钥匙串/)).toBeInTheDocument();
    // Written: the drawer closed. The card can be switched to now, and the message takes it back.
    expect(screen.queryByTestId("provider-form")).toBeNull();
    const switchTo = async () => {
      await user.click(
        within(providerCard("asr", "groq")).getByRole("button", { name: "设为当前" }),
      );
      expect(await screen.findByText("已切换到 Groq")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        asr_provider: "groq",
      });
    };
    await switchTo();
    await user.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    });
    await switchTo();
    expect(engineReady(backend.peek().engines)).toBe(true);
    const groq = providerCard("asr", "groq");
    expect(groq).toHaveAttribute("data-selected", "true");
    expect(within(groq).getByText("whisper-large-v3-turbo")).toBeInTheDocument();
    // Opened again, the drawer holds the saved state.
    detail = await openCard(user, "asr", "groq");
    form = within(detail).getByTestId("provider-form");
    key = within(form).getByLabelText("API 密钥");
    // In use and able to run: the card and the drawer say 使用中 and nothing else.
    expect(within(groq).queryByText("缺少密钥")).toBeNull();
    expect(within(detail).queryByText("缺少密钥")).toBeNull();
    expect(within(detail).getByText("使用中")).toBeInTheDocument();
    expect(within(form).getByTestId("provider-key-state")).toHaveTextContent("已设置");
    expect(key).toHaveValue("");
    expect(key).toHaveAttribute("placeholder", "已保存 · 留空则不改");
    expect(screen.getByTestId("privacy-asr")).toHaveTextContent("音频发送到 api.groq.com");
    // The key went only to provider_key_set; nothing in the UI or the state carries it.
    expect(JSON.stringify(backend.peek())).not.toContain("gsk_secret_value_1234");
    expect(document.body.textContent).not.toContain("gsk_secret_value_1234");
    // Deleting the key puts the card back to 缺少密钥.
    await user.click(within(form).getByRole("button", { name: "删除密钥" }));
    await waitFor(() => {
      expect(engineReady(backend.peek().engines)).toBe(false);
    });
    expect(within(groq).getByText("缺少密钥")).toBeInTheDocument();
    // 获取密钥 opens the vendor's page through the shell (the webview names the provider only).
    await user.click(within(form).getByRole("button", { name: "获取密钥" }));
    expect(backend.consolesOpened).toEqual(["groq"]);
  });

  it("the model select offers the presets, then what 测试连接 listed, then any other model id", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({
        path: "/speech",
        mock: { probeModels: { openai: ["whisper-2", "gpt-transcribe"] } },
      });
      const detail = await openCard(user, "asr", "openai");
      const form = within(detail).getByTestId("provider-form");
      const select = within(form).getByLabelText("模型");
      expect(
        within(select)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1", "其他模型…"]);
      // No key yet: the probe is refused before any request.
      await user.click(within(form).getByRole("button", { name: "测试连接" }));
      await waitFor(() => {
        expect(within(form).getByTestId("probe-result")).toHaveTextContent("请先填写 API 密钥");
      });
      // With the key typed in the form (not saved): the provider's list joins the select.
      await user.type(within(form).getByLabelText("API 密钥"), "sk-draft");
      await user.click(within(form).getByRole("button", { name: "测试连接" }));
      act(() => {
        vi.advanceTimersByTime(MOCK_PROBE_MS);
      });
      await waitFor(() => {
        expect(within(form).getByTestId("probe-result")).toHaveTextContent(
          `连接正常 · 2 个模型 · ${MOCK_PROBE_MS} ms`,
        );
      });
      // docs/dictation.md §3.3: the provider's models follow 其他模型…, headed with the count
      // 测试连接 reported; a suggested model it lists shows twice.
      expect(
        within(select)
          .getAllByRole("group")
          .map((g) => g.getAttribute("label")),
      ).toEqual(["服务商提供（2）"]);
      expect(
        within(within(select).getByRole("group", { name: "服务商提供（2）" }))
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["gpt-transcribe", "whisper-2"]);
      expect(
        within(select)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual([
        "gpt-transcribe",
        "gpt-4o-mini-transcribe",
        "whisper-1",
        "其他模型…",
        "gpt-transcribe",
        "whisper-2",
      ]);
      await user.selectOptions(select, "whisper-2");
      // 其他模型… opens a free field.
      await user.selectOptions(select, "__other__");
      const custom = within(form).getByLabelText("模型 ID");
      await user.type(custom, "my-asr");
      await user.click(within(form).getByRole("button", { name: "保存" }));
      await waitFor(() => {
        expect(backend.peek().settings.engines.providers?.openai?.asr_model).toBe("my-asr");
      });
      // The draft key was saved with it; nothing leaked.
      expect(JSON.stringify(backend.log)).not.toContain("sk-draft");
      // 恢复默认 clears the overrides (the key stays), in the drawer opened again after the save.
      await waitFor(() => {
        expect(screen.queryByTestId("provider-form")).toBeNull();
      });
      const again = await openCard(user, "asr", "openai");
      await user.click(within(again).getByRole("button", { name: "恢复默认" }));
      await waitFor(() => {
        expect(backend.peek().settings.engines.providers).toBeUndefined();
      });
      expect(providerStatus(backend.peek().engines, "openai")?.asr?.key.set).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a custom endpoint needs an http(s) address and takes an optional key; the built-in key never follows it", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    const detail = await openCard(user, "asr", "custom");
    const card = () => providerCard("asr", "custom");
    expect(within(card()).getByText("未配置")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "填写接口地址" })).toBeInTheDocument();
    expect(within(card()).getByText("OpenAI 兼容接口")).toBeInTheDocument();
    const form = within(detail).getByTestId("provider-form");
    expect(within(form).getByLabelText("API 密钥（可选）")).toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: "获取密钥" })).toBeNull();
    // No presets: the model is a free field right away.
    const model = within(form).getByLabelText("模型 ID");
    await user.type(model, "whisper-large-v3");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(within(form).getByTestId("provider-problem")).toHaveTextContent("请填写接口地址");
    const url = within(form).getByLabelText("接口地址");
    await user.type(url, "asr.corp.local");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    expect(within(form).getByTestId("provider-problem")).toHaveTextContent(
      "接口地址须以 http:// 或 https:// 开头",
    );
    await user.clear(url);
    await user.type(url, "http://192.168.1.20:8000/v1");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.providers?.custom).toEqual({
        asr_model: "whisper-large-v3",
        asr_url: "http://192.168.1.20:8000/v1",
      });
    });
    expect(within(card()).getByText("就绪")).toBeInTheDocument();
    // The card names the address now, by its host.
    expect(within(card()).getByText("192.168.1.20:8000")).toBeInTheDocument();
    // 设为当前 in the drawer saves what it holds and switches; the drawer closes.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const again = await openCard(user, "asr", "custom");
    await user.click(within(again).getByRole("button", { name: "保存并设为当前" }));
    await waitFor(() => {
      expect(backend.peek().engines.asr_provider).toBe("custom");
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(backend.peek().engines.asr_host).toBe("192.168.1.20");
    expect(screen.getByTestId("privacy-asr")).toHaveTextContent("音频发送到 192.168.1.20");
    expect(providerStatus(backend.peek().engines, "custom")?.asr?.key).toEqual({
      set: false,
      source: "none",
    });
  });

  it("文本润色 lists the polish providers with the refine switch; switching provider and toggling write settings_patch_engines", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await openTab(user, "润色与问答模型");
    await screen.findByRole("list", { name: "AI 润色服务商" });
    // The desktop starts with six choices. Check the entire ordered catalogue after expanding it.
    const showAll = screen.getByRole("button", { name: "查看全部" });
    expect(showAll).toHaveAttribute("aria-expanded", "false");
    await user.click(showAll);
    expect(showAll).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("article").map((c) => c.getAttribute("aria-label"))).toEqual([
      "内置服务",
      "OpenAI",
      "Groq",
      "Google AI Studio",
      "xAI Grok",
      "Mistral AI",
      "硅基流动",
      "阿里云百炼",
      "DeepSeek",
      "Kimi",
      "智谱 GLM",
      "火山方舟",
      "腾讯混元",
      "小米 MiMo",
      "OpenRouter",
      "TrustedRouter",
      "Ollama",
      "自定义接口",
    ]);
    expect(within(providerCard("llm", "builtin")).getByText("使用中")).toBeInTheDocument();
    // The service in use was named four times on this page: by the title bar, in a row of its own, in
    // 「当前：…」 and by its card. Now the first and the last do.
    expect(modelsPage()).not.toHaveTextContent("当前：");
    expect(screen.queryByTestId("polish-service")).toBeNull();
    expect(screen.getByTestId("privacy-llm")).toHaveTextContent("文本发送到内置服务");
    // Ollama: no key at all, but a model must be chosen.
    const detail = await openCard(user, "llm", "ollama");
    const ollama = providerCard("llm", "ollama");
    expect(within(ollama).getByText("未配置")).toBeInTheDocument();
    expect(within(ollama).getByText("127.0.0.1:11434")).toBeInTheDocument();
    expect(within(detail).queryByLabelText(/API 密钥/)).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    // The switch itself is in 设置 › AI 与模型; the page says how it stands and leads there.
    expect(screen.queryByRole("switch", { name: /已开启/ })).toBeNull();
    expect(screen.getByTestId("ai-polish-link")).toHaveTextContent("AI 润色：开");
    await openPolish(user);
    await user.click(screen.getByRole("switch", { name: /已开启/ }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(screen.getByRole("switch", { name: /已关闭/ })).not.toBeChecked();
    await openTab(user, "润色与问答模型");
    expect(screen.getByTestId("ai-polish-link")).toHaveTextContent("AI 润色：关");
    await user.click(
      within(providerCard("llm", "deepseek")).getByRole("button", { name: "填写密钥" }),
    );
    const deepseek = within(await screen.findByTestId("provider-llm-deepseek-detail"));
    await user.type(deepseek.getByLabelText("API 密钥"), "sk-test");
    await user.click(deepseek.getByRole("button", { name: "保存并设为当前" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_provider).toBe("deepseek");
    });
    expect(backend.peek().engines.refine_issue).toBeUndefined();
    // The title bar's AI 润色 switch follows the same core state.
    expect(screen.getByTestId("polish-toggle")).toHaveAttribute("aria-pressed", "false");
  });

  it("regression: the insert setting lives only in Settings › Speaking, as the recognition language does, not on the models page", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    await screen.findByTestId("speech-options-link");
    for (const name of ["语音模型", "润色与问答模型"]) {
      await openTab(user, name);
      expect(screen.queryByText("写入位置")).toBeNull();
      expect(screen.queryByRole("radio", { name: "仅复制到剪贴板" })).toBeNull();
      expect(screen.queryByRole("radio", { name: "粘贴到光标处" })).toBeNull();
      expect(screen.queryByLabelText("识别语言")).toBeNull();
    }
    await openOptions(user);
    expect(screen.getAllByLabelText("识别语言")).toHaveLength(1);
    expect(screen.getAllByRole("radio", { name: "仅复制到剪贴板" })).toHaveLength(1);
  });

  it("识别语言与文字 writes the recognition language with the rest of the block unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await openOptions(user);
    // The row names the select once: no second 识别语言 caption above it (screenshots 2026-09-28).
    await screen.findByLabelText("识别语言");
    expect(screen.getAllByText("识别语言")).toHaveLength(1);
    await user.selectOptions(screen.getByLabelText("识别语言"), "zh");
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        language: "zh",
      });
    });
    await user.selectOptions(screen.getByLabelText("识别语言"), "");
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual(defaultEngineSettings());
    });
  });

  it("regression: on-device readiness follows the library — the card and the title bar agree", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/speech",
      backend: new MockBackend({
        settings: {
          engines: {
            ...defaultEngineSettings(),
            asr_provider: "local",
            local_model: "paraformer-zh",
          },
        },
      }),
    });
    const card = await screen.findByTestId("provider-asr-local");
    expect(engineReady(backend.peek().engines)).toBe(false);
    expect(within(card).getByText("模型未下载")).toBeInTheDocument();
    expect(within(card).getByText("轻量 · 中文")).toBeInTheDocument();
    await openLocalCard(user);
    expect(within(providerDetail("asr", "local")).getByText("模型未下载")).toBeInTheDocument();
    const readout = screen.getByTestId("quick-switches");
    expect(within(readout).getByText("轻量 · 中文")).toBeInTheDocument();
    expect(within(readout).getByTestId("title-bar-readout-badge")).toHaveTextContent("本机");
    expect(within(readout).getByTitle("本机 · 轻量 · 中文 · 模型未下载")).toBeInTheDocument();
    expect(readout.querySelector("[data-tone='warn']")).not.toBeNull();
    act(() => {
      backend.publish({
        type: "engines",
        ...backend.peek().engines,
        local_ready: true,
        asr_ready: true,
        asr_issue: undefined,
      });
    });
    await waitFor(() => {
      expect(within(readout).getByTitle("本机 · 轻量 · 中文 · 就绪")).toBeInTheDocument();
    });
    expect(readout.querySelector("[data-tone='ok']")).not.toBeNull();
    expect(screen.getByTestId("vad-trim")).toHaveAttribute("data-state", "off");
  });

  it("regression: activating a local model is settings_patch_engines with the on-device provider and that model", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/speech",
      backend: new MockBackend({
        models: {
          "qwen3-asr-0.6b": {
            kind: "installed",
            path: `${MOCK_MODELS_ROOT}/qwen3-asr-0.6b`,
            installed_at: 1_790_100_000,
          },
        },
      }),
    });
    await openLocalCard(user);
    const balanced = modelCard("均衡");
    expect(within(balanced).getByText("已安装")).toBeInTheDocument();
    await user.click(within(balanced).getByRole("button", { name: "使用此模型" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        asr_provider: "local",
        local_model: "qwen3-asr-0.6b",
      });
    });
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "local",
      local_model: "qwen3-asr-0.6b",
      local_ready: true,
      asr_host: "",
    });
    expect(await screen.findByText("已切换 · 本地识别 · 均衡")).toBeInTheDocument();
    expect(within(providerCard("asr", "local")).getByText("使用中")).toBeInTheDocument();
    expect(within(balanced).getByRole("button", { name: "当前使用" })).toBeDisabled();
    expect(within(balanced).getByTestId("model-installed")).toHaveTextContent(/已安装 · 2026/);
    // 当前使用 says it is installed: no second badge beside it, which cut the model's name short.
    expect(within(balanced).queryByText("已安装")).toBeNull();
  });

  it("regression: download → progress → verifying → installed, and failure → retry, flow through MockBackend into the cards", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({ path: "/speech" });
      await openLocalCard(user);
      const sense = modelCard("轻量");
      await user.click(within(sense).getByRole("button", { name: "下载" }));
      // The first progress event lands at once: the download row with 0 bytes, a cancel button.
      await waitFor(() => {
        expect(within(sense).getByTestId("download-row")).toBeInTheDocument();
      });
      expect(within(sense).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
      expect(within(sense).getByTestId("download-row")).toHaveTextContent(
        `0.0 KB / 239.5 MB · ${MOCK_MODEL_FILE}`,
      );
      expect(within(sense).getByText("下载中 0%")).toBeInTheDocument();
      expect(within(sense).getByRole("button", { name: "取消" })).toBeInTheDocument();
      // Half way: received / total in the row and the percentage on the badge.
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS / 2));
      });
      await waitFor(() => {
        expect(within(sense).getByText("下载中 50%")).toBeInTheDocument();
      });
      expect(within(sense).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
      expect(within(sense).getByTestId("download-row")).toHaveTextContent("119.8 MB / 239.5 MB");
      // The rest of the ticks, then the sha256 check, then installed with path and date.
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS / 2 + 1));
      });
      await waitFor(() => {
        expect(within(sense).getByTestId("verifying-row")).toBeInTheDocument();
      });
      expect(within(sense).getByText("校验中")).toBeInTheDocument();
      expect(within(sense).getByText("正在校验文件完整性…")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS);
      });
      await waitFor(() => {
        expect(within(sense).getByText("已安装")).toBeInTheDocument();
      });
      expect(within(sense).getByTestId("model-installed")).toHaveTextContent(
        `${MOCK_MODELS_ROOT}/sense-voice-small`,
      );
      expect(within(sense).getByRole("button", { name: "使用此模型" })).toBeEnabled();
      expect(within(sense).getByRole("button", { name: "删除" })).toBeInTheDocument();
      expect(
        within(screen.getByTestId("local-models")).getByText("1 / 5 已安装"),
      ).toBeInTheDocument();
      expect(backend.peek().models[2]?.state.kind).toBe("installed");

      // Failure on the other model: the message is shown, 重试 downloads again.
      const para = modelCard("轻量 · 中文");
      await user.click(within(para).getByRole("button", { name: "下载" }));
      await waitFor(() => {
        expect(within(para).getByTestId("download-row")).toBeInTheDocument();
      });
      act(() => {
        backend.simulateModelFailed("paraformer-zh", "sha256 mismatch · model.int8.onnx");
      });
      await waitFor(() => {
        expect(within(para).getByTestId("model-failure")).toHaveTextContent(
          "失败原因 · sha256 mismatch · model.int8.onnx",
        );
      });
      expect(within(para).getByText("下载失败")).toBeInTheDocument();
      expect(within(para).queryByTestId("download-row")).toBeNull();
      await user.click(within(para).getByRole("button", { name: "重试" }));
      await waitFor(() => {
        expect(within(para).getByTestId("download-row")).toBeInTheDocument();
      });
      expect(within(para).queryByTestId("model-failure")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
      });
      await waitFor(() => {
        expect(within(para).getByText("已安装")).toBeInTheDocument();
      });
      expect(
        within(screen.getByTestId("local-models")).getByText("2 / 5 已安装"),
      ).toBeInTheDocument();

      // Delete asks first, then model_remove: back to 未安装.
      await user.click(within(para).getByRole("button", { name: "删除" }));
      const confirm = screen.getByRole("dialog", { name: "删除模型 轻量 · 中文？" });
      expect(confirm).toHaveTextContent(`${MOCK_MODELS_ROOT}/paraformer-zh`);
      expect(confirm).toHaveTextContent("227.4 MB");
      await user.click(within(confirm).getByRole("button", { name: "取消" }));
      expect(backend.peek().models[3]?.state.kind).toBe("installed");
      await user.click(within(para).getByRole("button", { name: "删除" }));
      await user.click(
        within(screen.getByRole("dialog", { name: "删除模型 轻量 · 中文？" })).getByRole("button", {
          name: "删除",
        }),
      );
      await waitFor(() => {
        expect(backend.peek().models[3]?.state).toEqual({ kind: "not_installed" });
      });
      expect(await screen.findByText("已删除 · 轻量 · 中文")).toBeInTheDocument();
      expect(within(para).getByRole("button", { name: "下载" })).toBeInTheDocument();
      // Nothing in the flow was faked on the UI side: every state came from the backend's events.
      expect(backend.log.filter((e) => e.type === "models").length).toBeGreaterThan(
        MOCK_MODEL_TICKS * 2,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("手动下载 names the folder and every file's addresses, opens them through the shell or copies them, and an import names what it found missing (docs/dictation.md section 10)", async () => {
    // User request 2026-10-02: a network that cannot download from the app downloads in a browser.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      const { backend } = renderApp({ path: "/speech" });
      await openLocalCard(user);
      const sense = modelCard("轻量");
      const panel = within(sense).getByTestId("manual-download");
      const toggle = within(panel).getByRole("button", { name: "手动下载" });
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(within(panel).queryByTestId("manual-download-dir")).toBeNull();
      await user.click(toggle);
      const dir = `${MOCK_MODELS_ROOT}/sense-voice-small`;
      expect(within(panel).getByTestId("manual-download-dir")).toHaveTextContent(dir);
      const files = within(panel).getAllByTestId("manual-download-file");
      expect(files).toHaveLength(2);
      expect(files[0]).toHaveTextContent("model.int8.onnx · 239.2 MB");
      expect(files[1]).toHaveTextContent("tokens.txt · 315.9 KB");
      const repo = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
      const mirror = `https://hf-mirror.com/${repo}/resolve/main/tokens.txt`;
      expect(
        within(files[1] as HTMLElement).getByText(
          `https://huggingface.co/${repo}/resolve/main/tokens.txt`,
        ),
      ).toBeInTheDocument();
      await user.click(
        within(files[1] as HTMLElement).getByRole("button", { name: `在浏览器中打开：${mirror}` }),
      );
      expect(backend.modelLinksOpened).toEqual([mirror]);
      // Another device may be the one that can reach the sources: each address copies too.
      await user.click(
        within(files[1] as HTMLElement).getByRole("button", { name: `复制链接：${mirror}` }),
      );
      expect(writeText).toHaveBeenCalledWith(mirror);
      expect(await screen.findByText("已复制链接")).toBeInTheDocument();
      await user.click(within(panel).getByRole("button", { name: "打开文件夹" }));
      expect(backend.modelFoldersOpened).toEqual(["sense-voice-small"]);
      await user.click(within(panel).getByRole("button", { name: "复制路径" }));
      expect(writeText).toHaveBeenCalledWith(dir);
      expect(await screen.findByText("已复制路径")).toBeInTheDocument();
      // An import that finds the folder incomplete names the files; the panel stays open.
      backend.simulateImportProblems("sense-voice-small", {
        missing: ["tokens.txt"],
        mismatched: ["model.int8.onnx"],
      });
      await user.click(within(panel).getByRole("button", { name: "检查并导入" }));
      await waitFor(() => {
        expect(within(sense).getByText("校验中")).toBeInTheDocument();
      });
      expect(within(sense).getByRole("button", { name: "检查并导入" })).toBeDisabled();
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS);
      });
      await waitFor(() => {
        expect(within(sense).getByText("导入未完成")).toBeInTheDocument();
      });
      const problems = within(sense).getByTestId("manual-download-problems");
      expect(problems).toHaveTextContent("缺少文件：tokens.txt");
      expect(problems).toHaveTextContent("校验不通过：model.int8.onnx");
      expect(within(sense).getByRole("button", { name: "下载" })).toBeEnabled();
      // The person put the right files there: the next import installs, and the panel goes.
      backend.simulateImportProblems("sense-voice-small", undefined);
      await user.click(within(sense).getByRole("button", { name: "检查并导入" }));
      act(() => {
        vi.advanceTimersByTime(MOCK_MODEL_TICK_MS);
      });
      await waitFor(() => {
        expect(within(sense).getByText("已安装")).toBeInTheDocument();
      });
      expect(within(sense).queryByTestId("manual-download")).toBeNull();
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("regression: section 29.12 the 实时预览 model downloads by hand as its release package, put into the folder as it is, and a package that cannot be used is named", async () => {
    // User decision D21 (2026-10-30): the model's Hugging Face repository is gone; its files come
    // in sherpa-onnx's release package.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      const { backend } = renderApp({ path: "/speech" });
      await openOptions(user);
      const card = within(screen.getByTestId("live-preview")).getByRole("article", {
        name: "实时预览",
      });
      const panel = within(card).getByTestId("manual-download");
      await user.click(within(panel).getByRole("button", { name: "手动下载" }));
      expect(panel).toHaveTextContent(
        "无法在应用中下载时，可以用浏览器下载下面的模型包，不用解压，直接放进这个文件夹，再点「检查并导入」。",
      );
      const name =
        "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2";
      const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${name}`;
      const rows = within(panel).getAllByTestId("manual-download-file");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent(name);
      expect(panel).not.toHaveTextContent("huggingface.co");
      await user.click(
        within(rows[0] as HTMLElement).getByRole("button", { name: `在浏览器中打开：${url}` }),
      );
      expect(backend.modelLinksOpened).toEqual([url]);
      await user.click(
        within(rows[0] as HTMLElement).getByRole("button", { name: `复制链接：${url}` }),
      );
      expect(writeText).toHaveBeenCalledWith(url);
      // A package that cannot be used: the card says why in the interface's words.
      act(() => {
        backend.simulateModelFailed(
          MOCK_STREAMING_MODEL_ID,
          "模型包无法使用：包里没有 tokens.txt",
          {
            kind: "missing",
            files: ["tokens.txt"],
          },
        );
      });
      expect(within(card).getByTestId("model-failure")).toHaveTextContent(
        "失败原因 · 模型包里缺少文件：tokens.txt",
      );
      act(() => {
        backend.simulateModelFailed(MOCK_STREAMING_MODEL_ID, "x", { kind: "broken" });
      });
      expect(within(card).getByTestId("model-failure")).toHaveTextContent(
        "失败原因 · 模型包已损坏或不完整，请重新下载",
      );
      act(() => {
        backend.simulateModelFailed(MOCK_STREAMING_MODEL_ID, "x", {
          kind: "mismatched",
          files: ["decoder.onnx", "bpe.model"],
        });
      });
      expect(within(card).getByTestId("model-failure")).toHaveTextContent(
        "失败原因 · 模型包里的文件与这个模型不符：decoder.onnx、bpe.model",
      );
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("regression: section 29.12 an English interface names the package and why it could not be used in English", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech", mock: { settings: { locale: "en" } } });
    await openOptions(user);
    const card = within(screen.getByTestId("live-preview")).getByRole("article", {
      name: "Live preview",
    });
    const panel = within(card).getByTestId("manual-download");
    await user.click(within(panel).getByRole("button", { name: "Download by hand" }));
    expect(panel).toHaveTextContent(
      "If the app cannot download the model, download this package in a browser and put it in this folder as it is, without unpacking it, then choose Check and import.",
    );
    const failures: [Parameters<MockBackend["simulateModelFailed"]>[2], string][] = [
      [
        { kind: "broken" },
        "Reason · The model package is damaged or incomplete. Download it again.",
      ],
      [
        { kind: "missing", files: ["tokens.txt"] },
        "Reason · Files missing from the model package: tokens.txt",
      ],
      [
        { kind: "mismatched", files: ["decoder.onnx", "bpe.model"] },
        "Reason · Files in the model package that don't match this model: decoder.onnx, bpe.model",
      ],
    ];
    for (const [problem, text] of failures) {
      act(() => {
        backend.simulateModelFailed(MOCK_STREAMING_MODEL_ID, "模型包无法使用", problem);
      });
      const failure = within(card).getByTestId("model-failure");
      expect(failure).toHaveTextContent(text);
      expect(failure.textContent).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it("regression: the library lists recognition models by tier (均衡 → 高精度 → 轻量 → 轻量 · 中文 → 医学口述) and the streaming model only in the 实时预览 block, without 使用此模型", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/speech",
      backend: new MockBackend({
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_790_100_000,
          },
        },
      }),
    });
    await openLocalCard(user);
    const library = await screen.findByRole("group", { name: "本地模型库" });
    const items = within(library).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-tier"))).toEqual([
      "balanced",
      "accurate",
      "light",
      "light",
      "medical",
    ]);
    expect(items.map((li) => within(li).getByRole("article").getAttribute("aria-label"))).toEqual([
      "均衡",
      "高精度",
      "轻量",
      "轻量 · 中文",
      "医学口述",
    ]);
    expect(within(library).queryByRole("article", { name: "实时预览" })).toBeNull();
    expect(
      within(modelCard("高精度")).getByText("qwen3-asr-1.7b · transcribe.cpp"),
    ).toBeInTheDocument();
    expect(within(modelCard("高精度")).getAllByText("1692.6 MB").length).toBeGreaterThan(0);
    // The 实时预览 block (设置 › 说话): its heading, both switches on, the local model's words
    // showing (the model is installed and the built-in service here gives none), one card.
    await user.keyboard("{Escape}");
    await openOptions(user);
    const live = screen.getByTestId("live-preview");
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "local");
    expect(within(live).getByRole("heading", { name: "实时预览" })).toBeInTheDocument();
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent("使用中 · 本地模型");
    expect(within(live).getByRole("switch", { name: "服务商的实时文字" })).toBeChecked();
    expect(within(live).getByRole("switch", { name: "本地模型预览" })).toBeChecked();
    const card = within(live).getByRole("article", { name: "实时预览" });
    // The catalogue's id is the name's tooltip; the path below names the file on disk.
    expect(within(card).getByTitle(MOCK_STREAMING_MODEL_ID)).toHaveTextContent("实时预览");
    expect(within(card).getByText("已安装")).toBeInTheDocument();
    expect(within(card).getByTestId("model-installed")).toHaveTextContent(
      `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
    );
    // Not a recognition model: no 使用此模型 / 当前使用, only 删除 (and no 推荐 badge).
    expect(within(card).queryByRole("button", { name: "使用此模型" })).toBeNull();
    expect(within(card).queryByText("当前使用")).toBeNull();
    expect(within(card).queryByText("推荐")).toBeNull();
    expect(within(card).getByRole("button", { name: "删除" })).toBeInTheDocument();
    expect(backend.peek().models.find((m) => m.id === MOCK_STREAMING_MODEL_ID)?.active).toBe(false);
    // Delete → model_remove; the block says the model is missing and offers 下载 again.
    await user.click(within(card).getByRole("button", { name: "删除" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "删除模型 实时预览？" })).getByRole("button", {
        name: "删除",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().engines.live_ready).toBe(false);
    });
    expect(live).toHaveAttribute("data-state", "missing");
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent("模型未下载");
    expect(within(card).getByRole("button", { name: "下载" })).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "使用此模型" })).toBeNull();
    // The engines pane is still fluid: the block uses the same auto-fill grid.
    expect(within(live).getByRole("list", { name: "实时预览" }).style.gridTemplateColumns).toBe(
      "repeat(auto-fill, minmax(min(100%, calc(300px * var(--type-scale, 1))), 1fr))",
    );
  });

  it("with the built-in service the 实时预览 block shows its words without the model, and the streaming output modes take effect (docs/dictation.md section 11.8)", async () => {
    // M8 2026-10-02 (user request 2026-09-30: Qwen3-ASR previews itself): a release build's
    // built-in service previews while recording; no model needs downloading.
    const user = userEvent.setup();
    renderApp({
      path: "/speech",
      mock: {
        builtIn: {
          asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
          llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
        },
      },
    });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "cloud");
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent("使用中 · 内置服务");
    expect(live).toHaveTextContent("显示内置服务或实时识别模型边听边识别的文字");
  });

  it("regression: on Model Studio's realtime model the 实时预览 block shows its words without the model, and 整段输出 says it runs as 边说边识别 (docs/dictation.md section 11.9)", async () => {
    // Goal 2026-10-03: qwen-audio-3.1-asr-flash-streaming failed; it streams the take itself now.
    const user = userEvent.setup();
    renderApp({
      path: "/speech",
      mock: {
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "aliyun" } },
        providerKeys: [{ provider: "aliyun", kind: "asr" }],
      },
    });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "stream");
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent("使用中 · 阿里云百炼");
    const mode = screen.getByTestId("output-mode");
    expect(mode).toHaveAttribute("data-mode", "whole_take");
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
    // The text says what happens, also while a fallback model stands in (2026-11-23, the review of
    // 边说边输入 on realtime models; it said 「所选识别模型是实时识别模型…」 before).
    expect(within(mode).getByTestId("output-mode-streamed")).toHaveTextContent(
      "所选的是实时识别模型：说话时就识别，与「边说边识别」相同；备用模型只能整段识别时按整段输出运行。",
    );
    expect(within(mode).getByTestId("output-mode-state")).toHaveTextContent("边说边识别");
    expect(screen.queryByTestId("output-mode-fallback")).toBeNull();
  });

  it("a whole-file Model Studio model keeps the old preview rules and the custom endpoint takes a Model Studio address", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/speech",
      mock: {
        settings: {
          engines: {
            ...defaultEngineSettings(),
            asr_provider: "custom",
            providers: {
              custom: {
                asr_url: "https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                asr_model: "qwen-audio-3.1-asr-flash",
              },
            },
          },
        },
      },
    });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    expect(live).toHaveAttribute("data-state", "missing");
    expect(screen.getByTestId("output-mode")).toHaveAttribute("data-effective", "whole_take");
    expect(screen.queryByTestId("output-mode-streamed")).toBeNull();
  });

  it("regression: the 实时预览 block's two switches write provider_preview and local_preview through settings_patch_engines, each on its own, and the state line names whose words the pill shows (docs/dictation.md section 11.10)", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const providerSwitch = () => within(live).getByRole("switch", { name: "服务商的实时文字" });
    const localSwitch = () => within(live).getByRole("switch", { name: "本地模型预览" });
    const stateLine = () => within(live).getByTestId("live-preview-state");
    // Default: both on; the built-in service here gives no preview and the streaming model is not
    // downloaded.
    expect(backend.peek().settings.engines.provider_preview).toBe(true);
    expect(backend.peek().settings.engines.local_preview).toBe(true);
    expect(providerSwitch()).toBeChecked();
    expect(localSwitch()).toBeChecked();
    expect(live).toHaveAttribute("data-state", "missing");
    expect(stateLine()).toHaveTextContent("模型未下载");
    // 本地模型预览 off: the whole engines block goes out with only local_preview flipped.
    await user.click(localSwitch());
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_preview).toBe(false);
    });
    expect(backend.peek().settings.engines).toEqual({
      ...defaultEngineSettings(),
      local_preview: false,
    });
    expect(live).toHaveAttribute("data-state", "off");
    expect(stateLine()).toHaveTextContent("已关闭");
    expect(localSwitch()).not.toBeChecked();
    expect(providerSwitch()).toBeChecked();
    // Installing the model while it is off: still off. Switching it back on: its words show.
    act(() => {
      backend.publish({
        type: "models",
        models: backend.peek().models.map((m) =>
          m.id === MOCK_STREAMING_MODEL_ID
            ? {
                ...m,
                state: {
                  kind: "installed",
                  path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
                  installed_at: 1_758_700_000,
                },
              }
            : m,
        ),
      });
    });
    expect(live).toHaveAttribute("data-state", "off");
    await user.click(localSwitch());
    await waitFor(() => {
      expect(backend.peek().engines.preview_source).toBe("local");
    });
    expect(backend.peek().engines.live_ready).toBe(true);
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "local");
    expect(stateLine()).toHaveTextContent("使用中 · 本地模型");
    expect(backend.peek().settings.engines).toEqual(defaultEngineSettings());
    // 服务商的实时文字 off leaves 本地模型预览 alone: the local model still shows.
    await user.click(providerSwitch());
    await waitFor(() => {
      expect(backend.peek().settings.engines.provider_preview).toBe(false);
    });
    expect(backend.peek().settings.engines).toEqual({
      ...defaultEngineSettings(),
      provider_preview: false,
    });
    expect(providerSwitch()).not.toBeChecked();
    expect(localSwitch()).toBeChecked();
    expect(live).toHaveAttribute("data-state", "showing");
    expect(stateLine()).toHaveTextContent("使用中 · 本地模型");
    expect(backend.log.filter((e) => e.type === "settings")).toHaveLength(3);
    // No words about the streaming path being a recognition engine anywhere on the page.
    expect(modelsPage().textContent).not.toMatch(/计划中|尚未接入|示例/);
  });

  it("regression: on a realtime model with the streaming model installed, the provider's words come first, 本地模型预览 shows when 服务商的实时文字 is off, and with both off the model still recognises as it is spoken (docs/dictation.md section 11.10)", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      providerKeys: [{ provider: "aliyun", kind: "asr" }],
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_790_100_000,
        },
      },
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: { ...state.settings.engines, asr_provider: "aliyun" },
    });
    renderApp({ path: "/speech", backend });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const mode = screen.getByTestId("output-mode");
    const stateLine = () => within(live).getByTestId("live-preview-state");
    const flip = async (name: string, key: "provider_preview" | "local_preview", on: boolean) => {
      await user.click(within(live).getByRole("switch", { name }));
      await waitFor(() => {
        expect(backend.peek().settings.engines[key]).toBe(on);
      });
    };
    // Both on: the realtime model's words.
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "stream");
    expect(stateLine()).toHaveTextContent("使用中 · 阿里云百炼");
    // 服务商的实时文字 off: the local model's words; the realtime model still streams the take.
    await flip("服务商的实时文字", "provider_preview", false);
    await waitFor(() => {
      expect(live).toHaveAttribute("data-source", "local");
    });
    expect(stateLine()).toHaveTextContent("使用中 · 本地模型");
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
    // Both off: nothing shows, and the take is still recognised as it is spoken.
    await flip("本地模型预览", "local_preview", false);
    await waitFor(() => {
      expect(live).toHaveAttribute("data-state", "hidden");
    });
    expect(stateLine()).toHaveTextContent("不显示 · 实时识别照常进行");
    expect(backend.peek().engines).toMatchObject({ live_ready: true, live_source: "stream" });
    expect(backend.peek().engines.preview_source).toBeUndefined();
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
    expect(within(mode).getByTestId("output-mode-streamed")).toBeInTheDocument();
    expect(within(mode).queryByText("实时预览已关闭")).toBeNull();
    // 服务商的实时文字 back on without the local model: the realtime model's words again.
    await flip("服务商的实时文字", "provider_preview", true);
    await waitFor(() => {
      expect(live).toHaveAttribute("data-source", "stream");
    });
    expect(stateLine()).toHaveTextContent("使用中 · 阿里云百炼");
  });

  it("regression: on the built-in service with 服务商的实时文字 off, 边说边识别 and 边说边输入 still take effect: the card in effect carries no 实时预览已关闭 badge, and the 实时预览 block says the words are not shown (docs/dictation.md section 11.10)", async () => {
    // User report 2026-11-23 (Windows): 边说边识别 on the built-in service with 服务商的实时文字
    // off took its text from the on-device streaming model (实时预览): poor accuracy, the last
    // words of a take lost. The built-in service now writes a streaming take's text whatever the
    // switch says; the switch only decides whether its words show.
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/speech",
      mock: {
        builtIn: {
          asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
          llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
        },
        settings: {
          engines: {
            ...defaultEngineSettings(),
            provider_preview: false,
            local_preview: false,
            output_mode: "streaming_final",
          },
        },
      },
    });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const block = () => screen.getByTestId("output-mode");
    const modes = () => within(block()).getByRole("listbox", { name: "输出方式" });
    expect(backend.peek().engines).toMatchObject({ live_ready: true, live_source: "cloud" });
    expect(live).toHaveAttribute("data-state", "hidden");
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent(
      "不显示 · 实时识别照常进行",
    );
    expect(block()).toHaveAttribute("data-effective", "streaming_final");
    expect(within(block()).getByTestId("output-mode-state")).toHaveTextContent("边说边识别");
    expect(screen.queryByTestId("output-mode-fallback")).toBeNull();
    expect(
      within(within(modes()).getByRole("option", { name: "边说边识别" })).getByText("当前生效"),
    ).toBeInTheDocument();
    expect(within(modes()).queryByText("实时预览已关闭")).toBeNull();
    // 边说边输入 the same.
    await user.click(within(modes()).getByRole("option", { name: "边说边输入" }));
    await waitFor(() => {
      expect(block()).toHaveAttribute("data-effective", "live_inject");
    });
    expect(
      within(within(modes()).getByRole("option", { name: "边说边输入" })).getByText("当前生效"),
    ).toBeInTheDocument();
    expect(within(modes()).queryByText("实时预览已关闭")).toBeNull();
    expect(screen.queryByTestId("output-mode-fallback")).toBeNull();
  });

  it("regression: with both switches off and a model that needs a preview, the streaming cards say the preview is off and a streaming mode runs whole (docs/dictation.md section 11.10)", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/speech",
      mock: {
        settings: {
          engines: {
            ...defaultEngineSettings(),
            provider_preview: false,
            local_preview: false,
            output_mode: "streaming_final",
          },
        },
      },
    });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const mode = screen.getByTestId("output-mode");
    expect(live).toHaveAttribute("data-state", "off");
    expect(backend.peek().engines.live_ready).toBe(false);
    expect(mode).toHaveAttribute("data-effective", "whole_take");
    expect(within(mode).getByTestId("output-mode-fallback")).toHaveTextContent(
      "实时预览已关闭，当前按整段输出运行",
    );
    expect(within(mode).getAllByText("实时预览已关闭")).toHaveLength(2);
    expect(within(mode).queryByText("模型未下载")).toBeNull();
  });

  it("regression: the output mode cards (出字方式) write output_mode through settings_patch_engines; a streaming mode without the model stays selected but runs as 整段输出 (status line, card note, 当前生效 badge follow effective_output_mode); live_inject with polish on shows the no-polish note; 静音裁剪 is disabled under cloud and writes vad_trim under local (docs/dictation.md §12)", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await openOptions(user);
    await screen.findByTestId("output-mode");
    const block = () => screen.getByTestId("output-mode");
    expect(block()).toHaveAttribute("data-mode", "whole_take");
    expect(block()).toHaveAttribute("data-effective", "whole_take");
    const modes = () => within(block()).getByRole("listbox", { name: "输出方式" });
    const options = within(modes()).getAllByRole("option");
    expect(options.map((o) => o.getAttribute("aria-label"))).toEqual([
      "整段输出",
      "边说边识别",
      "边说边输入",
    ]);
    expect(within(modes()).getByRole("option", { name: "整段输出" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(block()).getByTestId("output-mode-state")).toHaveTextContent("整段输出");
    expect(within(block()).getAllByText("当前生效")).toHaveLength(1);
    expect(within(modes()).getByText("录音结束后一次性完成识别、润色和写入。")).toBeInTheDocument();
    expect(
      within(modes()).getByText(/此方式不进行润色，取消后已输入的文字不会撤回/),
    ).toBeInTheDocument();
    // No streaming model yet: both streaming cards carry the missing-model badge.
    expect(within(modes()).getAllByText("模型未下载")).toHaveLength(2);
    expect(screen.queryByTestId("output-mode-fallback")).toBeNull();
    expect(screen.queryByTestId("polish-live-inject")).toBeNull();
    // Pick 实时注入: the whole engines block goes out with output_mode flipped; the model is
    // missing, so the card is selected but the take runs as a whole take, and says so.
    await user.click(within(modes()).getByRole("option", { name: "边说边输入" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        output_mode: "live_inject",
      });
    });
    expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    expect(block()).toHaveAttribute("data-mode", "live_inject");
    expect(block()).toHaveAttribute("data-effective", "whole_take");
    expect(within(modes()).getByRole("option", { name: "边说边输入" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The 169 MB model is the 「实时预览」 model (2026-11-23: 「实时识别模型」 names a provider's
    // realtime model).
    expect(within(block()).getByTestId("output-mode-state")).toHaveTextContent(
      "「实时预览」模型未下载，当前按整段输出运行",
    );
    expect(within(block()).getByTestId("output-mode-fallback")).toHaveTextContent(
      "「实时预览」模型未下载，当前按整段输出运行",
    );
    // The 当前生效 badge stays on 整段输出 (what really runs).
    expect(
      within(within(modes()).getByRole("option", { name: "整段输出" })).getByText("当前生效"),
    ).toBeInTheDocument();
    // Polish is on, but the take runs whole and is polished: the polish view says nothing about
    // 边说边输入 (the note follows the mode in effect since 2026-11-23; it followed the setting).
    await openPolish(user);
    expect(screen.queryByTestId("polish-live-inject")).toBeNull();
    await openOptions(user);
    // Re-selecting the current card writes nothing.
    const writes = () => backend.log.filter((e) => e.type === "settings").length;
    const before = writes();
    await user.click(within(modes()).getByRole("option", { name: "边说边输入" }));
    expect(writes()).toBe(before);
    // The streaming model lands: the mode takes effect, the notes disappear, the badge moves.
    act(() => {
      backend.publish({
        type: "models",
        models: backend.peek().models.map((m) =>
          m.id === MOCK_STREAMING_MODEL_ID
            ? {
                ...m,
                state: {
                  kind: "installed",
                  path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
                  installed_at: 1_758_700_000,
                },
              }
            : m,
        ),
      });
      backend.publish({
        type: "engines",
        ...backend.peek().engines,
        live_ready: true,
        live_source: "local",
        preview_source: "local",
        effective_output_mode: "live_inject",
      });
    });
    await waitFor(() => {
      expect(block()).toHaveAttribute("data-effective", "live_inject");
    });
    expect(within(block()).getByTestId("output-mode-state")).toHaveTextContent("边说边输入");
    expect(screen.queryByTestId("output-mode-fallback")).toBeNull();
    expect(within(modes()).queryByText("模型未下载")).toBeNull();
    expect(
      within(within(modes()).getByRole("option", { name: "边说边输入" })).getByText("当前生效"),
    ).toBeInTheDocument();
    // Polish is on and 边说边输入 takes effect: the polish view explains it never refines. Turning
    // polish off removes the note; 流式定稿 keeps polish available (no note).
    await openPolish(user);
    expect(screen.getByTestId("polish-live-inject")).toHaveTextContent(
      "边说边输入时不润色，也不翻译。",
    );
    await user.click(screen.getByRole("switch", { name: "边说边输入时不润色" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(screen.queryByTestId("polish-live-inject")).toBeNull();
    await openOptions(user);
    await user.click(
      within(screen.getByRole("listbox", { name: "输出方式" })).getByRole("option", {
        name: "边说边识别",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.engines.output_mode).toBe("streaming_final");
    });
    expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    await openPolish(user);
    await user.click(screen.getByRole("switch", { name: /已关闭/ }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(true);
    });
    expect(screen.queryByTestId("polish-live-inject")).toBeNull();
    await openTab(user, "语音模型");
    await openLocalCard(user);

    // 静音裁剪, with the on-device models: a remote provider → disabled with the reason; on-device →
    // the switch writes vad_trim.
    let vad = screen.getByTestId("vad-trim");
    expect(vad).toHaveAttribute("data-state", "cloud");
    expect(within(vad).getByRole("switch", { name: "静音裁剪" })).toBeDisabled();
    expect(within(vad).getByTestId("vad-trim-cloud")).toHaveTextContent(
      "仅本地识别可用；使用其他服务商时不裁剪。",
    );
    expect(within(vad).getByText(/本地识别前用 Silero VAD 去掉首尾静音/)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    // Without a recognition model the card leads to the library; with one it can be switched to.
    expect(
      within(providerCard("asr", "local")).getByRole("button", { name: "下载模型" }),
    ).toBeInTheDocument();
    await act(() => backend.invoke("model_download", { id: MOCK_MODEL_CATALOGUE[0]?.id ?? "" }));
    await user.click(
      await within(providerCard("asr", "local")).findByRole(
        "button",
        { name: "设为当前" },
        { timeout: MOCK_MODEL_TICK_MS * MOCK_MODEL_TICKS * 4 },
      ),
    );
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("local");
    });
    await openLocalCard(user);
    vad = screen.getByTestId("vad-trim");
    expect(vad).toHaveAttribute("data-state", "off");
    expect(within(vad).queryByTestId("vad-trim-cloud")).toBeNull();
    const toggle = within(vad).getByRole("switch", { name: "静音裁剪" });
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    await waitFor(() => {
      expect(backend.peek().settings.engines.vad_trim).toBe(true);
    });
    expect(backend.peek().settings.engines).toMatchObject({
      asr_provider: "local",
      output_mode: "streaming_final",
      vad_trim: true,
      refine_enabled: true,
    });
    expect(vad).toHaveAttribute("data-state", "on");
    expect(toggle).toBeChecked();
    // Nothing on the pane pretends to be unwired or English-labelled.
    expect(modelsPage().textContent).not.toMatch(/尚未接入|示例|whole_take|live_inject/);
  });

  it("regression: the engines pane is fluid and scrolls inside the page — no fixed-width panels", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    await openLocalCard(user);
    const pane = screen.getByTestId("speech-pane");
    const isControl = (el: Element) =>
      el.closest('[role="switch"], [role="radiogroup"], button, svg, [role="progressbar"]') !==
      null;
    for (const el of [pane, ...pane.querySelectorAll("[class]")].filter(
      (node) => !isControl(node),
    )) {
      const cls = el.getAttribute("class") ?? "";
      expect(cls).not.toMatch(FIXED_WIDTH);
      expect(cls).not.toMatch(FIXED_HEIGHT);
      expect(cls).not.toMatch(PX_GRID_COLUMN);
    }
    const lists = within(screen.getByRole("group", { name: "本地模型库" })).getAllByRole("list");
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists)
      expect(list.style.gridTemplateColumns).toBe(
        "repeat(auto-fill, minmax(min(100%, calc(260px * var(--type-scale, 1))), 1fr))",
      );
    const content = screen.getByRole("main");
    expect(content.className).toMatch(/min-h-0 flex-1 overflow-auto/);
    expect(content.contains(pane)).toBe(true);
  });

  it("a model under terms downloads after its terms are agreed to in a dialog that names their main points and pages (docs/dictation.md section 10.10)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const TERMS_TITLE = "下载前请阅读使用条款";
    try {
      const { backend } = renderApp({ path: "/speech" });
      await openLocalCard(user);
      const medasr = modelCard("医学口述");
      expect(within(medasr).getByTestId("model-terms")).toHaveTextContent(
        "按 Google HAI-DEF 使用条款提供",
      );
      // Before the agreement nothing can be fetched by hand either.
      expect(within(medasr).queryByTestId("manual-download")).toBeNull();
      expect(within(medasr).getByTestId("manual-after-terms")).toHaveTextContent(
        "同意使用条款后才能手动下载",
      );
      await user.click(within(medasr).getByRole("button", { name: "使用条款" }));
      expect(backend.modelTermsOpened).toEqual([MOCK_TERMS_PAGES.terms]);

      // 下载 asks first; 不同意 leaves everything as it was.
      await user.click(within(medasr).getByRole("button", { name: "下载" }));
      const dialog = await screen.findByRole("dialog", { name: TERMS_TITLE });
      const summary = within(dialog).getByTestId("model-terms-summary");
      expect(
        within(summary)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual([
        "不得用于禁止用途政策列出的用途，也不得以可能让 Google 被视为医疗器械制造商的方式使用。",
        "识别结果由你自行负责。模型按“原样”提供，不附任何保证；结果需要人工核对，不能用于诊断。",
        "条款把向他人提供模型服务也算作分发，所以 Voltip 只在这台电脑上用它听写，不通过本机服务提供给其他程序。",
      ]);
      await user.click(within(dialog).getByRole("button", { name: "禁止用途政策" }));
      expect(backend.modelTermsOpened).toEqual([MOCK_TERMS_PAGES.terms, MOCK_TERMS_PAGES.policy]);
      await user.click(within(dialog).getByRole("button", { name: "不同意" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: TERMS_TITLE })).toBeNull();
      });
      expect(backend.peek().models.find((m) => m.id === MOCK_MEDICAL_MODEL_ID)).toMatchObject({
        terms: { kind: "hai_def", accepted: false },
        state: { kind: "not_installed" },
      });

      // 同意并下载: recorded, then downloading; the card says so and offers the manual download.
      await user.click(within(medasr).getByRole("button", { name: "下载" }));
      await user.click(
        within(await screen.findByRole("dialog", { name: TERMS_TITLE })).getByRole("button", {
          name: "同意并下载",
        }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: TERMS_TITLE })).toBeNull();
      });
      await waitFor(() => {
        expect(within(medasr).getByTestId("download-row")).toBeInTheDocument();
      });
      expect(backend.peek().models.find((m) => m.id === MOCK_MEDICAL_MODEL_ID)?.terms).toEqual({
        kind: "hai_def",
        accepted: true,
      });
      expect(within(medasr).getByTestId("model-terms")).toHaveTextContent(
        "已同意 Google HAI-DEF 使用条款",
      );
      expect(within(medasr).getByTestId("manual-download")).toBeInTheDocument();
      // A retry after a failure does not ask again.
      act(() => {
        backend.simulateModelFailed(MOCK_MEDICAL_MODEL_ID, "sha256 mismatch · medasr-Q8_0.gguf");
      });
      await user.click(await within(medasr).findByRole("button", { name: "重试" }));
      expect(screen.queryByRole("dialog", { name: TERMS_TITLE })).toBeNull();
      await waitFor(() => {
        expect(within(medasr).getByTestId("download-row")).toBeInTheDocument();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // The local service's refusal of such a model is ServicePane.test.tsx's.
  it.each([
    ["with the streaming model installed", true],
    ["without the streaming model", false],
  ])(
    "on a local model that takes whole recordings only, a streaming mode stays selected but runs whole and says the model is why, %s (docs/dictation.md sections 10.10, 12)",
    async (_, streamingInstalled) => {
      const user = userEvent.setup();
      const installed = (id: string) => ({
        kind: "installed" as const,
        path: `${MOCK_MODELS_ROOT}/${id}`,
        installed_at: 1_790_100_000,
      });
      const backend = new MockBackend({
        models: {
          ...(streamingInstalled
            ? { [MOCK_STREAMING_MODEL_ID]: installed(MOCK_STREAMING_MODEL_ID) }
            : {}),
          [MOCK_MEDICAL_MODEL_ID]: installed(MOCK_MEDICAL_MODEL_ID),
        },
        settings: {
          engines: {
            ...defaultEngineSettings(),
            asr_provider: "local",
            local_model: MOCK_MEDICAL_MODEL_ID,
            output_mode: "streaming_final",
          },
        },
      });
      renderApp({ path: "/speech", backend });
      expect(backend.peek().engines).toMatchObject({
        effective_output_mode: "whole_take",
        live_ready: streamingInstalled,
      });
      await openOptions(user);
      const block = await screen.findByTestId("output-mode");
      expect(within(block).getByTestId("output-mode-state")).toHaveTextContent(
        "MedASR 只能整段识别，当前按整段输出运行",
      );
      expect(within(block).getByTestId("output-mode-fallback")).toHaveTextContent(
        "MedASR 只能整段识别，当前按整段输出运行",
      );
      // The model is why, even while the streaming model is missing too: no card blames a
      // download or a switch.
      expect(within(block).queryByText("模型未下载")).toBeNull();
      expect(within(block).queryByText("实时预览已关闭")).toBeNull();
      expect(backend.peek().settings.engines.output_mode).toBe("streaming_final");
    },
  );

  // Regression (2026-09-27 screenshot): Qwen3-ASR's ten languages sat in one badge that does not
  // wrap, which pushed the 均衡 card over its neighbour in the grid.
  it("regression: a model card folds a long language list and keeps the listed languages in the tooltip", async () => {
    const ten = ["zh", "en", "ja", "ko", "yue", "de", "fr", "es", "ru", "ar"];
    expect(languageSummary(ten)).toEqual({
      text: "zh · en · ja · ko · yue 等",
      title: "语言：zh, en, ja, ko, yue, de, fr, es, ru, ar 等",
    });
    expect(languageSummary(["zh", "en"])).toEqual({ text: "zh · en", title: undefined });
    expect(languageSummary(ten.slice(0, 5)).text).toBe("zh · en · ja · ko · yue");
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    await openLocalCard(user);
    const library = await screen.findByRole("group", { name: "本地模型库" });
    const balanced = within(library)
      .getAllByRole("listitem")
      .find((li) => li.getAttribute("data-tier") === "balanced");
    expect(balanced).toBeDefined();
    const badge = within(balanced as HTMLElement).getByText("zh · en · ja · ko · yue 等");
    expect(badge).toHaveAttribute("title", "语言：zh, en, ja, ko, yue, de, fr, es, ru, ar 等");
  });

  it("the provider helpers and the model helpers are pure", () => {
    const base = defaultEngineSettings();
    const status = new MockBackend().peek().engines;
    expect(providersFor(status, "asr").map((p) => p.id)).toEqual([
      "builtin",
      "local",
      "openai",
      "groq",
      "xai",
      "mistral",
      "siliconflow",
      "aliyun",
      "volcengine_speech",
      "tencent",
      "iflytek",
      "iflytek_rtasr",
      "baidu",
      "stepfun",
      "glm",
      "mimo",
      "custom",
    ]);
    expect(providersFor(status, "llm").map((p) => p.id)).toContain("ollama");
    expect(providerDraft(base, "groq", "asr")).toEqual({ model: "", baseUrl: "", key: "" });
    const withGroq = applyProviderDraft(base, "groq", "llm", {
      model: " qwen/qwen3.8-27b ",
      baseUrl: "",
    });
    expect(withGroq).toEqual({ ...base, providers: { groq: { llm_model: "qwen/qwen3.8-27b" } } });
    expect(providerDraft(withGroq, "groq", "llm").model).toBe("qwen/qwen3.8-27b");
    expect(applyProviderDraft(withGroq, "groq", "llm", { model: "", baseUrl: "" })).toEqual(base);
    expect(withProvider(base, "asr", "local").asr_provider).toBe("local");
    expect(withProvider(base, "llm", "ollama").llm_provider).toBe("ollama");
    const groq = providerStatus(status, "groq");
    if (groq?.asr === undefined) throw new Error("groq card");
    expect(modelChoices(groq.asr, ["whisper-large-v3", "extra"])).toEqual([
      "whisper-large-v3-turbo",
      "whisper-large-v3",
      "extra",
    ]);
    expect(checkProviderDraft({ model: "", baseUrl: "", key: "" }, groq, "asr")).toBe(
      "请填写 API 密钥",
    );
    expect(checkProviderDraft({ model: "", baseUrl: "", key: "k" }, groq, "asr")).toBeUndefined();
    expect(checkProviderDraft({ model: "", baseUrl: "api", key: "k" }, groq, "asr")).toBe(
      "接口地址须以 http:// 或 https:// 开头",
    );
    const custom = providerStatus(status, "custom");
    if (custom === undefined) throw new Error("custom card");
    expect(checkProviderDraft({ model: "m", baseUrl: "", key: "" }, custom, "asr")).toBe(
      "请填写接口地址",
    );
    expect(checkProviderDraft({ model: "", baseUrl: "http://h", key: "" }, custom, "asr")).toBe(
      "请选择或填写模型",
    );
    expect(
      probeText({ provider: "groq", kind: "llm", result: "ok", models: ["a"], latency_ms: 9 }),
    ).toEqual({ ok: true, text: "连接正常 · 1 个模型 · 9 ms" });
    expect(
      probeText({
        provider: "groq",
        kind: "llm",
        result: "failed",
        reason: "http_status",
        status: 502,
      }).text,
    ).toBe("服务返回错误（HTTP 502）");
    expect(serviceTarget("builtin", "")).toBe("内置服务");
    expect(serviceTarget("local", "")).toBeUndefined();
    expect(serviceTarget("ollama", "127.0.0.1")).toBeUndefined();
    expect(serviceTarget("groq", "api.groq.com")).toBe("api.groq.com");
    expect(activateLocalModel(base, "paraformer-zh")).toEqual({
      ...base,
      asr_provider: "local",
      local_model: "paraformer-zh",
    });
    expect(formatBytes(SENSE_VOICE_BYTES)).toBe("239.5 MB");
    expect(formatBytes(315_894)).toBe("315.9 KB");
    expect(formatBytes(0)).toBe("0.0 KB");
    expect(downloadFraction({ kind: "not_installed" })).toBe(0);
    expect(downloadFraction({ kind: "downloading", received: 5, total: 0, file: "f" })).toBe(0);
    expect(downloadFraction({ kind: "downloading", received: 50, total: 200, file: "f" })).toBe(
      0.25,
    );
    expect(downloadFraction({ kind: "downloading", received: 300, total: 200, file: "f" })).toBe(1);
    expect(modelStateCell({ kind: "installed", path: "/p", installed_at: 1 })).toEqual({
      tone: "ok",
      text: "已安装",
    });
    expect(modelStateCell({ kind: "downloading", received: 1, total: 4, file: "f" })).toEqual({
      tone: "warn",
      text: "下载中 25%",
    });
    expect(modelStateCell({ kind: "verifying" })).toEqual({ tone: "accent", text: "校验中" });
    expect(modelStateCell({ kind: "not_installed" })).toEqual({ tone: "idle", text: "未安装" });
    expect(modelStateCell({ kind: "failed", message: "x" })).toEqual({
      tone: "danger",
      text: "下载失败",
    });
    const model = new MockBackend().peek().models[0];
    if (!model) throw new Error("catalogue");
    expect(modelAction(model)).toBe("download");
    expect(
      modelAction({ ...model, state: { kind: "downloading", received: 0, total: 1, file: "f" } }),
    ).toBe("cancel");
    expect(modelAction({ ...model, state: { kind: "verifying" } })).toBe("cancel");
    expect(modelAction({ ...model, state: { kind: "failed", message: "m" } })).toBe("retry");
    const installed = {
      ...model,
      state: { kind: "installed" as const, path: "/p", installed_at: 1 },
    };
    expect(modelAction(installed)).toBe("use");
    expect(modelAction({ ...installed, active: true })).toBe("current");
    // The streaming preview model is never a recognition choice: installed means done.
    const streaming = new MockBackend().peek().models.find((m) => m.id === MOCK_STREAMING_MODEL_ID);
    if (!streaming) throw new Error("catalogue");
    expect(modelAction(streaming)).toBe("download");
    expect(modelAction({ ...streaming, state: installed.state })).toBe("installed");
    expect(modelAction({ ...streaming, state: installed.state, active: true })).toBe("installed");
    expect(modelDescription(model)).toBe("推荐；Qwen3-ASR 0.6B，30 语种自动识别，自带标点；690 MB");
    expect(modelDescription({ ...model, id: "paraformer-zh" })).toBe(
      "Paraformer 中文（含方言）更准，中英混读；无标点，开启 AI 润色可补；227 MB",
    );
    expect(modelDescription({ ...model, id: "sense-voice-small" }, "en")).toMatch(
      /^SenseVoice Small/,
    );
    expect(modelDescription({ ...model, id: "future-model", description: "core text" })).toBe(
      "core text",
    );
    expect(modelEngineLabel("transcribe_cpp")).toBe("transcribe.cpp");
    expect(modelEngineLabel("sense_voice")).toBe("SenseVoice");
    expect(modelEngineLabel("paraformer")).toBe("Paraformer");
    expect(modelEngineLabel("zipformer_streaming")).toBe("Zipformer 流式");
    // Tier order for the library (a stable sort: the core's order within a tier), the streaming
    // model on its own.
    const models = new MockBackend().peek().models;
    const shuffled = [models[2], models[4], models[3], models[1], models[0]].flatMap((m) =>
      m ? [m] : [],
    );
    expect(offlineModelsByTier(shuffled).map((m) => m.id)).toEqual([
      "qwen3-asr-0.6b",
      "qwen3-asr-1.7b",
      "sense-voice-small",
      "paraformer-zh",
    ]);
    expect(streamingModel(shuffled)?.id).toBe(MOCK_STREAMING_MODEL_ID);
    expect(streamingModel([])).toBeUndefined();
    expect(offlineModelsByTier([])).toEqual([]);
    // docs/dictation.md section 11.10: whose words the pill shows, or why it shows none.
    const off = { local_preview: false };
    const on = { local_preview: true };
    expect(livePreviewState(off, { live_ready: false })).toEqual({ kind: "off" });
    expect(livePreviewState(on, { live_ready: false })).toEqual({ kind: "missing" });
    expect(
      livePreviewState(on, { live_ready: true, live_source: "local", preview_source: "local" }),
    ).toEqual({ kind: "showing", source: "local" });
    expect(
      livePreviewState(off, {
        live_ready: true,
        live_source: "cloud",
        preview_source: "cloud",
        preview_provider: "builtin",
      }),
    ).toEqual({ kind: "showing", source: "cloud", provider: "builtin" });
    // A realtime model recognising unseen: hidden with the local switch off, missing with it on.
    expect(livePreviewState(off, { live_ready: true, live_source: "stream" })).toEqual({
      kind: "hidden",
    });
    expect(livePreviewState(on, { live_ready: true, live_source: "stream" })).toEqual({
      kind: "missing",
    });
    // The built-in service writing a streaming take with its words off (2026-11-23): the same.
    expect(livePreviewState(off, { live_ready: true, live_source: "cloud" })).toEqual({
      kind: "hidden",
    });
    expect(livePreviewState(on, { live_ready: true, live_source: "cloud" })).toEqual({
      kind: "missing",
    });
    // A whole-recording model standing in for the realtime one (section 3.5).
    expect(livePreviewState(on, { live_ready: false, live_source: "stream" })).toEqual({
      kind: "paused",
    });
    // A fallback model standing in for the built-in service (2026-11-24): paused and named; in
    // 整段输出 with its words off the built-in service previews nothing anyway, so the switches
    // say why (the review of 2026-11-24).
    const builtInOut = {
      live_ready: false,
      live_source: "cloud",
      asr_provider: "builtin",
    } as const;
    const words = (provider_preview: boolean, output_mode: "whole_take" | "streaming_final") => ({
      provider_preview,
      output_mode,
    });
    expect(livePreviewState({ ...on, ...words(false, "streaming_final") }, builtInOut)).toEqual({
      kind: "paused",
      builtIn: true,
    });
    expect(livePreviewState({ ...off, ...words(true, "whole_take") }, builtInOut)).toEqual({
      kind: "paused",
      builtIn: true,
    });
    expect(livePreviewState({ ...off, ...words(false, "whole_take") }, builtInOut)).toEqual({
      kind: "off",
    });
    expect(livePreviewState({ ...on, ...words(false, "whole_take") }, builtInOut)).toEqual({
      kind: "missing",
    });
    const text = (state: Parameters<typeof livePreviewStateText>[0], locale: "zh-CN" | "en") =>
      livePreviewStateText(state, createTranslator(locale).t, locale);
    expect(text({ kind: "paused", builtIn: true }, "zh-CN")).toBe(
      "暂不可用 · 备用模型正在代替内置服务",
    );
    expect(text({ kind: "paused", builtIn: true }, "en")).toBe(
      "Unavailable · a fallback model stands in for the built-in service",
    );
    expect(text({ kind: "paused" }, "zh-CN")).toBe("暂不可用 · 备用模型不支持实时识别");
    expect(
      text({ kind: "showing", source: "stream", provider: "volcengine_speech" }, "zh-CN"),
    ).toBe("使用中 · 火山引擎豆包语音");
    expect(text({ kind: "showing", source: "local" }, "zh-CN")).toBe("使用中 · 本地模型");
    expect(text({ kind: "showing", source: "cloud", provider: "builtin" }, "en")).toBe(
      "In use · Built-in service",
    );
    expect(text({ kind: "hidden" }, "zh-CN")).toBe("不显示 · 实时识别照常进行");
    expect(text({ kind: "off" }, "en")).toBe("Off");
  });

  it("regression: the Chinese script choice writes chinese_script through settings_patch_engines with the three single-language options", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    await openOptions(user);
    const section = await screen.findByTestId("chinese-script");
    expect(section).toHaveAttribute("data-script", "simplified");
    expect(within(section).getAllByText("中文字形")).toHaveLength(1);
    const group = within(section).getByRole("radiogroup", { name: "中文字形" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["简体", "繁体", "保持原样"]);
    expect(within(group).getByRole("radio", { name: "简体" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(within(group).getByRole("radio", { name: "繁体" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.chinese_script).toBe("traditional");
    });
    // The rest of the engine block is sent unchanged.
    expect(backend.peek().settings.engines).toEqual({
      ...defaultEngineSettings(),
      chinese_script: "traditional",
    });
    expect(screen.getByTestId("chinese-script")).toHaveAttribute("data-script", "traditional");
    await user.click(within(group).getByRole("radio", { name: "保持原样" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.chinese_script).toBe("as_is");
    });
    // Picking the current script sends nothing.
    const log = backend.log.length;
    await user.click(within(group).getByRole("radio", { name: "保持原样" }));
    expect(backend.log).toHaveLength(log);
  });

  it("regression: the Chinese script options are single-language in English too", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech", mock: { settings: { locale: "en" } } });
    await openOptions(user);
    const section = await screen.findByTestId("chinese-script");
    const group = within(section).getByRole("radiogroup", { name: "Chinese script" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Simplified", "Traditional", "As recognised"]);
  });
});

describe("fallback models on the engines pages (docs/dictation.md §3.5)", () => {
  it("names the fallback model standing in, and where the audio goes once the quota runs out", async () => {
    const backend = new MockBackend({ providerKeys: [{ provider: "groq", kind: "asr" }] });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        asr_fallback: { enabled: true, models: [{ provider: "groq", model: "whisper-large-v3" }] },
      },
    });
    renderApp({ path: "/speech", backend });
    expect(await screen.findByTestId("fallback-asr")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("privacy-asr")).toHaveTextContent("额度用完时改发给 Groq");
    });
    expect(screen.queryByTestId("stand-in-asr")).toBeNull();
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(screen.getByTestId("stand-in-asr")).toHaveTextContent(
        /额度已用完，正在使用备用模型 whisper-large-v3/,
      );
    });
  });

  it("regression: with the switch off, or a selected service the chain does not run for, the privacy line names nobody else", async () => {
    // Goal review 2026-10-04: the line named the fallback providers whatever the switch said.
    const backend = new MockBackend({ providerKeys: [{ provider: "groq", kind: "asr" }] });
    const state = await backend.getState();
    const listed = { provider: "groq" as const, model: "whisper-large-v3" };
    await backend.invoke("settings_set_engines", {
      engines: { ...state.settings.engines, asr_fallback: { enabled: false, models: [listed] } },
    });
    renderApp({ path: "/speech", backend });
    expect(await screen.findByTestId("fallback-asr")).toHaveAttribute("data-enabled", "false");
    expect(screen.getByTestId("privacy-asr")).toHaveTextContent("音频发送到内置服务");
    expect(screen.getByTestId("privacy-asr")).not.toHaveTextContent("额度用完");
    // On, with the selected provider lacking its key: the chain does not run either.
    await act(async () => {
      await backend.invoke("settings_set_engines", {
        engines: {
          ...state.settings.engines,
          asr_provider: "openai",
          asr_fallback: { enabled: true, models: [listed] },
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("fallback-asr-not-in-use")).toBeInTheDocument();
    });
    expect(screen.getByTestId("privacy-asr")).toHaveTextContent("音频发送到 OpenAI");
    expect(screen.getByTestId("privacy-asr")).not.toHaveTextContent("额度用完");
  });

  it("regression: a realtime model that ran out, with a whole-recording model standing in, pauses the preview and runs whole takes", async () => {
    // Goal review 2026-10-04: 边说边识别 stayed 当前生效 while the takes ran whole.
    const user = userEvent.setup();
    const backend = new MockBackend({ providerKeys: [{ provider: "aliyun", kind: "asr" }] });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        asr_provider: "aliyun",
        asr_fallback: {
          enabled: true,
          models: [{ provider: "aliyun", model: "qwen-audio-3.1-asr-flash" }],
        },
      },
    });
    renderApp({ path: "/speech", backend });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const mode = screen.getByTestId("output-mode");
    expect(live).toHaveAttribute("data-state", "showing");
    expect(live).toHaveAttribute("data-source", "stream");
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(live).toHaveAttribute("data-state", "paused");
    });
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent(
      "暂不可用 · 备用模型不支持实时识别",
    );
    expect(mode).toHaveAttribute("data-effective", "whole_take");
    expect(within(mode).getByTestId("output-mode-state")).toHaveTextContent("整段输出");
    expect(screen.queryByTestId("output-mode-streamed")).toBeNull();
    expect(within(mode).queryByText("模型未下载")).toBeNull();
    // A streaming mode asked for runs whole too, and says why without asking for a download.
    await user.click(within(mode).getByRole("option", { name: "边说边识别" }));
    await waitFor(() => {
      expect(within(mode).getByTestId("output-mode-fallback")).toHaveTextContent(
        "当前使用的备用模型不支持实时识别，按整段输出运行",
      );
    });
    // 重新检查: the realtime model streams again.
    await act(async () => {
      await backend.invoke("engines_quota_reset", { kind: "asr" });
    });
    await waitFor(() => {
      expect(live).toHaveAttribute("data-state", "showing");
    });
    expect(live).toHaveAttribute("data-source", "stream");
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
  });

  it("regression: a fallback model standing in for the built-in service, with no Live preview model, says the fallback model is why the streaming modes run whole and asks for no download (docs/dictation.md §3.5, §12)", async () => {
    // The user's decision of 2026-11-24 (「候补模型顶替时可以修改为整段识别」): the streaming modes
    // run as a whole take while a fallback model stands in for the built-in service. With nothing
    // previewing, the page blamed 本地模型预览 (「「实时预览」模型未下载」) instead.
    const user = userEvent.setup();
    const backend = new MockBackend({
      providerKeys: [{ provider: "groq", kind: "asr" }],
      builtIn: {
        asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
        llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
      },
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        output_mode: "streaming_final",
        asr_fallback: { enabled: true, models: [{ provider: "groq", model: "whisper-large-v3" }] },
      },
    });
    renderApp({ path: "/speech", backend });
    await openOptions(user);
    const live = await screen.findByTestId("live-preview");
    const mode = screen.getByTestId("output-mode");
    expect(mode).toHaveAttribute("data-effective", "streaming_final");
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(mode).toHaveAttribute("data-effective", "whole_take");
    });
    // The review of 2026-11-24: the texts said the fallback model does not transcribe in real
    // time, untrue for a realtime fallback model; the reason is that one stands in.
    expect(live).toHaveAttribute("data-state", "paused");
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent(
      "暂不可用 · 备用模型正在代替内置服务",
    );
    expect(within(mode).getByTestId("output-mode-fallback")).toHaveTextContent(
      "备用模型正在代替内置服务，按整段输出运行",
    );
    expect(within(mode).queryByText("模型未下载")).toBeNull();
    expect(within(mode).queryByText(/实时预览已关闭/)).toBeNull();
    // 整段输出 with both switches off previews nothing, the fallback model or not: the 实时预览
    // line says the switches are off, and the streaming modes still name no switch.
    const setEngines = async (engines: Partial<typeof state.settings.engines>) => {
      await act(async () => {
        await backend.invoke("settings_set_engines", {
          engines: { ...backend.peek().settings.engines, ...engines },
        });
      });
    };
    await setEngines({ output_mode: "whole_take", provider_preview: false, local_preview: false });
    await waitFor(() => {
      expect(live).toHaveAttribute("data-state", "off");
    });
    expect(within(live).getByTestId("live-preview-state")).toHaveTextContent("已关闭");
    expect(within(mode).queryByText(/实时预览已关闭/)).toBeNull();
    // 重新检查: the built-in service writes the text again, unseen.
    await setEngines({ output_mode: "streaming_final" });
    await act(async () => {
      await backend.invoke("engines_quota_reset", { kind: "asr" });
    });
    await waitFor(() => {
      expect(mode).toHaveAttribute("data-effective", "streaming_final");
    });
    expect(live).toHaveAttribute("data-state", "hidden");
  });

  it("regression: with the Live preview model installed, a whole-recording model standing in for a realtime model that ran out says why the streaming modes run whole, blames no preview switch, and drops 边说边输入's no-polish note while the takes are polished (docs/dictation.md §3.5, §12)", async () => {
    // The user's decision after the review of 边说边输入 on realtime models, 2026-11-23: the
    // streaming modes run as a whole take through the fallback chain then (they took the Live
    // preview model's words before), while the pill still shows that model's words. The page read
    // the preview as the reason (「实时预览已关闭」) and kept saying 边说边输入 is not polished.
    const user = userEvent.setup();
    const backend = new MockBackend({
      providerKeys: [{ provider: "aliyun", kind: "asr" }],
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_700_000,
        },
      },
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        asr_provider: "aliyun",
        output_mode: "live_inject",
        asr_fallback: {
          enabled: true,
          models: [{ provider: "aliyun", model: "qwen-audio-3.1-asr-flash" }],
        },
      },
    });
    renderApp({ path: "/speech", backend });
    await openOptions(user);
    const mode = await screen.findByTestId("output-mode");
    expect(mode).toHaveAttribute("data-effective", "live_inject");
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(mode).toHaveAttribute("data-effective", "whole_take");
    });
    // The pill still shows the Live preview model's words.
    expect(screen.getByTestId("live-preview")).toHaveAttribute("data-state", "showing");
    expect(within(mode).getByTestId("output-mode-fallback")).toHaveTextContent(
      "当前使用的备用模型不支持实时识别，按整段输出运行",
    );
    expect(within(mode).getByTestId("output-mode-state")).toHaveTextContent(
      "当前使用的备用模型不支持实时识别，按整段输出运行",
    );
    expect(within(mode).queryByText("实时预览已关闭")).toBeNull();
    expect(within(mode).queryByText("模型未下载")).toBeNull();
    // The takes run whole and are polished: AI 润色 does not say 边说边输入 drops the polish.
    await openPolish(user);
    expect(screen.queryByTestId("polish-live-inject")).toBeNull();
    // 重新检查: the realtime model streams again, and 边说边输入 is not polished again.
    await act(async () => {
      await backend.invoke("engines_quota_reset", { kind: "asr" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("polish-live-inject")).toHaveTextContent(
        "边说边输入时不润色，也不翻译。",
      );
    });
  });

  it("the AI page carries the clean-up's list", async () => {
    renderApp({ path: "/ai" });
    expect(await screen.findByTestId("fallback-llm")).toBeInTheDocument();
    expect(screen.queryByTestId("fallback-asr")).toBeNull();
  });

  it("docs/dictation.md §21.7: 输出语言 writes output_language with the rest of the block unchanged, and says when the polish is off", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/polish" });
    const select = await screen.findByLabelText("输出语言");
    expect(select).toHaveValue("");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "跟随原文",
      "中文 · zh",
      "English · en",
      "日本語 · ja",
      "한국어 · ko",
      "Français · fr",
      "Deutsch · de",
      "Español · es",
    ]);
    expect(screen.getByTestId("output-language")).not.toHaveTextContent("AI 润色已关闭");
    await user.selectOptions(select, "en");
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        output_language: "en",
      });
    });
    // Choosing the language in use sends nothing; 跟随原文 removes the key again.
    const log = backend.log.length;
    await user.selectOptions(screen.getByLabelText("输出语言"), "en");
    expect(backend.log).toHaveLength(log);
    await user.selectOptions(screen.getByLabelText("输出语言"), "");
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual(defaultEngineSettings());
    });
    await user.click(screen.getByRole("switch", { name: /已开启/ }));
    await waitFor(() => {
      expect(screen.getByTestId("output-language")).toHaveTextContent(
        "AI 润色已关闭：只有开启了 AI 润色的场景会按输出语言翻译。",
      );
    });
  });

  it("docs/dictation.md §21.7: a code the list does not offer stays selectable, named by its code", async () => {
    renderApp({
      path: "/settings/polish",
      mock: { settings: { engines: { ...defaultEngineSettings(), output_language: "eo" } } },
    });
    const select = await screen.findByLabelText("输出语言");
    expect(select).toHaveValue("eo");
    expect(within(select).getByRole("option", { name: "eo" })).toBeInTheDocument();
  });
});
