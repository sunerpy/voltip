import { defaultEngineSettings, defaultRecordingSettings, zhT } from "@voltip/shared";
import {
  MOCK_AUDIO_OUTPUTS,
  MockBackend,
  type MockBackendOptions,
  mockOptionsFromQuery,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const t = zhT.t;
const GROQ = t("engines.provider.groq");

const retired = (query = "", more: MockBackendOptions = {}) =>
  new MockBackend({
    ...more,
    ...mockOptionsFromQuery(new URLSearchParams(`refine=retired${query}`)),
  });

const row = () => screen.findByTestId("home-polish");

describe("home without the built-in AI polish (docs/dictation.md §3.19)", () => {
  it("says the recognition goes on alone, leads to the AI services, and shows no built-in quota", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired() });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent(/^未配置$/);
    });
    // No switch that looks on beside it, and no preset for a polish that does not run.
    expect(within(polish).queryByRole("switch")).toBeNull();
    expect(within(polish).queryByTestId("home-preset")).toBeNull();
    expect(within(polish).queryByTestId("home-refine-usage")).toBeNull();
    expect(within(polish).queryByTestId("home-privacy")).toBeNull();
    expect(within(polish).getByTestId("home-polish-open")).toHaveAccessibleName(
      "AI 润色：未配置，展开",
    );
    // The title bar of the other pages says the same.
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    expect(screen.getByTestId("polish-toggle")).toHaveAttribute(
      "title",
      "AI 润色 · 待配置 · 仅识别 · 点击关闭",
    );
    expect(screen.getByTestId("polish-model")).toHaveTextContent(/^待配置$/);
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    // One way to the services in the row, not 「配置」 beside it as well.
    await user.click(within(await row()).getByRole("button", { name: "配置 AI 服务" }));
    expect(await screen.findByTestId("polish-service")).toHaveTextContent(
      t("polish.detail.builtin_retired"),
    );
    expect(screen.queryByTestId("provider-form")).toBeNull();
  });

  it("opens the form of a chosen service that lacks its key", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired("&llm=deepseek") });
    const polish = await row();
    await user.click(await within(polish).findByTestId("home-polish-setup"));
    expect(await screen.findByTestId("provider-llm-deepseek-detail")).toBeInTheDocument();
  });

  it("turned off, it says 已关闭 and recommends nothing", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired("&polish=off") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent("已关闭");
    });
    expect(within(polish).queryByTestId("home-polish-setup")).toBeNull();
    expect(within(polish).queryByTestId("home-refine-model")).toBeNull();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    expect(screen.getByTestId("polish-model")).toHaveTextContent("已关闭");
  });

  it("names a personal service with its model and where the text goes", async () => {
    renderApp({ backend: retired("&llm=groq&keys=groq") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-privacy")).toHaveTextContent("api.groq.com");
    });
    expect(within(polish).getByTestId("home-refine-model")).toBeInTheDocument();
    expect(within(polish).queryByTestId("home-polish-state")).toBeNull();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
  });

  it("says that 边说边输入 is not polished", async () => {
    const { backend } = renderApp({ backend: retired("&llm=groq&keys=groq") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-privacy")).toBeInTheDocument();
    });
    act(() => {
      backend.publish({
        type: "engines",
        ...backend.peek().engines,
        effective_output_mode: "live_inject",
      });
    });
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent(
        t("polish.state.live_inject"),
      );
    });
  });

  it("the card leads to Groq's form, the services and the scenes", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp({ backend: retired("&scenes=polish") });
    const card = await screen.findByTestId("refine-retired");
    await user.click(within(card).getByRole("button", { name: t("refineRetired.configureGroq") }));
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
    unmount();
    const second = renderApp({ backend: retired("&scenes=polish") });
    await user.click(await screen.findByRole("button", { name: t("refineRetired.chooseOther") }));
    expect(await screen.findByTestId("providers-llm")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-form")).toBeNull();
    second.unmount();
    renderApp({ backend: retired("&scenes=polish") });
    await user.click(await screen.findByRole("button", { name: t("refineRetired.openScenes") }));
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeInTheDocument();
  });

  it("one press on the card hands the polish to a service that is ready, and the row follows", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ backend: retired("&keys=groq") });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    await user.click(
      await screen.findByRole("button", {
        name: t("refineRetired.useConfigured", { provider: GROQ }),
      }),
    );
    expect(await screen.findByText(t("engines.used", { provider: GROQ }))).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(within(await row()).getByTestId("home-privacy")).toHaveTextContent("api.groq.com");
  });

  it("a fallback model standing in is named", async () => {
    const { backend } = renderApp({
      backend: retired("&keys=groq,aliyun", {
        settings: {
          engines: {
            ...defaultEngineSettings(),
            llm_provider: "groq",
            llm_fallback: { enabled: true, models: [{ provider: "aliyun", model: "qwen-plus" }] },
          },
        },
      }),
    });
    await row();
    act(() => {
      backend.simulateQuotaExhausted("llm", Date.now() + 3_600_000);
    });
    expect(await screen.findByTestId("home-polish-state")).toHaveTextContent(
      t("polish.state.stand_in"),
    );
  });
});

