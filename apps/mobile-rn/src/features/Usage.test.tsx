// The built-in service's usage on the phone (docs/dictation.md §27; Penpot 「用量与额度」 boards
// 15–16) and the floating bubble's settings (§20.12, boards 18a/18b): the talk card's line and its
// used-up state, the notices, 设置 › 用量, and 设置 › 悬浮球 on a fake native side.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { defaultEngineSettings } from "@voltip/shared";
import { MOCK_ENGINE_BUILTIN, MockBackend, sampleUsage } from "@voltip/shared/mock";

import type { BubbleConfig, BubbleControl, BubbleStatus } from "../backend/bubble";
import { openTab, renderApp } from "../test/render";

/** A paired computer, online or not. */
function computer(online: boolean) {
  return {
    device: {
      device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b",
      public_key: "1".repeat(64),
      name: "Studio",
      platform: "windows",
      fingerprint: "AB:CD",
      trusted_at: 1_758_700_000,
      last_seen: 1_758_700_600,
    },
    connection: { state: online ? "online" : "offline" },
  } as never;
}

describe("the talk card while the phone recognises with the built-in service", () => {
  // Candidate 50729976041: Hermes crashed in format → usageInline → TalkUsageLine
  // when the signed APK received the first quota from the built-in service.
  it("regression: the first built-in quota renders without Intl.PluralRules on Hermes", async () => {
    const saved = Object.getOwnPropertyDescriptor(Intl, "PluralRules");
    Reflect.deleteProperty(Intl, "PluralRules");
    try {
      await renderApp({ mock: { usage: sampleUsage("ok") } });
      expect(await screen.findByTestId("talk-usage-text")).toHaveTextContent(
        "内置服务 · 今日 23 / 60 分钟",
      );
      expect(screen.getByTestId("phone-mic-hold")).toBeEnabled();
    } finally {
      if (saved) Object.defineProperty(Intl, "PluralRules", saved);
    }
  });

  it("ends with today's usage and a bar", async () => {
    await renderApp({ mock: { usage: sampleUsage("ok") } });
    expect(await screen.findByTestId("talk-usage-text")).toHaveTextContent(
      "内置服务 · 今日 23 / 60 分钟",
    );
    expect(screen.getByTestId("talk-usage-bar")).toHaveProp(
      "accessibilityValue",
      expect.objectContaining({ now: 38 }),
    );
    expect(screen.queryByTestId("usage-notice-asr_near")).toBeNull();
  });

  it("says only what was used while the service counts without a limit", async () => {
    await renderApp({ mock: { usage: sampleUsage("count") } });
    expect(await screen.findByTestId("talk-usage-text")).toHaveTextContent(
      /^内置服务 · 今日已用 23 分钟$/,
    );
    expect(screen.queryByTestId("talk-usage-bar")).toBeNull();
    expect(screen.queryByTestId("usage-notice-asr_near")).toBeNull();
  });

  it("turns amber from 80 % with a notice per service, each closed for the day", async () => {
    const { backend } = await renderApp({ mock: { usage: sampleUsage("near") } });
    expect(await screen.findByTestId("talk-usage-text")).toHaveTextContent(
      "内置服务 · 今日剩余 8 分钟",
    );
    const asr = screen.getByTestId("usage-notice-asr_near");
    expect(asr).toHaveTextContent(/内置识别今日剩余 8 分钟/);
    // No computer to send to: the other way on is another provider.
    expect(screen.getByTestId("usage-notice-asr_near-body")).toHaveTextContent(
      /重置；也可以在「语音模型」中选择其他服务商。$/,
    );
    expect(screen.getByTestId("usage-notice-refine_near")).toHaveTextContent(
      /内置 AI 润色今日剩余 14 次/,
    );
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(screen.getByTestId("usage-notice-asr_near-close"));
    expect(invoke).toHaveBeenCalledWith("usage_notice_dismiss", { notice: "asr_near" });
    await waitFor(() => {
      expect(screen.queryByTestId("usage-notice-asr_near")).toBeNull();
    });
    expect(screen.getByTestId("usage-notice-refine_near")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("usage-notice-refine_near-open"));
    expect(await screen.findByTestId("phone-ai")).toBeOnTheScreen();
  });

  it("starts no take once recognition is used up, and offers another model", async () => {
    const { backend } = await renderApp({ mock: { usage: sampleUsage("out") } });
    const invoke = jest.spyOn(backend, "invoke");
    const out = await screen.findByTestId("talk-usage-out");
    expect(out).toHaveTextContent(/^今日内置识别额度已用完/);
    expect(out).toHaveTextContent(/重置 · 可以在「语音模型」中换用其他服务商/);
    expect(screen.getByTestId("phone-mic-hold")).toBeDisabled();
    expect(screen.queryByTestId("phone-mic-label")).toBeNull();
    expect(screen.queryByTestId("talk-usage-to-desktop")).toBeNull();
    expect(screen.getByTestId("usage-notice-asr_out-body")).toHaveTextContent(
      /^(还有 .*|不到 1 分钟)重置，可以在「语音模型」中选择其他服务商。$/,
    );
    expect(invoke).not.toHaveBeenCalledWith("dictation_start");
    await fireEvent.press(screen.getByTestId("talk-usage-switch"));
    expect(await screen.findByTestId("phone-speech")).toBeOnTheScreen();
  });

  it("offers the computer online instead, which then takes the recording", async () => {
    await renderApp({ mock: { usage: sampleUsage("out"), devices: [computer(true)] } });
    // A computer online is the default route: no built-in usage on that card.
    expect(await screen.findByTestId("phone-route-computer")).toBeChecked();
    expect(screen.queryByTestId("talk-usage")).toBeNull();
    expect(screen.queryByTestId("usage-notice-asr_out")).toBeNull();
    await fireEvent.press(screen.getByTestId("phone-route-phone"));
    expect(screen.getByTestId("talk-usage-out")).toHaveTextContent(
      /重置 · 可以改为发送到电脑，由电脑识别/,
    );
    expect(screen.getByTestId("usage-notice-asr_out-body")).toHaveTextContent(
      /重置，可改为发送到电脑识别。$/,
    );
    await fireEvent.press(screen.getByTestId("talk-usage-to-desktop"));
    expect(screen.getByTestId("phone-route-computer")).toBeChecked();
    expect(screen.getByTestId("phone-mic-hold")).toBeEnabled();
  });

  it("stays ready while a fallback model stands in, and the notice names it", async () => {
    const backend = new MockBackend({
      role: "phone",
      now: () => 1_758_700_000_000,
      builtIn: {
        asr: {
          model: MOCK_ENGINE_BUILTIN.asr_model,
          models: [MOCK_ENGINE_BUILTIN.asr_model, "qwen3-asr-flash"],
          key: true,
        },
        llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
      },
      usage: sampleUsage("out"),
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_fallback: {
            enabled: true,
            models: [{ provider: "builtin", model: "qwen3-asr-flash" }],
          },
        },
      },
    });
    await renderApp({ backend });
    expect(await screen.findByTestId("usage-notice-asr_out-body")).toHaveTextContent(
      /在此之前由候补模型 qwen3-asr-flash 识别。$/,
    );
    expect(screen.queryByTestId("talk-usage-out")).toBeNull();
    expect(screen.getByTestId("phone-mic-hold")).toBeEnabled();
  });

  it("shows nothing of the built-in service while recognition uses another provider", async () => {
    await renderApp({
      mock: {
        usage: sampleUsage("out"),
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      },
    });
    expect(await screen.findByTestId("phone-mic-hold")).toBeEnabled();
    expect(screen.queryByTestId("talk-usage")).toBeNull();
    expect(screen.queryByTestId("talk-usage-out")).toBeNull();
    expect(screen.queryByTestId("usage-notice-asr_out")).toBeNull();
    // The clean-up still uses the built-in service: its notice stays.
    expect(screen.getByTestId("usage-notice-refine_out")).toBeOnTheScreen();
  });
});

