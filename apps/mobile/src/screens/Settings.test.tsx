import { LOCALE_SETTINGS, localeLabel, zhT } from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { chooseOption, selectTrigger } from "../test/select";

// The phone's own settings (user decision 2026-10-01: the phone works on its own with every setting
// but the local models; a take sent to a computer still follows the computer's settings).
describe("the phone's settings", () => {
  async function openSettings(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByTestId("tab-settings"));
    return screen.findByTestId("phone-settings");
  }

  it("the tab bar switches between talking and the settings, and each row opens its page", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    expect(await screen.findByTestId("tab-talk")).toHaveAttribute("aria-current", "page");
    const settings = await openSettings(user);
    expect(screen.getByRole("heading", { name: "设置", level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId("tab-settings")).toHaveAttribute("aria-current", "page");
    expect(within(settings).getByTestId("settings-speech")).toHaveTextContent("语音模型");
    expect(within(settings).getByTestId("settings-ai")).toHaveTextContent("预设「校对」");
    expect(within(settings).getByTestId("settings-appearance")).toHaveTextContent("跟随系统");
    expect(within(settings).getByTestId("settings-recording")).toHaveTextContent("单次最长");
    expect(within(settings).getByTestId("settings-about")).toHaveTextContent("版本");
    expect(within(settings).getByTestId("settings-dictionary")).toHaveTextContent("0 条启用");
    expect(within(settings).getByTestId("settings-rules")).toHaveTextContent("0 条启用");
    expect(within(settings).getByTestId("settings-scenes")).toHaveTextContent(
      `${backend.peek().scenes.length} 个场景`,
    );
    // No paired computer: no device list row.
    expect(within(settings).queryByTestId("settings-devices")).toBeNull();
    for (const [row, heading] of [
      ["settings-speech", "语音模型"],
      ["settings-ai", "润色与问答模型、预设"],
      ["settings-appearance", "外观与语言"],
      ["settings-recording", "录音"],
      ["settings-about", "关于 Voltip"],
      ["settings-device", "本机"],
      ["settings-dictionary", "个人词典"],
      ["settings-rules", "替换规则"],
      ["settings-scenes", "场景"],
    ] as const) {
      await user.click(screen.getByTestId(row));
      expect(screen.getByRole("heading", { name: heading, level: 1 })).toBeInTheDocument();
      // A page has no tab bar; 返回 leads back to the settings.
      expect(screen.queryByTestId("tab-settings")).toBeNull();
      await user.click(screen.getByRole("button", { name: "返回" }));
      expect(screen.getByTestId("phone-settings")).toBeInTheDocument();
    }
    await user.click(screen.getByTestId("tab-talk"));
    expect(await screen.findByTestId("phone-mic")).toBeInTheDocument();
    backend.destroy();
  });

  it("with a paired computer the talk tab is the device list and the settings link to it", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ role: "phone", devices: sampleDevices(1) });
    renderApp({ backend });
    expect(
      await screen.findByRole("heading", { name: "已配对设备", level: 1 }),
    ).toBeInTheDocument();
    const settings = await openSettings(user);
    await user.click(within(settings).getByTestId("settings-devices"));
    expect(screen.getByRole("heading", { name: "已配对设备", level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId("tab-talk")).toHaveAttribute("aria-current", "page");
    backend.destroy();
  });

  it("the speech page lists the cloud providers, no on-device one, and saves the language and script", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-speech"));
    const page = screen.getByTestId("phone-speech");
    const cards = within(page).getByRole("list", { name: "语音识别服务商" });
    expect(within(page).queryByTestId("provider-asr-local")).toBeNull();
    expect(within(cards).getByTestId("provider-asr-builtin")).toBeInTheDocument();
    // One nobody set up is in the list of the others.
    expect(
      within(within(page).getByRole("list", { name: "更多服务商" })).getByTestId(
        "provider-asr-groq",
      ),
    ).toBeInTheDocument();
    await chooseOption(user, selectTrigger("识别语言", page), "en");
    await waitFor(() => {
      expect(backend.peek().settings.engines.language).toBe("en");
    });
    await chooseOption(user, selectTrigger("识别语言", page), "");
    await waitFor(() => {
      expect(backend.peek().settings.engines.language).toBeUndefined();
    });
    await user.click(within(page).getByRole("radio", { name: "繁体" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.chinese_script).toBe("traditional");
    });
    // docs/dictation.md §3.5: the recognition's fallback models, as on the desktop.
    expect(within(page).getByTestId("fallback-asr")).toBeInTheDocument();
    backend.destroy();
  });

  it("the AI page turns the polish off and on and holds the presets and the LLM providers", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-ai"));
    const page = screen.getByTestId("phone-ai");
    expect(within(page).getByTestId("presets-section")).toBeInTheDocument();
    expect(within(page).getByTestId("provider-llm-groq")).toBeInTheDocument();
    await user.click(within(page).getByRole("switch", { name: "AI 润色" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    // docs/dictation.md §3.5: the clean-up's fallback models, as on the desktop.
    expect(within(page).getByTestId("fallback-llm")).toBeInTheDocument();
    await user.click(within(page).getByRole("switch", { name: "额度用完后改用备用模型" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_fallback?.enabled).toBe(true);
    });
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByTestId("settings-ai")).toHaveTextContent("AI 润色 已关闭");
    backend.destroy();
  });

  it("regression: both engines pages say which model is in use and who gets the audio or text, a fallback model standing in too", async () => {
    // Goal review 2026-10-04: the phone's pages had the fallback lists without the desktop's 当前
    // and privacy lines (docs/dictation.md §3.5).
    const user = userEvent.setup();
    const backend = new MockBackend({
      role: "phone",
      providerKeys: [
        { provider: "groq", kind: "asr" },
        { provider: "groq", kind: "llm" },
      ],
    });
    const state = await backend.getState();
    await backend.invoke("settings_set_engines", {
      engines: {
        ...state.settings.engines,
        asr_fallback: { enabled: true, models: [{ provider: "groq", model: "whisper-large-v3" }] },
      },
    });
    renderApp({ backend });
    await user.click(within(await openSettings(user)).getByTestId("settings-speech"));
    const speech = screen.getByTestId("phone-speech");
    expect(within(speech).getByTestId("current-asr")).toHaveTextContent(
      "当前：内置服务 · Qwen3-ASR-1.7B",
    );
    expect(within(speech).getByTestId("privacy-asr")).toHaveTextContent(
      "音频发送到内置服务；额度用完时改发给 Groq",
    );
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(within(speech).getByTestId("current-asr")).toHaveTextContent(
        "当前：Groq · whisper-large-v3（备用）",
      );
    });
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByTestId("settings-ai"));
    const ai = screen.getByTestId("phone-ai");
    expect(within(ai).getByTestId("current-llm")).toHaveTextContent("当前：内置服务 · qwen3.8-27b");
    expect(within(ai).getByTestId("privacy-llm")).toHaveTextContent("文本发送到内置服务");
    expect(within(ai).getByTestId("privacy-llm")).not.toHaveTextContent("额度用完");
    backend.destroy();
  });

  it("an AI polish that cannot run says why", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: { role: "phone", builtIn: {} } });
    await user.click(within(await openSettings(user)).getByTestId("settings-ai"));
    expect(await screen.findByTestId("refine-not-ready")).toBeInTheDocument();
    backend.destroy();
  });

  it("regression: the four phone languages fit two columns and update the current page in Traditional Chinese", async () => {
    // PR #301: four unbreakable labels on one line exceeded the space on a narrow phone.
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-appearance"));
    const languages = screen.getByRole("radiogroup", { name: "界面语言" });
    expect(languages).toHaveClass("grid-cols-2");
    expect(
      within(languages)
        .getAllByRole("radio")
        .map((choice) => choice.textContent),
    ).toEqual(LOCALE_SETTINGS.map((locale) => localeLabel(locale, zhT.t)));
    await user.click(within(languages).getByRole("radio", { name: "繁體中文" }));
    expect(
      await screen.findByRole("heading", { name: "外觀與語言", level: 1 }),
    ).toBeInTheDocument();
    expect(backend.peek().settings.locale).toBe("zh-tw");
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-TW"));
    expect(within(languages).getByRole("radio", { name: "繁體中文" })).toBeChecked();
    await user.click(within(languages).getByRole("radio", { name: "跟隨系統" }));
    await waitFor(() => expect(document.documentElement.lang).toBe("zh-CN"));
    expect(backend.peek().settings.locale).toBe("system");
    backend.destroy();
  });

  it("the appearance page sets the language and the theme", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-appearance"));
    const page = screen.getByTestId("phone-appearance");
    await user.click(within(page).getByRole("radio", { name: "English" }));
    await waitFor(() => {
      expect(backend.peek().settings.locale).toBe("en");
    });
    expect(
      await screen.findByRole("heading", { name: "Appearance and language", level: 1 }),
    ).toBeInTheDocument();
    await user.click(within(page).getByRole("radio", { name: "简体中文" }));
    await waitFor(() => {
      expect(backend.peek().settings.locale).toBe("zh-cn");
    });
    // Following the system, a pair is chosen; off again, a tile chooses the theme.
    expect(backend.peek().settings.follow_system_theme).toBe(false);
    // The switch is named whether it is on or off: a screen reader read only 「开关，关」 before.
    await user.click(within(page).getByRole("switch", { name: "跟随系统" }));
    await waitFor(() => {
      expect(backend.peek().settings.follow_system_theme).toBe(true);
    });
    await user.click(within(page).getByRole("radio", { name: "青岚与深海" }));
    await waitFor(() => {
      expect(backend.peek().settings.system_theme_pair).toBe("mint");
    });
    expect(document.documentElement.dataset.theme).toBe("mint");
    await user.click(within(page).getByRole("switch", { name: "跟随系统" }));
    await waitFor(() => {
      expect(backend.peek().settings.follow_system_theme).toBe(false);
    });
    const group = within(page).getByRole("radiogroup", { name: "主题" });
    await user.click(within(group).getByRole("radio", { name: "暗黑" }));
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("dark");
    });
    backend.destroy();
  });

  it("following the system, the phone takes its dark scheme and says which one it follows", async () => {
    const user = userEvent.setup();
    // jsdom has no matchMedia: this phone's system is dark for the length of the test.
    const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" }),
    });
    try {
      const { backend } = renderApp({
        mock: { role: "phone", settings: { follow_system_theme: true } },
      });
      await user.click(within(await openSettings(user)).getByTestId("settings-appearance"));
      expect(screen.getByTestId("phone-appearance")).toHaveTextContent(
        "系统为浅色时用「澄空」，深色时用「夜空」。当前系统：深色",
      );
      // Following a dark system paints the dark theme of the chosen pair.
      await waitFor(() => {
        expect(document.documentElement.dataset.theme).toBe("glass_dark");
      });
      backend.destroy();
    } finally {
      if (original === undefined) delete (window as { matchMedia?: unknown }).matchMedia;
      else Object.defineProperty(window, "matchMedia", original);
    }
  });

  it("the recording page sets the longest take", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-recording"));
    await chooseOption(user, screen.getByTestId("recording-max-minutes"), "60");
    await waitFor(() => {
      expect(backend.peek().settings.recording.max_minutes).toBe(60);
    });
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByTestId("settings-recording")).toHaveTextContent("单次最长 1 小时");
    backend.destroy();
  });

  it("about names the version and the AGPL licence and opens the project's pages", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-about"));
    const page = screen.getByTestId("phone-about");
    expect(page).toHaveTextContent("AGPL-3.0-or-later");
    await user.click(within(page).getByRole("button", { name: "源代码" }));
    await user.click(within(page).getByRole("button", { name: "发布版本" }));
    expect(backend.linksOpened).toEqual(["source", "releases"]);
    vi.spyOn(backend, "projectLinkOpen").mockRejectedValueOnce(new Error("opener: 没有浏览器"));
    await user.click(within(page).getByRole("button", { name: "源代码" }));
    expect(await screen.findByText("出错了 · 没有浏览器")).toBeInTheDocument();
    backend.destroy();
  });

  it("about opens the privacy policy in the interface's language", async () => {
    // Google Play asks an app that records audio to link its privacy policy inside the app too
    // (the Play listing, 2026-10-08).
    const user = userEvent.setup();
    const { backend } = renderApp();
    await user.click(within(await openSettings(user)).getByTestId("settings-about"));
    const page = screen.getByTestId("phone-about");
    await user.click(within(page).getByRole("button", { name: "隐私政策" }));
    expect(backend.guidesOpened).toEqual([{ page: "privacy", locale: "zh-CN" }]);
    vi.spyOn(backend, "guideOpen").mockRejectedValueOnce(new Error("opener: 没有浏览器"));
    await user.click(within(page).getByRole("button", { name: "隐私政策" }));
    expect(await screen.findByText("出错了 · 没有浏览器")).toBeInTheDocument();
    backend.destroy();
  });
});