describe("the services at work, each opened in place", () => {
  const open = async (user: UserEvent, id: "speech" | "polish" | "microphone") => {
    await user.click(await screen.findByTestId(`home-${id}-open`));
    return within(screen.getByTestId(`home-${id}-open-panel`));
  };
  const installed = {
    models: {
      "qwen3-asr-0.6b": {
        kind: "installed" as const,
        path: "~/.local/share/voltip/models/qwen3-asr-0.6b",
        installed_at: 1_758_600_000,
      },
    },
  };

  it("regression: the recognition row names the language spoken, not its code", async () => {
    // With 中文 chosen the row read 「语言 zh」.
    const user = userEvent.setup();
    renderApp({ backend: new MockBackend() });
    const detail = await screen.findByTestId("home-engine-detail");
    await waitFor(() => {
      expect(detail).toHaveTextContent(/语言 自动$/);
    });
    const panel = await open(user, "speech");
    await user.selectOptions(panel.getByTestId("home-speech-language"), "zh");
    await waitFor(() => {
      expect(screen.getByTestId("home-engine-detail")).toHaveTextContent(/语言 中文$/);
    });
  });

  it("AI 润色's panel says where the text goes", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired("&llm=groq&keys=groq") });
    await screen.findByTestId("home-privacy");
    const panel = await open(user, "polish");
    expect(panel.getByTestId("home-polish-privacy")).toHaveTextContent(
      /^文本发送到 ?api\.groq\.com$/,
    );
    // Off, nothing is sent.
    await user.click(within(await row()).getByRole("switch", { name: /AI 润色 开/ }));
    await waitFor(() => {
      expect(screen.queryByTestId("home-polish-privacy")).toBeNull();
    });
  });

  it("a local model that is not downloaded says so in the row's tag, which is never left out", async () => {
    renderApp({
      backend: new MockBackend({
        settings: {
          engines: {
            ...defaultEngineSettings(),
            asr_provider: "local",
            local_model: "qwen3-asr-0.6b",
          },
        },
      }),
    });
    const tag = await screen.findByTestId("home-engine-missing");
    expect(tag).toHaveTextContent(/^模型未下载$/);
    expect(tag).toHaveClass("shrink-0", "text-warning");
    expect(within(screen.getByTestId("home-speech")).queryByText("本地")).toBeNull();
    expect(screen.getByTestId("home-engine-detail")).not.toHaveTextContent("已就绪");
  });

  it("语音识别 switches the model, the language and the words shown while speaking", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ backend: new MockBackend(installed) });
    await waitFor(() => {
      expect(screen.getByTestId("home-engine-model")).toHaveTextContent("Qwen3-ASR-1.7B");
    });
    const panel = await open(user, "speech");
    const models = within(panel.getByTestId("home-speech-models"));
    const current = models.getByRole("radio", { name: /Qwen3-ASR-1\.7B/ });
    expect(current).toBeChecked();
    expect(current).toHaveClass("bg-accent-soft");
    // The arrows move along the models without choosing one: that takes a press.
    current.focus();
    await user.keyboard("{ArrowDown}");
    expect(current).not.toHaveFocus();
    expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    await user.click(models.getByRole("radio", { name: /均衡/ }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "local",
        local_model: "qwen3-asr-0.6b",
      });
    });
    expect(within(screen.getByTestId("home-speech")).getByText("本地")).toBeInTheDocument();
    // The panel stays open for the rest of the choices.
    await user.selectOptions(panel.getByTestId("home-speech-language"), "en");
    await waitFor(() => {
      expect(backend.peek().settings.engines.language).toBe("en");
    });
    // On this computer the words come from the small model here.
    await user.click(panel.getByRole("switch", { name: "实时显示文字" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.local_preview).toBe(false);
    });
    expect(backend.peek().settings.engines.provider_preview).toBe(true);
  });

  it("AI 润色 switches the preset, the one in use on the polish's own colour, and leads to the presets", async () => {
    const user = userEvent.setup();
    const weekly = {
      id: "7e57ab1e-0b0e-4c0d-9e5e-7e57ab1e0b0e",
      name: "周报",
      prompt: "整理成周报",
      created_at_ms: 1,
      updated_at_ms: 1,
    };
    const { backend } = renderApp({ backend: new MockBackend({ presets: [weekly] }) });
    const panel = await open(user, "polish");
    const presets = within(panel.getByRole("radiogroup", { name: "润色预设" }));
    await waitFor(() => {
      expect(presets.getByRole("radio", { name: /^校对/ })).toBeChecked();
    });
    expect(presets.getByRole("radio", { name: /^校对/ })).toHaveClass("bg-fn-polish-soft");
    await user.click(presets.getByRole("radio", { name: "周报" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_preset).toBe(weekly.id);
    });
    expect(screen.getByTestId("home-engine-preset")).toHaveTextContent("周报");
    await user.click(panel.getByRole("button", { name: "管理预设" }));
    expect(await screen.findByTestId("presets-section")).toBeInTheDocument();
  });

  it("AI 润色 with nothing to run it says what is missing in its panel too", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired() });
    await screen.findByTestId("home-polish-setup");
    const panel = await open(user, "polish");
    expect(panel.getByText(t("polish.detail.builtin_retired"))).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "配置 AI 服务" }));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
  });

  it("regression: a line with room for a letter or two of the model leaves it out", async () => {
    // At a large text size the row read 「AI 润色 q…」: a letter, and nothing it could stand for.
    renderApp();
    const model = await screen.findByTestId("home-engine-model");
    expect(model.parentElement).toHaveClass("hidden", "@min-[4em]/line:flex");
    expect(model.parentElement?.parentElement).toHaveClass("@container/line", "flex-1");
  });

  it("系统音频 takes the microphone's place with the output it records", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      backend: new MockBackend({
        settings: { recording: { ...defaultRecordingSettings(), source: "system" } },
      }),
    });
    const mic = await screen.findByTestId("home-microphone");
    await waitFor(() => {
      expect(within(mic).getByRole("heading", { name: "系统音频" })).toBeInTheDocument();
    });
    expect(within(mic).getByTestId("home-mic-state")).toHaveTextContent("未录制");
    const panel = await open(user, "microphone");
    expect(panel.queryByTestId("home-microphones")).toBeNull();
    const other = MOCK_AUDIO_OUTPUTS.at(-1);
    if (other === undefined) throw new Error("fixture");
    await user.selectOptions(panel.getByTestId("home-output"), other.id);
    await waitFor(() => {
      expect(backend.peek().settings.recording.output_device).toBe(other.id);
    });
    expect(within(mic).getByTestId("home-output-device")).toHaveTextContent(other.name);
  });
});