describe("设置 › 用量 (board 16)", () => {
  it("sums both services on its row and shows each day against its limit", async () => {
    const { backend } = await renderApp({
      mock: { usage: sampleUsage("ok"), devices: [computer(false)] },
    });
    await openTab("settings");
    const row = await screen.findByTestId("settings-usage");
    expect(row).toHaveTextContent(/识别 23 \/ 60 分钟 · 润色 41 \/ 100 次/);
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(row);
    expect(await screen.findByTestId("phone-usage")).toBeOnTheScreen();
    // The page asks the service again as it opens.
    expect(invoke).toHaveBeenCalledWith("usage_refresh");
    expect(screen.getByText(/^这部手机 · 内置服务每天/)).toBeOnTheScreen();
    const asr = screen.getByTestId("usage-card-asr");
    expect(within(asr).getByTestId("usage-status-asr")).toHaveTextContent("剩余 37 分钟");
    expect(within(asr).getByTestId("usage-numbers-asr")).toHaveTextContent("23 / 60 分钟");
    expect(within(asr).getByTestId("usage-reset-asr")).toHaveTextContent(/重置 · (还有|不到)/);
    const bars = within(asr).getAllByTestId("usage-week-bar");
    expect(bars).toHaveLength(7);
    expect(
      within(screen.getByTestId("usage-card-llm")).getByTestId("usage-status-llm"),
    ).toHaveTextContent("剩余 59 次");
    // Other providers, without the computer's on-device model.
    const others = screen.getAllByTestId("usage-other");
    expect(others).toHaveLength(2);
    expect(others[0]).toHaveTextContent(/^阿里云百炼 · 识别 38 分钟剩余额度请在百炼控制台查看$/);
    expect(others[1]).toHaveTextContent(/^Groq · 润色 312 次剩余额度请在服务商处查看$/);
    expect(screen.getByTestId("usage-computer-note")).toHaveTextContent(
      "发送到电脑的录音计入电脑的用量。",
    );
  });

  it("offers 重试 while the numbers cannot be fetched, and says which service uses another provider", async () => {
    const { backend } = await renderApp({
      mock: {
        usage: sampleUsage("unknown"),
        settings: { engines: { ...defaultEngineSettings(), llm_provider: "groq" } },
      },
    });
    await openTab("settings");
    expect(await screen.findByTestId("settings-usage")).toHaveTextContent(/用量暂时无法获取/);
    await fireEvent.press(screen.getByTestId("settings-usage"));
    const asr = await screen.findByTestId("usage-card-asr");
    expect(asr).toHaveTextContent(/无法获取用量暂时无法获取/);
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(within(asr).getByTestId("usage-retry-asr"));
    expect(invoke).toHaveBeenCalledWith("usage_refresh");
    expect(screen.getByTestId("usage-not-in-use-llm")).toHaveTextContent(
      "润色现在使用的是Groq，不计入内置服务的额度",
    );
    expect(screen.queryByTestId("usage-not-in-use-asr")).toBeNull();
    expect(screen.queryByTestId("usage-computer-note")).toBeNull();
  });

  it("says only what was used in the counting period", async () => {
    // 2026-11-07, the user: today's usage shows the amount used, not 暂不限量 or 统计期间不设上限.
    await renderApp({ mock: { usage: sampleUsage("count") } });
    await openTab("settings");
    const row = await screen.findByTestId("settings-usage");
    expect(row).toHaveTextContent(/识别 23 分钟 · 润色 41 次/);
    expect(row).not.toHaveTextContent(/暂不限量|不设上限/);
    await fireEvent.press(row);
    const asr = await screen.findByTestId("usage-card-asr");
    expect(within(asr).getByTestId("usage-numbers-asr")).toHaveTextContent(/^23 分钟$/);
    expect(within(asr).queryByTestId("usage-status-asr")).toBeNull();
    expect(within(asr).getByTestId("usage-reset-asr")).toHaveTextContent(/重置 · (还有|不到)/);
    const llm = screen.getByTestId("usage-card-llm");
    expect(within(llm).getByTestId("usage-numbers-llm")).toHaveTextContent(/^41 次$/);
    expect(within(llm).queryByTestId("usage-status-llm")).toBeNull();
    expect(screen.getByTestId("phone-usage")).not.toHaveTextContent(/暂不限量|不设上限/);
  });

  it("follows the service's reports from counting to limits and back, without a restart", async () => {
    const { backend } = await renderApp({ mock: { usage: sampleUsage("count") } });
    expect(await screen.findByTestId("talk-usage-text")).toHaveTextContent(
      /^内置服务 · 今日已用 23 分钟$/,
    );
    expect(screen.queryByTestId("talk-usage-bar")).toBeNull();
    // The service sets its limits: the next answer's report (or question) says so.
    await act(async () => {
      backend.simulateUsage({ quota: sampleUsage("ok").quota });
    });
    expect(screen.getByTestId("talk-usage-text")).toHaveTextContent("内置服务 · 今日 23 / 60 分钟");
    expect(screen.getByTestId("talk-usage-bar")).toBeOnTheScreen();
    await openTab("settings");
    expect(await screen.findByTestId("settings-usage")).toHaveTextContent(
      /识别 23 \/ 60 分钟 · 润色 41 \/ 100 次/,
    );
    await fireEvent.press(screen.getByTestId("settings-usage"));
    const asr = await screen.findByTestId("usage-card-asr");
    expect(within(asr).getByTestId("usage-status-asr")).toHaveTextContent("剩余 37 分钟");
    expect(within(asr).getByTestId("usage-numbers-asr")).toHaveTextContent("23 / 60 分钟");
    // And back to counting.
    await act(async () => {
      backend.simulateUsage({ quota: sampleUsage("count").quota });
    });
    expect(within(asr).queryByTestId("usage-status-asr")).toBeNull();
    expect(within(asr).getByTestId("usage-numbers-asr")).toHaveTextContent(/^23 分钟$/);
  });

  it("is not there in a build without the built-in service", async () => {
    await renderApp({ mock: { builtIn: {} } });
    await openTab("settings");
    await screen.findByTestId("settings-speech");
    expect(screen.queryByTestId("settings-usage")).toBeNull();
  });
});

