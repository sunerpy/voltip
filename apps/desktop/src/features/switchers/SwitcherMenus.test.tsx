import { type AudioDevice, defaultRecordingSettings, type ModelInstallState } from "@voltip/shared";
import { MOCK_AUDIO_DEVICES } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const INSTALLED: ModelInstallState = { kind: "installed", path: "/models/x", installed_at: 1 };

/** The open menu of the trigger `testId` (Menu renders it as `<testId>-menu`). */
function menuOf(testId: string): HTMLElement {
  return screen.getByTestId(`${testId}-menu`);
}

// The speech model, the AI 润色 model, the recording source and the microphone are switched in place,
// from the title bar of every page and from the home page's cards, without opening a page.
describe("switcher menus", () => {
  it("regression: the title bar's 语音模型 menu switches to an installed local model and back to the built-in service", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/history",
      mock: { models: { "qwen3-asr-0.6b": INSTALLED } },
    });
    const trigger = await screen.findByTestId("title-bar-speech");
    expect(trigger).toHaveAccessibleName("语音模型：Qwen3-ASR-1.7B");
    await user.click(trigger);
    await user.click(
      within(menuOf("title-bar-speech")).getByRole("menuitemradio", {
        name: "均衡 · Qwen3-ASR 0.6B",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "local",
        local_model: "qwen3-asr-0.6b",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("title-bar-readout-badge")).toHaveTextContent("本机");
    });
    expect(trigger).not.toHaveAccessibleName("语音模型：Qwen3-ASR-1.7B");
    await user.click(trigger);
    const local = within(menuOf("title-bar-speech")).getByRole("menuitemradio", {
      name: "均衡 · Qwen3-ASR 0.6B",
    });
    expect(local).toHaveAttribute("aria-checked", "true");
    await user.click(
      within(menuOf("title-bar-speech")).getByRole("menuitemradio", { name: "Qwen3-ASR-1.7B" }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    });
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("语音模型：Qwen3-ASR-1.7B");
    });
  });

  it("regression: the 录音来源 menu reads the devices again each time it opens, records from the one chosen, and switches the recording source", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/history" });
    const devices = vi.spyOn(backend, "audioDevices");
    const trigger = await screen.findByTestId("title-bar-mic");
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("录音来源：麦克风（Fifine K669）");
    });
    // A USB microphone plugged in while the window was open shows on the next opening.
    const plugged: AudioDevice[] = [
      ...MOCK_AUDIO_DEVICES.map((d) => ({ ...d })),
      { id: "Blue Yeti", name: "Blue Yeti USB Microphone", is_default: false },
    ];
    devices.mockResolvedValue(plugged);
    await user.click(trigger);
    const yeti = await within(menuOf("title-bar-mic")).findByRole("menuitemradio", {
      name: "Blue Yeti",
    });
    expect(
      within(menuOf("title-bar-mic")).getByRole("menuitemradio", {
        name: "系统默认（Fifine K669）",
      }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(yeti);
    await waitFor(() => {
      expect(backend.peek().settings.microphone).toBe("Blue Yeti");
    });
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("录音来源：麦克风（Blue Yeti）");
    });
    expect(trigger).toHaveTextContent("麦克风");
    await user.click(trigger);
    await user.click(
      within(menuOf("title-bar-mic")).getByRole("menuitemradio", { name: "麦克风 + 系统音频" }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.recording.source).toBe("mixed");
    });
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("录音来源：麦克风 + 系统音频（Blue Yeti）");
    });
    // The button draws what is recorded; without a microphone in the take it names none.
    const drawn = () =>
      [...trigger.querySelectorAll("svg")].map((svg) => svg.getAttribute("data-icon"));
    expect(drawn()).toEqual(["mic", "speaker", "chevronDown"]);
    await user.click(trigger);
    await user.click(
      within(menuOf("title-bar-mic")).getByRole("menuitemradio", { name: "系统音频" }),
    );
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("录音来源：系统音频");
    });
    expect(drawn()).toEqual(["speaker", "chevronDown"]);
    expect(devices.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("regression: with 系统音频 chosen and no sound server the menu leads back to the microphone, and asks again when it opens", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/history",
      mock: {
        audioOutputs: { system_audio: { state: "no_sound_server" }, devices: [] },
        settings: { recording: { ...defaultRecordingSettings(), source: "system" } },
      },
    });
    const outputs = vi.spyOn(backend, "audioOutputs");
    const trigger = await screen.findByTestId("title-bar-mic");
    expect(trigger).toHaveAccessibleName("录音来源：系统音频");
    await user.click(trigger);
    expect(outputs).toHaveBeenCalledTimes(1);
    const system = await within(menuOf("title-bar-mic")).findByRole("menuitemradio", {
      name: "系统音频 · 不可用",
    });
    expect(system).toBeDisabled();
    expect(system).toHaveAttribute("title", expect.stringMatching(/PulseAudio/));
    // The sound server is back by the next opening.
    await user.keyboard("{Escape}");
    outputs.mockResolvedValue({ system_audio: { state: "available" }, devices: [] });
    await user.click(trigger);
    expect(
      await within(menuOf("title-bar-mic")).findByRole("menuitemradio", { name: "系统音频" }),
    ).toBeEnabled();
    await user.click(
      within(menuOf("title-bar-mic")).getByRole("menuitemradio", { name: "麦克风" }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.recording.source).toBe("microphone");
    });
  });

  it("regression: during a take the title bar names the source it records, and does not switch it", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/" });
    const trigger = await screen.findByTestId("title-bar-mic");
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    // Changed elsewhere: in the settings window, for the next take.
    await act(async () => {
      await backend.invoke("settings_set_recording", {
        recording: { ...defaultRecordingSettings(), source: "system" },
      });
    });
    expect(trigger).toHaveAccessibleName(/^录音来源：麦克风（/);
    await user.click(trigger);
    const row = (name: string) =>
      within(menuOf("title-bar-mic")).getByRole("menuitemradio", { name });
    expect(row("麦克风")).toHaveAttribute("aria-checked", "true");
    for (const name of ["麦克风", "系统音频", "麦克风 + 系统音频"]) {
      expect(row(name)).toBeDisabled();
      expect(row(name)).toHaveAttribute("title", "录音或处理听写时不能切换");
    }
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    expect(trigger).toHaveAccessibleName("录音来源：系统音频");
    expect(row("麦克风")).toBeEnabled();
  });

  // A narrow window leaves only the picture of the recording source, and cuts the models' names.
  it("regression: the title bar's 录音来源, 语音模型 and AI 润色模型 buttons read whole on hover", async () => {
    renderApp({ path: "/history", mock: { engines: { refine_model: "" } } });
    const mic = await screen.findByTestId("title-bar-mic");
    await waitFor(() => {
      expect(mic).toHaveAttribute("title", "录音来源：麦克风（Fifine K669）");
    });
    expect(screen.getByTestId("title-bar-speech")).toHaveAttribute(
      "title",
      "内置服务 · Qwen/Qwen3-ASR-1.7B · 就绪",
    );
    const polish = screen.getByTestId("polish-model");
    expect(polish).toHaveAttribute("title", polish.textContent);
  });

  it("regression: the AI 润色模型 menu beside the switch picks a model of a provider that is set up, and the home page's panel offers the same models", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/history",
      mock: { providerKeys: [{ provider: "groq", kind: "asr" }] },
    });
    const trigger = await screen.findByTestId("polish-model");
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("AI 润色模型：qwen3.8-27b");
    });
    await user.click(trigger);
    const menu = menuOf("polish-model");
    // OpenAI, SiliconFlow, DeepSeek, Ollama and the custom endpoint have no key: not listed.
    expect(within(menu).queryByRole("group", { name: "OpenAI" })).toBeNull();
    await user.click(
      within(within(menu).getByRole("group", { name: "Groq" })).getByRole("menuitemradio", {
        name: "gpt-oss-20b",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_provider).toBe("groq");
    });
    expect(backend.peek().settings.engines.providers?.groq?.llm_model).toMatch(/gpt-oss-20b$/);
    await waitFor(() => {
      expect(trigger).toHaveAccessibleName("AI 润色模型：gpt-oss-20b");
    });
    // The panel of the home page's 润色 has the same choices: back to the built-in service there.
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    expect(await screen.findByTestId("home-refine-model")).toHaveTextContent("gpt-oss-20b");
    await user.click(screen.getByTestId("home-polish-open"));
    const models = screen.getByTestId("home-polish-models");
    const pick = async (group: string, name: string) => {
      await user.selectOptions(
        models,
        within(within(models).getByRole("group", { name: group })).getByRole("option", { name }),
      );
    };
    expect(within(models).queryByRole("group", { name: "OpenAI" })).toBeNull();
    await pick("内置服务", "qwen3.8-27b");
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    });
    // Another of the built-in service's models is picked there too; its first is no choice.
    expect(backend.peek().settings.engines.providers?.builtin).toBeUndefined();
    await pick("内置服务", "gpt-oss-120b");
    await waitFor(() => {
      expect(backend.peek().settings.engines.providers?.builtin?.llm_model).toBe(
        "openai/gpt-oss-120b",
      );
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
  });
});