describe("home before the built-in AI polish closes (docs/dictation.md §3.19)", () => {
  const closing = (query: string) =>
    new MockBackend(mockOptionsFromQuery(new URLSearchParams(`reminder=reminded&${query}`)));

  it("names the day beside the service that polishes, and nothing else changes in the row", async () => {
    const { backend } = renderApp({ backend: closing("refine=announced") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("closing-tag")).toHaveTextContent("1 月 15 日关闭");
    });
    expect(within(polish).getByTestId("home-refine-toggle")).toBeInTheDocument();
    expect(within(polish).getByTestId("home-preset")).toBeInTheDocument();
    expect(within(screen.getByTestId("home-speech")).queryByTestId("closing-tag")).toBeNull();
    act(() => {
      backend.setRefineClosing("due");
    });
    expect(within(polish).getByTestId("closing-tag")).toHaveTextContent("即将停止");
    // Closed, the row is that of a build without it.
    act(() => {
      backend.setBuiltinRefine(false);
    });
    expect(within(polish).queryByTestId("closing-tag")).toBeNull();
    expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent(/^未配置$/);
  });

  // Beside the model and the preset the tag left the preset 19 of its 58 px in English at 1280 x 900
  // and none at 960 x 600 with large text, and hid the model (measured in Chrome).
  it("regression: the day has a line of its own under the model and the preset", async () => {
    renderApp({ backend: closing("refine=announced") });
    const polish = await row();
    const tag = await within(polish).findByTestId("closing-tag");
    const line = within(polish).getByTestId("home-row-line");
    expect(line).toContainElement(within(polish).getByTestId("home-refine-model"));
    expect(line).toContainElement(within(polish).getByTestId("home-preset"));
    expect(line).not.toContainElement(tag);
    expect(line.nextElementSibling).toContainElement(tag);
  });

  it.each([
    ["with the polish off", "refine=announced&polish=off"],
    ["with a service of the user's own", "refine=announced&keys=groq&llm=groq"],
  ])("says nothing %s", async (_what, query) => {
    renderApp({ backend: closing(query) });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-refine-model")).toBeInTheDocument();
    });
    expect(within(polish).queryByTestId("closing-tag")).toBeNull();
  });
});