/** A bubble's native side: granted what `permissions` says, running once enabled with all three. */
function fakeBubble(initial: Partial<BubbleStatus> = {}) {
  let status: BubbleStatus = {
    enabled: false,
    running: false,
    permissions: { microphone: true, overlay: false, notifications: false },
    mode: "hold",
    showResult: true,
    showDiscard: false,
    pasteEnabled: false,
    directPasteEnabled: false,
    pasteDebugEnabled: false,
    pasteDisclosureAccepted: false,
    accessibilityEnabled: false,
    accessibilityLabel: "Voltip 手势粘贴",
    autoStowSeconds: 0,
    ...initial,
  };
  const ready = () =>
    status.permissions.microphone && status.permissions.overlay && status.permissions.notifications;
  const grant = (permission: keyof BubbleStatus["permissions"]) => {
    status = { ...status, permissions: { ...status.permissions, [permission]: true } };
  };
  const listeners = new Set<() => void>();
  const control = {
    status: jest.fn(() => Promise.resolve(status)),
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
    configure: jest.fn((config: BubbleConfig) => {
      const enabled = config.enabled ?? status.enabled;
      const gesture = config.pasteEnabled ?? status.pasteEnabled;
      const direct = config.directPasteEnabled ?? status.directPasteEnabled;
      const confirmed =
        config.acceptPasteDisclosure === true &&
        (config.pasteEnabled === true || config.directPasteEnabled === true);
      const pasteDisclosureAccepted =
        (gesture || direct) && (confirmed || status.pasteDisclosureAccepted);
      status = {
        ...status,
        enabled,
        mode: config.mode ?? status.mode,
        showResult: config.showResult ?? status.showResult,
        showDiscard: config.showDiscard ?? status.showDiscard,
        pasteEnabled: gesture && (status.pasteEnabled || pasteDisclosureAccepted),
        directPasteEnabled: direct && pasteDisclosureAccepted,
        pasteDisclosureAccepted,
        pasteDebugEnabled: enabled && (config.pasteDebugEnabled ?? status.pasteDebugEnabled),
        autoStowSeconds: config.autoStowSeconds ?? status.autoStowSeconds,
        running: enabled && ready(),
      };
      if (!status.pasteDebugEnabled) delete status.pasteDebugLog;
      return Promise.resolve(status);
    }),
    requestMicrophone: jest.fn(() => {
      grant("microphone");
      return Promise.resolve(true);
    }),
    requestNotifications: jest.fn(() => {
      grant("notifications");
      return Promise.resolve(true);
    }),
    openOverlaySettings: jest.fn(() => {
      grant("overlay");
      return Promise.resolve();
    }),
    openAccessibilitySettings: jest.fn(() => Promise.resolve()),
    openAppSettings: jest.fn(() => Promise.resolve()),
  } satisfies BubbleControl;
  return {
    ...control,
    peek: () => status,
    changed: () => {
      for (const listener of listeners) listener();
    },
  };
}

async function openBubble() {
  await openTab("settings");
  await fireEvent.press(await screen.findByTestId("settings-bubble"));
  return screen.findByTestId("phone-bubble");
}

describe("设置 › 悬浮球 (boards 18a/18b)", () => {
  it("lists the permissions still missing, each with its way, before it can be switched on", async () => {
    const bubble = fakeBubble();
    await renderApp({ bubble });
    await openTab("settings");
    expect(await screen.findByTestId("settings-bubble")).toHaveTextContent(
      /悬浮球在其他应用上方显示说话按钮/,
    );
    await fireEvent.press(screen.getByTestId("settings-bubble"));
    expect(await screen.findByTestId("bubble-progress")).toHaveTextContent("已完成 1 / 3 项");
    expect(screen.getByTestId("bubble-toggle")).toBeDisabled();
    expect(screen.getByTestId("bubble-permission-microphone-granted")).toHaveTextContent("已允许");
    await fireEvent.press(screen.getByTestId("bubble-permission-overlay-grant"));
    expect(bubble.openOverlaySettings).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("bubble-permission-overlay-granted")).toBeOnTheScreen();
    expect(screen.getByTestId("bubble-progress")).toHaveTextContent("已完成 2 / 3 项");
    await fireEvent.press(screen.getByTestId("bubble-permission-notifications-grant"));
    expect(bubble.requestNotifications).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId("bubble-toggle")).toBeEnabled();
    });
    expect(screen.queryByTestId("bubble-progress")).toBeNull();
    expect(screen.queryByTestId("bubble-permission-microphone")).toBeNull();
  });

  it("switches on with the dictionary's texts, and keeps its options", async () => {
    const bubble = fakeBubble({
      permissions: { microphone: true, overlay: true, notifications: true },
    });
    const { backend } = await renderApp({ bubble, mock: { usage: sampleUsage("ok") } });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("bubble-toggle")).toBeChecked();
    });
    const config = bubble.configure.mock.calls[0]?.[0];
    expect(config).toEqual({ enabled: true, strings: expect.any(Object) });
    expect(bubble.peek()).toMatchObject({
      enabled: true,
      mode: "hold",
      showResult: true,
      showDiscard: false,
    });
    expect(config?.strings.copied).toBe("已复制 · 长按输入框粘贴");
    expect(config?.strings.expand).toBe("展开悬浮球");
    expect(config?.strings.failed).toBe("未完成：{message}");
    expect(config?.strings.bodyHold).toBe("按住悬浮球说话，识别结果复制到剪贴板");
    expect(screen.getByTestId("bubble-toggle")).toHaveTextContent(/已开启 · 通知栏中可随时关闭/);
    // How to tuck it into the edge, under how to talk.
    expect(screen.getByTestId("bubble-stow-hint")).toHaveTextContent(
      "将悬浮球拖出屏幕边缘后松开，可收起为一个小把手；轻点把手或将它向内拉即可恢复。",
    );
    await fireEvent.press(screen.getByTestId("bubble-mode-tap"));
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ enabled: true, mode: "tap", showResult: true });
    });
    await fireEvent.press(screen.getByTestId("bubble-show-result"));
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ mode: "tap", showResult: false });
    });
    // AI 润色 is the same switch as 说话's and AI 模型's.
    await fireEvent.press(screen.getByTestId("bubble-refine"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(screen.getByTestId("bubble-usage")).toHaveTextContent(
      "使用内置服务时计入这部手机的用量 · 今日 23 / 60 分钟",
    );
    const guide = jest.spyOn(backend, "guideOpen");
    await fireEvent.press(screen.getByTestId("bubble-vendor"));
    expect(guide).toHaveBeenCalledWith("bubble", "zh-CN");
  });

  it("shows the amount used alone in the counting period", async () => {
    const bubble = fakeBubble({
      permissions: { microphone: true, overlay: true, notifications: true },
    });
    await renderApp({ bubble, mock: { usage: sampleUsage("count") } });
    await openBubble();
    expect(await screen.findByTestId("bubble-usage")).toHaveTextContent(
      /^使用内置服务时计入这部手机的用量 · 今日已用 23 分钟$/,
    );
  });

  it("shows 不复制 beside the result only when asked, and only while the result shows", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: { microphone: true, overlay: true, notifications: true },
    });
    await renderApp({ bubble });
    await openBubble();
    const discard = await screen.findByTestId("bubble-show-discard");
    expect(discard).not.toBeChecked();
    expect(discard).toHaveTextContent(/显示「不复制」按钮在识别结果旁显示，点一下清空剪贴板/);
    await fireEvent.press(discard);
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ enabled: true, showResult: true, showDiscard: true });
    });
    await waitFor(() => {
      expect(screen.getByTestId("bubble-show-discard")).toBeChecked();
    });
    // Without the result there is no card for it: the switch waits for 显示识别结果.
    await fireEvent.press(screen.getByTestId("bubble-show-result"));
    await waitFor(() => {
      expect(screen.getByTestId("bubble-show-discard")).toBeDisabled();
    });
    expect(bubble.peek()).toMatchObject({ showResult: false, showDiscard: true });
    expect(screen.getByTestId("bubble-show-discard")).toHaveTextContent(
      /打开「显示识别结果」后可用/,
    );
  });

  it("says so when the system did not let it start", async () => {
    const bubble = fakeBubble({
      permissions: { microphone: true, overlay: true, notifications: true },
    });
    bubble.configure.mockResolvedValueOnce({ ...bubble.peek(), enabled: true, running: false });
    await renderApp({ bubble });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-toggle"));
    expect(await screen.findByText("悬浮球未能开启，请稍后重试")).toBeOnTheScreen();
  });

  it("comes back with the app when it was on, in the app's language", async () => {
    const bubble = fakeBubble({
      enabled: true,
      mode: "tap",
      showDiscard: true,
      permissions: { microphone: true, overlay: true, notifications: true },
    });
    await renderApp({ bubble, language: "en", mock: { settings: { locale: "system" } } });
    await waitFor(() => {
      expect(bubble.configure).toHaveBeenCalledTimes(1);
    });
    const config = bubble.configure.mock.calls[0]?.[0];
    expect(config).toEqual({ strings: expect.any(Object) });
    expect(bubble.peek()).toMatchObject({ enabled: true, mode: "tap", showDiscard: true });
    expect(config?.strings.stow).toBe("Tuck in at the side of the screen");
    expect(config?.strings.bodyTap).toBe(
      "Tap the bubble to talk; the result is copied to the clipboard",
    );
    await openTab("settings");
    expect(await screen.findByTestId("settings-bubble")).toHaveTextContent(/Floating bubbleOn/);
  });

  it("leaves a bubble that is off alone, and is not in 设置 without a native side", async () => {
    const bubble = fakeBubble();
    const { unmount } = await renderApp({ bubble });
    await openTab("settings");
    await screen.findByTestId("settings-bubble");
    await act(async () => {
      await Promise.resolve();
    });
    expect(bubble.configure).not.toHaveBeenCalled();
    await unmount();
    await renderApp();
    await openTab("settings");
    await screen.findByTestId("settings-speech");
    expect(screen.queryByTestId("settings-bubble")).toBeNull();
  });
});

describe("设置 › 悬浮球 › 手势粘贴、直接粘贴 and 空闲时自动收起 (docs/dictation.md §20.12)", () => {
  const granted = { microphone: true, overlay: true, notifications: true };

  // A Xiaomi 17 Pro Max still reported noWindow with both an editor and the keyboard
  // visible. The user should be able to opt in and copy a single report manually.
  it("regression: paste debugging is opt-in, selectable and never written back", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      directPasteEnabled: true,
      pasteDisclosureAccepted: true,
      accessibilityEnabled: true,
    });
    await renderApp({ bubble });
    await openBubble();
    const toggle = await screen.findByTestId("bubble-paste-debug");
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveTextContent(/粘贴调试/);
    expect(screen.queryByTestId("bubble-paste-debug-empty")).toBeNull();
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    await fireEvent.press(toggle);
    expect(bubble.configure).toHaveBeenLastCalledWith({
      pasteDebugEnabled: true,
      strings: expect.any(Object),
    });
    expect(await screen.findByTestId("bubble-paste-debug-empty")).toHaveTextContent(/悬浮球/);
    expect(screen.getByTestId("bubble-paste-debug")).toBeChecked();
    expect(screen.getByTestId("bubble-paste-debug")).toHaveTextContent(/不上传/);
    const report =
      "api=37 mode=direct connected=true\nphase=capture ms=12 result=found\nwindows=3 apps=1 focus=none active=app cache=off\nglobal=none windowRoot=skip activeRoot=ok owner=focused\nresult=requested connected=true";
    bubble.status.mockResolvedValueOnce({ ...bubble.peek(), pasteDebugLog: report });
    await act(async () => {
      bubble.changed();
    });
    const log = await screen.findByTestId("bubble-paste-debug-log");
    expect(log).toHaveProp("selectable", true);
    expect(log).toHaveTextContent(report, { normalizer: (text) => text });
    expect(screen.queryByTestId("bubble-paste-debug-empty")).toBeNull();
    await act(async () => {
      bubble.changed();
    });
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    expect(screen.getByTestId("bubble-paste-debug-empty")).toBeOnTheScreen();
    bubble.status.mockResolvedValueOnce({ ...bubble.peek(), pasteDebugLog: report });
    await act(async () => {
      bubble.changed();
    });
    await fireEvent.press(screen.getByTestId("bubble-paste-debug"));
    expect(bubble.configure).toHaveBeenLastCalledWith({
      pasteDebugEnabled: false,
      strings: expect.any(Object),
    });
    await waitFor(() => expect(screen.getByTestId("bubble-paste-debug")).not.toBeChecked());
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    expect(screen.queryByTestId("bubble-paste-debug-empty")).toBeNull();
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
  });

  it("offers paste debugging only with the bubble and a paste mode, and always allows turning it off", async () => {
    const bubble = fakeBubble({
      permissions: granted,
      pasteEnabled: true,
      pasteDisclosureAccepted: true,
    });
    await renderApp({ bubble });
    await openBubble();
    await screen.findByTestId("bubble-paste-enabled");
    expect(screen.queryByTestId("bubble-paste-debug")).toBeNull();
    await fireEvent.press(screen.getByTestId("bubble-toggle"));
    expect(await screen.findByTestId("bubble-paste-debug")).not.toBeChecked();
    await fireEvent.press(screen.getByTestId("bubble-paste-debug"));
    await waitFor(() => expect(screen.getByTestId("bubble-paste-debug")).toBeChecked());
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    await waitFor(() => expect(screen.getByTestId("bubble-paste-enabled")).not.toBeChecked());
    expect(screen.getByTestId("bubble-paste-debug")).toBeChecked();
    await fireEvent.press(screen.getByTestId("bubble-paste-debug"));
    await waitFor(() => expect(screen.queryByTestId("bubble-paste-debug")).toBeNull());
  });

  it("hides the paste debug log after stopping the bubble", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      pasteEnabled: true,
      pasteDisclosureAccepted: true,
      pasteDebugEnabled: true,
      pasteDebugLog: "api=37",
    });
    await renderApp({ bubble });
    await openBubble();
    await screen.findByTestId("bubble-paste-debug-log");
    await fireEvent.press(screen.getByTestId("bubble-toggle"));
    await waitFor(() => expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull());
    expect(bubble.configure).toHaveBeenLastCalledWith({
      enabled: false,
      strings: expect.any(Object),
    });
    expect(screen.queryByTestId("bubble-paste-debug")).toBeNull();
  });

  function debuggingBubble() {
    return fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      pasteEnabled: true,
      pasteDisclosureAccepted: true,
      pasteDebugEnabled: true,
      pasteDebugLog: "api=37 mode=swipe",
    });
  }

  // The native side has already cleared the report. A failed follow-up status call
  // used to leave the old log visible and selectable on the settings page.
  it.each(["bubble-paste-debug", "bubble-toggle"])(
    "regression: switching off %s drops the log even if the next status read fails",
    async (id) => {
      const bubble = debuggingBubble();
      await renderApp({ bubble });
      await openBubble();
      await screen.findByTestId("bubble-paste-debug-log");
      bubble.status.mockRejectedValueOnce(new Error("status unavailable"));
      await fireEvent.press(screen.getByTestId(id));
      expect(bubble.peek().pasteDebugEnabled).toBe(false);
      expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
      expect(screen.getByTestId(id)).not.toBeChecked();
    },
  );

  it("regression: a failed refresh after a bubble change cannot revive a stale debug log", async () => {
    const bubble = debuggingBubble();
    await renderApp({ bubble });
    await openBubble();
    await screen.findByTestId("bubble-paste-debug-log");
    const previous = bubble.peek();
    let release!: (value: BubbleStatus) => void;
    const late = new Promise<BubbleStatus>((resolve) => {
      release = resolve;
    });
    bubble.status.mockReturnValueOnce(late);
    await act(async () => {
      bubble.changed();
    });
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    bubble.status.mockRejectedValueOnce(new Error("status unavailable"));
    await act(async () => {
      bubble.changed();
    });
    await act(async () => {
      release(previous);
      await late;
    });
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    expect(screen.getByTestId("bubble-paste-debug")).toBeChecked();
    bubble.status.mockResolvedValueOnce({ ...previous, pasteDebugLog: "api=37 result=requested" });
    await act(async () => {
      bubble.changed();
    });
    expect(screen.getByTestId("bubble-paste-debug-log")).toHaveTextContent(
      "api=37 result=requested",
    );
  });

  it("ignores a late stop acknowledgement after debugging has been switched back on", async () => {
    const bubble = debuggingBubble();
    await renderApp({ bubble });
    await openBubble();
    await screen.findByTestId("bubble-paste-debug-log");
    const stopped = { ...bubble.peek(), pasteDebugEnabled: false };
    delete stopped.pasteDebugLog;
    let release!: (status: BubbleStatus) => void;
    const delayed = new Promise<BubbleStatus>((resolve) => {
      release = resolve;
    });
    bubble.configure.mockReturnValueOnce(delayed);
    await fireEvent.press(screen.getByTestId("bubble-paste-debug"));
    expect(screen.queryByTestId("bubble-paste-debug-log")).toBeNull();
    // Native change notification precedes the response to the original request.
    bubble.status.mockResolvedValueOnce(stopped);
    await act(async () => {
      bubble.changed();
    });
    expect(screen.getByTestId("bubble-paste-debug")).not.toBeChecked();
    const current = "api=37 result=found";
    bubble.status.mockResolvedValueOnce({ ...bubble.peek(), pasteDebugLog: current });
    await fireEvent.press(screen.getByTestId("bubble-paste-debug"));
    await screen.findByTestId("bubble-paste-debug-log");
    bubble.status.mockRejectedValueOnce(new Error("status unavailable"));
    await act(async () => {
      release(stopped);
      await delayed;
    });
    expect(screen.getByTestId("bubble-paste-debug")).toBeChecked();
    expect(screen.getByTestId("bubble-paste-debug-log")).toHaveTextContent(current);
  });

  // Xiaomi 0.3.4: direct paste did nothing and only the one-second check was seen. The next
  // write before the first status refresh must not overwrite the new paste option.
  it("regression: a second bubble switch preserves the first and ignores late status", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      showResult: false,
      pasteEnabled: true,
      pasteDisclosureAccepted: true,
      accessibilityEnabled: true,
    });
    await renderApp({ bubble });
    await openBubble();
    const direct = await screen.findByTestId("bubble-direct-paste-enabled");
    let release!: (status: BubbleStatus) => void;
    const delayed = new Promise<BubbleStatus>((resolve) => {
      release = resolve;
    });
    bubble.status.mockReturnValueOnce(delayed);
    await fireEvent.press(direct);
    const afterPaste = bubble.peek();
    await fireEvent.press(screen.getByTestId("bubble-show-result"));
    await act(async () => {
      release(afterPaste);
      await delayed;
    });
    expect(bubble.peek()).toMatchObject({
      showResult: true,
      pasteEnabled: true,
      directPasteEnabled: true,
      pasteDisclosureAccepted: true,
    });
    expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked();
    expect(screen.getByTestId("bubble-show-result")).toBeChecked();
  });

  // A stale snapshot can arrive at startup after the notification turned the bubble off.
  it("regression: syncing bubble strings never restores stale settings", async () => {
    const bubble = fakeBubble({ permissions: granted });
    const current = bubble.peek();
    bubble.status.mockResolvedValueOnce({
      ...current,
      enabled: true,
      running: true,
      showResult: false,
    });
    await renderApp({ bubble });
    await waitFor(() => expect(bubble.configure).toHaveBeenCalledTimes(1));
    expect(bubble.peek()).toEqual(current);
    expect(bubble.configure).toHaveBeenCalledWith({ strings: expect.any(Object) });
  });

  // Turning off the last switch revokes consent before the refreshed status reaches the page.
  it("regression: a rejected switch asks for consent again before opening Accessibility", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      pasteEnabled: true,
      pasteDisclosureAccepted: true,
    });
    await renderApp({ bubble });
    await openBubble();
    const swipe = await screen.findByTestId("bubble-paste-enabled");
    bubble.status.mockResolvedValueOnce(bubble.peek());
    await fireEvent.press(swipe);
    expect(bubble.peek().pasteDisclosureAccepted).toBe(false);
    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
    expect(await screen.findByText("开启自动粘贴")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("shell-confirm"));
    await waitFor(() => expect(bubble.openAccessibilitySettings).toHaveBeenCalledTimes(1));
    expect(bubble.peek()).toMatchObject({ pasteEnabled: false, directPasteEnabled: true });
  });

  // On Xiaomi only a check appeared, even though manual paste worked afterwards. The result
  // can arrive after the user returns to the settings page, or disappear on the next take.
  it("regression: explains the previous paste without showing any dictated text", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      directPasteEnabled: true,
      pasteDisclosureAccepted: true,
      showResult: false,
      accessibilityEnabled: true,
    });
    const { unmount } = await renderApp({ bubble });
    await openBubble();
    await screen.findByTestId("bubble-direct-paste-enabled");
    expect(screen.queryByTestId("bubble-last-paste")).toBeNull();
    // Xiaomi 17 Pro Max reported noField across apps. Distinguish where the lookup stopped.
    for (const [lastPasteResult, message] of [
      ["noWindows", "上次系统没有提供窗口列表，无法确认要粘贴到哪个窗口。"],
      ["noWindow", "上次未能确认哪个应用窗口正在接收输入。请先点一下输入框。"],
      // HyperOS 4 showed noWindow in two apps, even with the keyboard visible.
      ["imeFocus", "上次焦点在输入法窗口。请先点一下应用中的输入框。"],
      ["systemFocus", "上次焦点在应用和输入法以外的窗口。请先回到应用中的输入框。"],
      ["otherDisplay", "上次输入窗口在另一块屏幕上。请在悬浮球所在的屏幕上输入。"],
      ["noActiveInput", "上次系统和当前窗口都未提供有焦点的输入框。请先点一下要输入的位置。"],
      ["unconfirmedOwner", "上次找到了输入框，但无法核实它是否属于当前获得焦点的窗口。"],
      ["noInput", "上次找到了应用窗口，但未能确定哪个输入框有焦点。说话前请先点一下输入框。"],
      ["windowMismatch", "上次输入框与当前窗口不一致，已停止自动粘贴。"],
      ["noField", "上次选中的位置不可编辑或不允许自动粘贴。"],
      ["declined", "上次无法确认是否已粘贴。请先查看输入框，确认文字未插入后再手动粘贴。"],
    ] as const) {
      bubble.status.mockResolvedValueOnce({ ...bubble.peek(), lastPasteResult });
      await act(async () => {
        bubble.changed();
      });
      expect(await screen.findByTestId("bubble-last-paste")).toHaveTextContent(message);
    }
    expect(screen.queryByTestId("bubble-paste-needs-service")).toBeNull();
    await act(async () => {
      bubble.changed();
    });
    expect(screen.queryByTestId("bubble-last-paste")).toBeNull();
    await unmount();
    bubble.status.mockClear();
    bubble.changed();
    expect(bubble.status).not.toHaveBeenCalled();
  });

  // PR #301: Android shows the system-localized service name even after an app language change.
  it("regression: paste instructions use the service name shown in Android settings", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      accessibilityLabel: "Voltip one-gesture paste",
    });
    await renderApp({ bubble, language: "zh-Hant" });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-direct-paste-enabled"));
    expect(await screen.findByText("開啟自動貼上")).toBeOnTheScreen();
    expect(screen.getByText(/啟用「Voltip one-gesture paste」/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("shell-confirm"));
    expect(await screen.findByTestId("bubble-paste-needs-service")).toHaveTextContent(
      /啟用「Voltip one-gesture paste」/,
    );
  });

  // PR #300 initially inferred consent to a lookup at recording start from the old swipe switch.
  it("regression: upgrading from gesture paste asks once before the first direct paste", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      accessibilityEnabled: true,
      pasteEnabled: true,
    });
    await renderApp({ bubble });
    await openBubble();
    expect(await screen.findByTestId("bubble-paste-enabled")).toBeChecked();
    // Restoring the old settings and synchronizing the app's language cannot grant consent.
    expect(bubble.configure).toHaveBeenCalledTimes(1);
    expect(bubble.configure.mock.calls[0]?.[0]).not.toHaveProperty("acceptPasteDisclosure");
    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    expect(await screen.findByText("开启自动粘贴")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("shell-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("shell-confirm")).toBeNull());
    expect(bubble.configure).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("bubble-paste-enabled")).toBeChecked();
    expect(screen.getByTestId("bubble-direct-paste-enabled")).not.toBeChecked();

    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    await fireEvent.press(await screen.findByTestId("shell-confirm"));
    await waitFor(() => expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked());
    expect(bubble.configure).toHaveBeenLastCalledWith({
      directPasteEnabled: true,
      acceptPasteDisclosure: true,
      strings: expect.any(Object),
    });
    expect(bubble.peek()).toMatchObject({ pasteEnabled: true, directPasteEnabled: true });
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    await waitFor(() =>
      expect(screen.getByTestId("bubble-direct-paste-enabled")).not.toBeChecked(),
    );
    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    await waitFor(() => expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked());
    expect(bubble.configure.mock.lastCall?.[0]).not.toHaveProperty("acceptPasteDisclosure");
  });

  // Revoke the shared permission when both switches are off, even if Android is still connected.
  it("regression: switching both paste modes off requires disclosure again", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      accessibilityEnabled: true,
    });
    await renderApp({ bubble });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-direct-paste-enabled"));
    await fireEvent.press(await screen.findByTestId("shell-confirm"));
    await waitFor(() => expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked());
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    await waitFor(() => expect(screen.getByTestId("bubble-paste-enabled")).toBeChecked());
    await fireEvent.press(screen.getByTestId("bubble-direct-paste-enabled"));
    await waitFor(() =>
      expect(screen.getByTestId("bubble-direct-paste-enabled")).not.toBeChecked(),
    );
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    await waitFor(() => expect(screen.getByTestId("bubble-paste-enabled")).not.toBeChecked());
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    expect(await screen.findByText("开启自动粘贴")).toBeOnTheScreen();
  });

  it("asks before turning paste on, and 暂不开启 leaves it off", async () => {
    const bubble = fakeBubble({ enabled: true, running: true, permissions: granted });
    await renderApp({ bubble });
    await openBubble();
    const paste = await screen.findByTestId("bubble-paste-enabled");
    expect(paste).not.toBeChecked();
    expect(paste).toHaveTextContent(/滑动松手自动粘贴/);
    expect(screen.getByTestId("bubble-direct-paste-enabled")).toHaveTextContent(/直接粘贴/);
    await fireEvent.press(paste);
    // Google Play's prominent disclosure: what the service looks at, when, and what it never does.
    expect(await screen.findByText("开启自动粘贴")).toBeOnTheScreen();
    expect(screen.getByText(/查询当前获得焦点的输入框属于哪个应用和窗口/)).toBeOnTheScreen();
    expect(screen.getByText(/不读取输入框中已有的文字，也不保存或上传这些信息/)).toBeOnTheScreen();
    expect(screen.getByTestId("shell-confirm")).toHaveTextContent("同意并开启");
    await fireEvent.press(screen.getByTestId("shell-confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByText("开启自动粘贴")).toBeNull();
    });
    // The app's start handed the bubble its texts once (useBubbleSync). Paste was never saved.
    expect(bubble.configure).not.toHaveBeenCalledWith(
      expect.objectContaining({ pasteEnabled: true }),
    );
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
    expect(screen.getByTestId("bubble-paste-enabled")).not.toBeChecked();
  });

  it("agreeing saves paste and opens Accessibility while its service is off, then shows the way there", async () => {
    const bubble = fakeBubble({ enabled: true, running: true, permissions: granted });
    await renderApp({ bubble });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-paste-enabled"));
    expect(await screen.findByTestId("shell-confirm-cancel")).toHaveTextContent("暂不开启");
    await fireEvent.press(screen.getByTestId("shell-confirm"));
    await waitFor(() => {
      expect(bubble.openAccessibilitySettings).toHaveBeenCalledTimes(1);
    });
    expect(bubble.configure).toHaveBeenLastCalledWith({
      pasteEnabled: true,
      acceptPasteDisclosure: true,
      strings: expect.any(Object),
    });
    expect(bubble.peek()).toMatchObject({ enabled: true, pasteEnabled: true, autoStowSeconds: 0 });
    expect(await screen.findByTestId("bubble-paste-needs-service")).toHaveTextContent(
      /还需在系统「无障碍」设置中启用「Voltip 手势粘贴」。启用之前，识别结果只会复制。/,
    );
    // An APK from GitHub: Android 13+ restricts its accessibility switch until App info allows it.
    expect(screen.getByTestId("bubble-paste-restricted")).toHaveTextContent(
      /从 GitHub 下载安装.*允许受限制的设置.*从 Google Play 安装不受此限制/,
    );
    await fireEvent.press(screen.getByTestId("bubble-paste-open-settings"));
    expect(bubble.openAccessibilitySettings).toHaveBeenCalledTimes(2);
    await fireEvent.press(screen.getByTestId("bubble-paste-app-info"));
    expect(bubble.openAppSettings).toHaveBeenCalledTimes(1);
  });

  it("with its service connected, agreeing only saves, and switching it off asks nothing", async () => {
    const bubble = fakeBubble({
      enabled: true,
      running: true,
      permissions: granted,
      accessibilityEnabled: true,
    });
    await renderApp({ bubble });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-paste-enabled"));
    await fireEvent.press(await screen.findByTestId("shell-confirm"));
    await waitFor(() => {
      expect(screen.getByTestId("bubble-paste-enabled")).toBeChecked();
    });
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
    expect(screen.queryByTestId("bubble-paste-needs-service")).toBeNull();
    const direct = screen.getByTestId("bubble-direct-paste-enabled");
    expect(direct).not.toBeChecked();
    await fireEvent.press(direct);
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ pasteEnabled: true, directPasteEnabled: true });
    });
    expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked();
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ pasteEnabled: false, directPasteEnabled: true });
    });
    expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked();
    expect(screen.queryByText("开启自动粘贴")).toBeNull();
  });

  it("direct paste can be turned on without gesture paste", async () => {
    const bubble = fakeBubble({ enabled: true, running: true, permissions: granted });
    await renderApp({ bubble });
    await openBubble();
    await fireEvent.press(await screen.findByTestId("bubble-direct-paste-enabled"));
    expect(await screen.findByText("开启自动粘贴")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("shell-confirm"));
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ pasteEnabled: false, directPasteEnabled: true });
    });
    expect(screen.getByTestId("bubble-paste-enabled")).not.toBeChecked();
    expect(screen.getByTestId("bubble-direct-paste-enabled")).toBeChecked();
    expect(await screen.findByTestId("bubble-paste-needs-service")).toBeOnTheScreen();
    expect(bubble.openAccessibilitySettings).toHaveBeenCalledTimes(1);
  });

  it("tucks away when idle only when asked, after the time chosen", async () => {
    const bubble = fakeBubble({ enabled: true, running: true, permissions: granted });
    await renderApp({ bubble });
    await openBubble();
    expect(await screen.findByTestId("bubble-auto-stow-off")).toBeChecked();
    expect(screen.getByTestId("bubble-auto-stow-5")).toHaveTextContent("5 秒");
    expect(screen.getByTestId("bubble-auto-stow-hint")).toHaveTextContent(
      "悬浮球空闲达到所选时间后收进屏幕边缘；录音、识别和显示结果时不会收起。",
    );
    for (const seconds of [5, 10, 30] as const) {
      await fireEvent.press(screen.getByTestId(`bubble-auto-stow-${seconds}`));
      await waitFor(() => {
        expect(screen.getByTestId(`bubble-auto-stow-${seconds}`)).toBeChecked();
      });
      expect(bubble.peek()).toMatchObject({ enabled: true, autoStowSeconds: seconds });
    }
    await fireEvent.press(screen.getByTestId("bubble-auto-stow-off"));
    await waitFor(() => {
      expect(bubble.peek()).toMatchObject({ autoStowSeconds: 0 });
    });
  });

  it("names them in English too", async () => {
    const bubble = fakeBubble({ enabled: true, running: true, permissions: granted });
    await renderApp({ bubble, language: "en", mock: { settings: { locale: "system" } } });
    await openBubble();
    expect(await screen.findByTestId("bubble-paste-enabled")).toHaveTextContent(
      /Swipe and release to paste/,
    );
    expect(screen.getByTestId("bubble-auto-stow-30")).toHaveTextContent("30 s");
    await fireEvent.press(screen.getByTestId("bubble-paste-enabled"));
    expect(await screen.findByText("Turn on automatic paste")).toBeOnTheScreen();
    expect(screen.getByTestId("shell-confirm-cancel")).toHaveTextContent("Not now");
  });
});
