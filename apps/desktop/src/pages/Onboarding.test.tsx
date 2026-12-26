import {
  type EngineSettings,
  type InjectPreflight,
  PERMISSION_POLL_INTERVAL_MS,
  type PermissionReport,
  defaultEngineSettings,
} from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_DICTATION_TEXT,
  MOCK_HOTKEY_BACKEND,
  MOCK_REFINE_MS,
  type MockBackendOptions,
  desktopIdentity,
  mockOptionsFromQuery,
} from "@voltip/shared/mock";
import { APPEARANCE_STORAGE_KEY } from "../app/appearance";
import { MockBackend } from "../test/mock";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MACOS_BUNDLE_ID,
  MACOS_TCC_RESET,
  MACOS_TCC_RESET_MICROPHONE,
} from "./OnboardingPermissions";
import {
  type EngineChoice,
  type EngineDraft,
  initialChoice,
  saveEngineStep,
  vendorsFor,
} from "./OnboardingEngine";
import type { PolishDraft } from "./OnboardingPolish";

const mac = () => ({ ...desktopIdentity(), platform: "macos" as const, name: "MacBook Pro" });

const macReport = (overrides: Partial<PermissionReport> = {}): PermissionReport => ({
  platform: "macos",
  microphone: "granted",
  accessibility: "granted",
  ...overrides,
});

/** Replace `permissionsStatus` with reads the test settles one by one, so the poll count never
 *  depends on how fast the runner is. */
function deferredReads(backend: MockBackend) {
  const reads: {
    resolve: (r: PermissionReport) => void;
    reject: (e: unknown) => void;
  }[] = [];
  backend.permissionsStatus = () =>
    new Promise<PermissionReport>((resolve, reject) => {
      reads.push({ resolve, reject });
    });
  return reads;
}

/** The status cell of one permission row (`data-state` carries the wire state). */
async function permissionCell(id: string, state: string) {
  const table = await screen.findByRole("table", { name: "系统权限" });
  await waitFor(() => {
    expect(within(table).getByTestId(`permission-${id}`)).toHaveAttribute("data-state", state);
  });
  return within(table).getByTestId(`permission-${id}`);
}

describe("Onboarding wizard", () => {
  it("step 1 shows the live macOS permission states and the help for a grant that does not take", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.resolve() },
      configurable: true,
    });
    // The help with the TCC reset is macOS-only, so this identity is a Mac.
    renderApp({
      path: "/onboarding",
      mock: {
        identity: mac(),
        permissions: macReport({ accessibility: "denied", microphone: "not_determined" }),
      },
    });
    expect(await screen.findByRole("heading", { name: "系统权限", level: 2 })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "设置向导 / 第 1 步", level: 1 }),
    ).toBeInTheDocument();
    expect(await permissionCell("accessibility", "denied")).toHaveTextContent("已拒绝");
    const table = screen.getByRole("table", { name: "系统权限" });
    expect(within(table).getByText("辅助功能")).toBeInTheDocument();
    expect(within(table).getByTestId("permission-microphone")).toHaveTextContent("尚未询问");
    // A header row plus exactly the two permissions the platform crate reports; no Input
    // Monitoring (regression, public release 2026-09-27: no trigger needs it).
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).queryByTestId("permission-input_monitoring")).toBeNull();
    // Only the two that are not granted offer a request.
    expect(within(table).getAllByRole("button", { name: "请求授权" })).toHaveLength(2);
    // Both grants the last ad-hoc → fixed-certificate update may lose (plan 1.7), each with its copy.
    const commands = screen.getByTestId("tcc-reset-commands");
    expect(
      within(commands).getByText("tccutil reset Accessibility dev.voltip.desktop"),
    ).toBeInTheDocument();
    expect(
      within(commands).getByText("tccutil reset Microphone dev.voltip.desktop"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "复制辅助功能的重置命令" }));
    expect(await screen.findByText("已复制修复命令")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制麦克风的重置命令" })).toBeInTheDocument();
    expect(screen.getByTestId("permission-hint")).toHaveTextContent(
      "未授予辅助功能权限，文字无法写入光标处，只会保存在历史记录中。",
    );
    expect(screen.getByRole("button", { name: "继续" })).toBeDisabled();
  });

  it("regression: step 1 has no sample rows or disabled deep links any more; every row is a live state and 重新检查 reads again", async () => {
    const user = userEvent.setup();
    let reads = 0;
    renderApp({
      path: "/onboarding",
      mock: {
        permissions: () => {
          reads += 1;
          return {
            platform: "windows",
            microphone: "granted",
            accessibility: "not_applicable",
          };
        },
      },
    });
    expect(await permissionCell("microphone", "granted")).toHaveTextContent("已授权");
    const table = screen.getByRole("table", { name: "系统权限" });
    // The header and the microphone: Windows asks for nothing else.
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).queryByRole("button", { name: "打开系统设置" })).toBeNull();
    expect(within(table).queryByRole("button", { name: "请求授权" })).toBeNull();
    const recheck = screen.getByRole("button", { name: "重新检查" });
    expect(recheck).toBeEnabled();
    expect(recheck).not.toHaveAttribute("title");
    expect(screen.getByTestId("permission-poll")).toHaveTextContent("每秒自动检查");
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
    expect(document.body.textContent).not.toMatch(/第二阶段|示例数据|尚未接入/);
    const before = reads;
    await user.click(recheck);
    await waitFor(() => {
      expect(reads).toBeGreaterThan(before);
    });
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
  });

  // On Windows step 1 listed 辅助功能 as 「必需」 with the state 「本平台不适用」 beside it.
  it("regression: step 1 lists only the permissions this system asks for, and a granted one leaves nothing to do", async () => {
    const { backend } = renderApp({ path: "/onboarding" });
    expect(backend.peek().identity?.platform).toBe("windows");
    expect(await permissionCell("microphone", "granted")).toHaveTextContent("已授权");
    expect(screen.queryByTestId("permission-accessibility")).toBeNull();
    expect(screen.queryByText("辅助功能")).toBeNull();
    expect(screen.queryByText("本平台不适用")).toBeNull();
    // Nothing is left to request, so there is no column for it.
    expect(screen.queryByRole("columnheader", { name: "操作" })).toBeNull();
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
  });

  // Every step's footer, and the line above its title, showed the system and the library behind
  // the shortcut; the header's model, microphone and polish menus stayed open beside the guide.
  it.each([1, 2, 3, 4])(
    "regression: step %i shows no shortcut backend and leaves out the header's menus",
    async (step) => {
      renderApp({ path: `/onboarding?step=${step}` });
      const guide = await screen.findByTestId("onboarding");
      await act(async () => {
        await Promise.resolve();
      });
      expect(guide.textContent).not.toMatch(/Windows|RegisterHotKey|global-shortcut|取决于/);
      expect(screen.queryByTestId("title-bar-speech")).toBeNull();
      expect(screen.queryByTestId("title-bar-mic")).toBeNull();
      expect(screen.queryByTestId("polish-chip")).toBeNull();
    },
  );

  // Step 3 promised 「每个选项都写明音频去向」 and said it for one of the three, and called the polish
  // off by default over a switch that was on.
  it("regression: each choice of step 3 says where the recording goes, and the polish is not called off by default", async () => {
    renderApp({ path: "/onboarding?step=3" });
    expect(await screen.findByRole("radio", { name: /内置服务/ })).toHaveTextContent(
      "录音发送到 Voltip 内置服务",
    );
    expect(screen.getByRole("radio", { name: /其他服务商/ })).toHaveTextContent(
      "录音发送到你选择的服务商",
    );
    expect(screen.getByRole("radio", { name: /本地识别/ })).toHaveTextContent("录音不离开这台电脑");
    const guide = screen.getByTestId("onboarding");
    expect(guide).toHaveTextContent("AI 润色可以现在配置，也可以之后再开启");
    expect(guide).not.toHaveTextContent("默认关闭");
  });

  // The home page said 「按一下 右 Alt」 while the guide taught Ctrl Alt Space and waited for it.
  it("regression: with a lone key set the guide names it, offers the chord second and detects two presses of the lone key", async () => {
    const lone = () =>
      new MockBackend({
        settings: { solo_key: "right_alt", hotkey: "Ctrl+Alt+Space", activation: "toggle" },
      });
    const { backend, unmount } = renderApp({ path: "/onboarding?step=2", backend: lone() });
    const card = await screen.findByTestId("onboarding-hotkey");
    expect(within(card).getByText("右 Alt")).toBeInTheDocument();
    expect(within(card).getByTestId("onboarding-hotkey-status")).toHaveTextContent(
      "已在系统中生效",
    );
    expect(within(card).getByTestId("onboarding-other-keys")).toHaveTextContent(
      /^也可以按\s*Ctrl\s*Alt\s*Space$/,
    );
    const monitor = screen.getByTestId("edge-monitor");
    expect(monitor).toHaveTextContent(
      "按一下 右 Alt，再按一下。两次都检测到，说明快捷键可以使用。",
    );
    expect(monitor).toHaveTextContent("已检测 0/2");
    const edge = (patch: { pressed?: boolean; solo_pressed?: boolean }) => {
      act(() => {
        backend.publish({ type: "hotkey", ...backend.peek().hotkey, ...patch });
      });
    };
    // The listener of the state that has just arrived is in place.
    await act(async () => {
      await Promise.resolve();
    });
    // The chord is not the key being tested.
    edge({ pressed: true });
    edge({ pressed: false });
    expect(monitor).toHaveAttribute("data-edges", "waiting");
    edge({ solo_pressed: true });
    expect(monitor).toHaveAttribute("data-edges", "pressed");
    edge({ solo_pressed: false });
    expect(monitor).toHaveTextContent("已检测 1/2");
    expect(monitor).not.toHaveAttribute("data-edges", "passed");
    edge({ solo_pressed: true });
    edge({ solo_pressed: false });
    expect(monitor).toHaveAttribute("data-edges", "passed");
    expect(monitor).toHaveTextContent("已检测 2/2");
    unmount();

    renderApp({ path: "/onboarding?step=4", backend: lone() });
    // The field is there before the settings have arrived: the key it names is what is waited for.
    expect(await screen.findByPlaceholderText(/^按一下 右 Alt，或点麦克风按钮，说：/)).toBe(
      screen.getByRole("textbox", { name: "在这里试说" }),
    );
  });

  it("Linux: nothing to grant, no permission is listed and 继续 goes straight on", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/onboarding",
      mock: { identity: { ...desktopIdentity(), platform: "linux", name: "ThinkPad" } },
    });
    expect(await screen.findByTestId("nothing-to-grant")).toHaveTextContent(
      "Linux 上没有需要授权的项目，可以直接继续。",
    );
    expect(screen.queryByRole("table", { name: "系统权限" })).toBeNull();
    expect(screen.queryByRole("button", { name: "请求授权" })).toBeNull();
    expect(screen.queryByTestId("permission-hint")).toBeNull();
    expect(screen.queryByText(/tccutil/)).toBeNull();
    const next = screen.getByRole("button", { name: "继续" });
    expect(next).toBeEnabled();
    await user.click(next);
    expect(screen.getByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
  });

  it("macOS: a denied microphone and Accessibility block 继续 until each request comes back granted", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/onboarding",
      mock: {
        identity: mac(),
        permissions: macReport({ microphone: "denied", accessibility: "denied" }),
      },
    });
    await permissionCell("microphone", "denied");
    const next = screen.getByRole("button", { name: "继续" });
    expect(next).toBeDisabled();
    // The microphone is named first: without it nothing can be recorded at all.
    expect(screen.getByTestId("permission-hint")).toHaveTextContent("麦克风未授权，无法录音");
    expect(next).toHaveAttribute("title", expect.stringContaining("麦克风未授权"));
    const table = screen.getByRole("table", { name: "系统权限" });
    const micRequest = within(
      within(table).getByTestId("permission-microphone").closest("tr") ?? table,
    ).getByRole("button", { name: "请求授权" });
    await user.click(micRequest);
    await permissionCell("microphone", "granted");
    expect(screen.getByTestId("permission-hint")).toHaveTextContent(
      "未授予辅助功能权限，文字无法写入光标处，只会保存在历史记录中。",
    );
    expect(screen.getByRole("button", { name: "继续" })).toBeDisabled();
    await user.click(within(table).getByRole("button", { name: "请求授权" }));
    await permissionCell("accessibility", "granted");
    expect(backend.permissionRequests).toEqual(["microphone", "accessibility"]);
    expect(screen.queryByTestId("permission-hint")).toBeNull();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(screen.getByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
  });

  it("three consecutive failed reads stop the one-second poll; 重新检查 resumes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const backend = new MockBackend({ now: () => Date.now(), identity: mac() });
      const reads = deferredReads(backend);
      renderApp({ path: "/onboarding", backend });
      await screen.findByRole("table", { name: "系统权限" });
      await waitFor(() => {
        expect(reads).toHaveLength(1);
      });
      const poll = screen.getByTestId("permission-poll");
      for (let n = 1; n <= 2; n += 1) {
        await act(async () => {
          reads[n - 1]?.reject(new Error("TCC 查询超时"));
          await Promise.resolve();
        });
        expect(poll).toHaveAttribute("data-stopped", "false");
        expect(screen.queryByText("无法读取权限状态")).toBeNull();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(PERMISSION_POLL_INTERVAL_MS);
        });
        expect(reads).toHaveLength(n + 1);
      }
      await act(async () => {
        reads[2]?.reject(new Error("TCC 查询超时"));
        await Promise.resolve();
      });
      expect(poll).toHaveAttribute("data-stopped", "true");
      expect(poll).toHaveTextContent("连续 3 次读取失败 · 已停止自动检查");
      expect(screen.getByText("无法读取权限状态")).toBeInTheDocument();
      expect(screen.getByText(/系统查询失败：TCC 查询超时/)).toBeInTheDocument();
      // Stopped means stopped: no read however long the step stays open.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMISSION_POLL_INTERVAL_MS * 5);
      });
      expect(reads).toHaveLength(3);
      // The header button and the banner's both restart the loop.
      const rechecks = screen.getAllByRole("button", { name: "重新检查" });
      expect(rechecks).toHaveLength(2);
      const bannerRecheck = rechecks.at(-1);
      expect(bannerRecheck).toBeDefined();
      if (bannerRecheck) await user.click(bannerRecheck);
      await waitFor(() => {
        expect(reads).toHaveLength(4);
      });
      expect(poll).toHaveAttribute("data-stopped", "false");
      await act(async () => {
        reads[3]?.resolve(macReport());
        await Promise.resolve();
      });
      expect(await permissionCell("accessibility", "granted")).toHaveTextContent("已授权");
      expect(screen.queryByText("无法读取权限状态")).toBeNull();
      expect(poll).toHaveTextContent("每秒自动检查");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMISSION_POLL_INTERVAL_MS);
      });
      expect(reads).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: step 1 shows nothing of the macOS fixture elsewhere, the macOS-only TCC banner included", async () => {
    renderApp({ path: "/onboarding" });
    expect(await screen.findByRole("heading", { name: "系统权限", level: 2 })).toBeInTheDocument();
    // The report of the running system has arrived.
    await permissionCell("microphone", "granted");
    expect(screen.queryByText(/macOS/)).toBeNull();
    expect(screen.queryByText(/tccutil/)).toBeNull();
  });

  it("step 2 records both hotkey edges (or skips) and reaches the engine step", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=2" });
    const monitor = await screen.findByTestId("edge-monitor");
    expect(monitor).toHaveAttribute("data-edges", "waiting");
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", code: "Space", ctrlKey: true, altKey: true }),
      );
    });
    expect(monitor).toHaveAttribute("data-edges", "pressed");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space" }));
    });
    expect(monitor).toHaveAttribute("data-edges", "passed");
    expect(screen.getByText("已检测 2/2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(screen.getByRole("heading", { name: "选择语音模型", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /内置服务/ })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "上一步" }));
    expect(screen.getByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "跳过测试" }));
    expect(screen.getByTestId("edge-monitor")).toHaveAttribute("data-edges", "skipped");
  });

  it("regression: step 2 reports the saved chord as the shell registered it instead of the macOS fixture, and the system hotkey's own edges pass the monitor", async () => {
    const { backend } = renderApp({ path: "/onboarding?step=2" });
    const monitor = await screen.findByTestId("edge-monitor");
    expect(screen.queryByText(/carbon/)).toBeNull();
    expect(screen.queryByText(/macOS 15/)).toBeNull();
    expect(screen.getByTestId("onboarding-hotkey-status")).toHaveTextContent("已在系统中生效");
    // A real registration failure replaces the reassurance.
    act(() => {
      backend.publish({
        type: "hotkey",
        error: "Ctrl+Alt+Space 注册失败：HotKey already registered",
        pressed: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(screen.getByTestId("onboarding-hotkey-status")).toHaveTextContent(
      "HotKey already registered",
    );
    // Without the library or the system call behind it.
    expect(screen.queryByText(/global-shortcut|RegisterHotKey/)).toBeNull();
    // Press and release reported by the OS-level hotkey, not by this window.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: "Ctrl+Alt+Space",
        pressed: true,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(monitor).toHaveAttribute("data-edges", "pressed");
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: "Ctrl+Alt+Space",
        pressed: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(monitor).toHaveAttribute("data-edges", "passed");
  });

  // A release ends a recording under 按住说话 alone: the new-install default is 按一下开始, where the
  // key test's press left one running behind the guide.
  it.each(["toggle", "hold_or_toggle"] as const)(
    "regression: under %s the key test leaves no recording running",
    async (activation) => {
      const { backend } = renderApp({
        path: "/onboarding?step=2",
        backend: new MockBackend({ settings: { activation } }),
      });
      const monitor = await screen.findByTestId("edge-monitor");
      const edge = async (pressed: boolean) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed, source: "hotkey" });
          backend.publish({
            type: "hotkey",
            registered: "Ctrl+Alt+Space",
            pressed,
            backend: MOCK_HOTKEY_BACKEND,
          });
        });
      };
      await edge(true);
      expect(backend.peek().dictation.phase.phase).toBe("listening");
      await edge(false);
      expect(monitor).toHaveAttribute("data-edges", "passed");
      await waitFor(() => {
        expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
      });
    },
  );

  it("regression: step 1 keeps the recheck note on one line, sizes the status to its text and wraps a permission's purpose", async () => {
    // The 1440 px English check (plan 1.2): the 560 px card broke 「Re-checked every second」 into
    // four lines and cut 「Not applicable here」 and the Accessibility purpose.
    renderApp({ path: "/onboarding?step=1", mock: { identity: mac(), permissions: macReport() } });
    const table = await screen.findByRole("table", { name: "系统权限" });
    expect(screen.getByTestId("permission-poll")).toHaveClass("whitespace-nowrap");
    // The status is as wide as its words; the purpose has the rest.
    const status = within(table).getByTestId("permission-accessibility").closest("td");
    expect(status).toHaveAttribute("style", "width: 1%;");
    expect(status).toHaveClass("whitespace-nowrap");
    expect(
      within(table).getByText("必需 · 定位光标所在的输入框并写入文本；开启后立即生效"),
    ).toHaveClass("whitespace-normal");
    // Room for both on one line each: the guide's card is at least 78 rem wide and the table has more than
    // half of it.
    expect(table.closest('[class~="max-w-[max(78rem,64vw)]"]')).not.toBeNull();
    expect(table.closest(".flex-\\[1\\.35\\]")).not.toBeNull();
  });

  it("regression: the footer's buttons go to a line of their own instead of out of the card", async () => {
    // At 字号 18 in a 960 px window 保存并继续 was past the card's edge.
    renderApp({ path: "/onboarding?step=3" });
    const footer = await screen.findByTestId("onboarding-footer");
    expect(footer).toHaveClass("flex-wrap");
    const buttons = screen.getByRole("button", { name: "保存并继续" }).parentElement;
    expect(buttons).toHaveClass("ml-auto", "flex-wrap", "max-w-full");
    expect(footer).toContainElement(buttons);
  });

  it("step 3 offers the built-in service first, writes the choice and the polish switch through settings_patch_engines and moves on", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    const group = screen.getByRole("radiogroup", { name: "识别服务" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.querySelector("span span")?.firstChild?.textContent),
    ).toEqual(["内置服务", "本地识别（离线）", "其他服务商"]);
    const builtin = within(group).getByRole("radio", { name: /内置服务/ });
    expect(builtin).toHaveAttribute("aria-checked", "true");
    expect(builtin).toHaveTextContent("由 Qwen3-ASR-1.7B 识别；无需密钥");
    expect(builtin).toHaveTextContent("推荐");
    // No host anywhere on the step, no skip link, no phase talk.
    expect(document.body.textContent).not.toMatch(/voltip\.example|第二阶段|示例数据|下载并继续/);
    expect(screen.queryByRole("button", { name: /跳过/ })).toBeNull();
    // Polish is on and done by the built-in service, a part of its own; switch it off and save.
    const polish = screen.getByTestId("onboarding-polish");
    const refine = within(polish).getByRole("switch", { name: "开启 AI 润色" });
    expect(refine).toBeChecked();
    expect(within(polish).getByTestId("onboarding-polish-target")).toHaveTextContent(
      "文字会发送到内置服务整理",
    );
    await user.click(refine);
    await user.click(screen.getByRole("button", { name: "保存并继续" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "builtin",
        llm_provider: "builtin",
        refine_enabled: false,
      });
    });
    expect(await screen.findByRole("heading", { name: "试说一句", level: 2 })).toBeInTheDocument();
    expect(screen.getByTestId("trial-note")).toHaveTextContent("不润色");
    expect(screen.getByTestId("trial-note")).toHaveTextContent("内置服务");
  });

  it("regression: another provider needs its key, which goes to provider_key_set and is never echoed", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    const provider = within(form).getByLabelText("服务商");
    expect(
      within(provider)
        .getAllByRole("option")
        .map((o) => o.textContent),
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
    await user.selectOptions(provider, "groq");
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeDisabled();
    expect(screen.getByText("这个服务商需要 API 密钥")).toBeInTheDocument();
    const key = within(form).getByLabelText("API 密钥");
    expect(key).toHaveAttribute("type", "password");
    await user.type(key, "gsk_secret_42");
    await user.selectOptions(within(form).getByLabelText("模型"), "whisper-large-v3");
    expect(next).toBeEnabled();
    // Groq polishes too, and is not made the polish's service by being the recognition's.
    expect(screen.getByTestId("onboarding-polish-target")).toHaveTextContent("内置服务");
    await user.click(next);
    await waitFor(() => {
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "groq",
        llm_provider: "builtin",
        refine_enabled: true,
        providers: { groq: { asr_model: "whisper-large-v3" } },
      });
    });
    expect(backend.peek().engines).toMatchObject({
      asr_ready: true,
      asr_model: "whisper-large-v3",
      asr_host: "api.groq.com",
    });
    expect(JSON.stringify(backend.peek())).not.toContain("gsk_secret_42");
    expect(document.body.textContent).not.toContain("gsk_secret_42");
    expect(await screen.findByTestId("trial-note")).toHaveTextContent("whisper-large-v3 · Groq");
  });

  it("docs/dictation.md §3.15: a vendor with several credential fields fills them in on step 3, checked before 保存并继续", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    const invoke = vi.spyOn(backend, "invoke");
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    await user.selectOptions(within(form).getByLabelText("服务商"), "tencent");
    expect(within(form).queryByLabelText("API 密钥")).toBeNull();
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeDisabled();
    expect(screen.getByText("请填写 App ID、SecretId、SecretKey")).toBeInTheDocument();
    await user.type(within(form).getByLabelText("App ID"), "1250000000");
    await user.type(within(form).getByLabelText("SecretId"), "onboarding-secret-id");
    expect(screen.getByText("请填写 SecretKey")).toBeInTheDocument();
    const secretKey = within(form).getByLabelText("SecretKey");
    expect(secretKey).toHaveAttribute("type", "password");
    await user.type(secretKey, "sk_onboarding_42");
    expect(next).toBeEnabled();
    await user.click(next);
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "tencent",
      kind: "asr",
      value:
        '{"set":"default","app_id":"1250000000","secret_id":"onboarding-secret-id","secret_key":"sk_onboarding_42"}',
    });
    await waitFor(() => {
      expect(backend.peek().engines).toMatchObject({ asr_provider: "tencent", asr_ready: true });
    });
    expect(document.body.textContent).not.toContain("sk_onboarding_42");
  });

  it("a credential saved before keeps its blank fields: step 3 continues without sending it again", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await backend.invoke("provider_key_set", {
      provider: "baidu",
      kind: "asr",
      value: '{"set":"default","app_id":"123456","api_key":"bd-key"}',
    });
    const invoke = vi.spyOn(backend, "invoke");
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    await user.selectOptions(within(form).getByLabelText("服务商"), "baidu");
    expect(within(form).getByLabelText("App ID")).toHaveAttribute(
      "placeholder",
      "已保存，留空则不变",
    );
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeEnabled();
    await user.click(next);
    await waitFor(() => {
      expect(backend.peek().engines).toMatchObject({ asr_provider: "baidu", asr_ready: true });
    });
    expect(invoke).not.toHaveBeenCalledWith("provider_key_set", expect.anything());
  });

  // The guide moved on to 试说 at once and switched the recognition to a service whose key had been
  // refused: every take then failed with 「缺少密钥」.
  it("regression: a credential the core refuses keeps step 3 with the reason and the fields, and switches nothing", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    // The keychain refuses the write: the core says so and stores nothing.
    backend.simulateKeyStoreFailure("钥匙串不可用");
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    await user.selectOptions(within(form).getByLabelText("服务商"), "iflytek_rtasr");
    await user.type(within(form).getByLabelText("App ID"), "595f23df");
    await user.type(within(form).getByLabelText("API Key"), "rtasr-key");
    await user.click(screen.getByRole("button", { name: "保存并继续" }));
    expect(await screen.findByTestId("onboarding-save-problem")).toHaveTextContent(
      "语音识别未保存。密钥未保存：钥匙串不可用。",
    );
    expect(screen.getByRole("heading", { name: "选择语音模型", level: 2 })).toBeInTheDocument();
    expect(backend.peek().engines).toMatchObject({ asr_provider: "builtin", asr_ready: true });
    expect(within(form).getByLabelText("App ID")).toHaveValue("595f23df");
    backend.simulateKeyStoreFailure(null);
    await user.click(screen.getByRole("button", { name: "保存并继续" }));
    expect(await screen.findByRole("heading", { name: "试说一句", level: 2 })).toBeInTheDocument();
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "iflytek_rtasr",
      asr_ready: true,
    });
  });

  it("a custom endpoint needs an http(s) address; its key is optional", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    await user.selectOptions(within(form).getByLabelText("服务商"), "custom");
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeDisabled();
    expect(screen.getByText("自定义接口需要以 http:// 或 https:// 开头的地址")).toBeInTheDocument();
    await user.type(within(form).getByLabelText("接口地址"), "asr.corp.local");
    expect(next).toBeDisabled();
    await user.clear(within(form).getByLabelText("接口地址"));
    await user.type(within(form).getByLabelText("接口地址"), "https://asr.corp.local/v1");
    await user.type(within(form).getByLabelText("模型"), "whisper-large-v3");
    expect(next).toBeEnabled();
    await user.click(next);
    await waitFor(() => {
      expect(backend.peek().settings.engines.providers?.custom).toEqual({
        asr_model: "whisper-large-v3",
        asr_url: "https://asr.corp.local/v1",
      });
    });
    expect(backend.peek().engines.asr_provider).toBe("custom");
    expect(backend.peek().engines.asr_host).toBe("asr.corp.local");
  });

  it("regression: a custom endpoint without a model cannot be saved; the core would refuse every take", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    const form = screen.getByTestId("onboarding-provider");
    await user.selectOptions(within(form).getByLabelText("服务商"), "custom");
    await user.type(within(form).getByLabelText("接口地址"), "https://asr.corp.local/v1");
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeDisabled();
    expect(screen.getByText("请填写模型名称")).toBeInTheDocument();
    await user.type(within(form).getByLabelText("模型"), "   ");
    expect(next).toBeDisabled();
    await user.type(within(form).getByLabelText("模型"), "whisper-large-v3");
    expect(next).toBeEnabled();
    expect(screen.queryByText("请填写模型名称")).not.toBeInTheDocument();
  });

  it("regression: reopening the guide shows the saved custom endpoint, and saving keeps it instead of erasing it", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => 1_758_700_000_000 });
    const saved = { asr_model: "whisper-large-v3", asr_url: "https://asr.corp.local/v1" };
    await backend.invoke("settings_set_engines", {
      engines: {
        ...backend.peek().settings.engines,
        asr_provider: "custom",
        providers: { custom: saved },
      },
    });
    renderApp({ path: "/onboarding?step=3", backend });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    const form = screen.getByTestId("onboarding-provider");
    expect(within(form).getByLabelText("接口地址")).toHaveValue(saved.asr_url);
    expect(within(form).getByLabelText("模型")).toHaveValue(saved.asr_model);
    // An emptied model field would drop the saved one: the custom endpoint has no default.
    await user.clear(within(form).getByLabelText("模型"));
    const next = screen.getByRole("button", { name: "保存并继续" });
    expect(next).toBeDisabled();
    await user.type(within(form).getByLabelText("模型"), saved.asr_model);
    expect(next).toBeEnabled();
    await user.click(next);
    await waitFor(() => {
      expect(backend.peek().settings.engines.providers?.custom).toEqual(saved);
    });
  });

  it("the on-device choice shows the recommended model with its download button and writes the local provider", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("radio", { name: /本地识别/ }));
    const local = screen.getByTestId("onboarding-local");
    const card = within(local).getByRole("article", { name: "均衡" });
    expect(within(card).getByRole("button", { name: "下载" })).toBeEnabled();
    expect(within(local).getByText(/下载完成后才能听写/)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "下载" }));
    await waitFor(() => {
      expect(backend.peek().models[0]?.state.kind).not.toBe("not_installed");
    });
    await user.click(screen.getByRole("button", { name: "保存并继续" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("local");
    });
    expect(backend.peek().engines.local_model).toBe("qwen3-asr-0.6b");
  });

  it("saveEngineStep keeps the rest of the block and only rewrites what each part owns", async () => {
    const current = {
      ...defaultEngineSettings(),
      local_model: "sense-voice-small",
      provider_preview: false,
      local_preview: false,
      output_mode: "streaming_final" as const,
      vad_trim: true,
      chinese_script: "traditional" as const,
      refine_enabled: false,
      inject: "clipboard_only" as const,
      language: "zh",
    };
    const draft = { provider: "groq" as const, model: "", baseUrl: "", key: "" };
    const service = { model: "", baseUrl: "", key: "" };
    const skip: PolishDraft = { choice: "skip", service, pressed: {} };
    const save = async (
      choice: EngineChoice,
      edit: Partial<EngineDraft>,
      polish: PolishDraft,
      settings = current,
    ) => {
      const backend = new MockBackend({ settings: { engines: settings } });
      const saved = await saveEngineStep(backend, {
        choice,
        draft: { ...draft, ...edit },
        polish,
        engines: backend.peek().engines,
        settings: backend.peek().settings.engines,
      });
      expect(saved).toEqual({ ok: true });
      return backend.peek().settings.engines;
    };
    // Skipped, the polish stays as it was, whatever recognises.
    expect(await save("builtin", {}, skip)).toEqual({ ...current, asr_provider: "builtin" });
    expect(await save("local", {}, skip)).toEqual({ ...current, asr_provider: "local" });
    expect(await save("provider", { model: " whisper-large-v3 ", key: "k" }, skip)).toEqual({
      ...current,
      asr_provider: "groq",
      providers: { groq: { asr_model: "whisper-large-v3" } },
    });
    // Set up, a service whose form is complete is the one in use.
    const builtin: PolishDraft = { choice: "setup", provider: "builtin", service, pressed: {} };
    expect(await save("builtin", {}, builtin)).toEqual({ ...current, refine_enabled: true });
    const groq: PolishDraft = {
      choice: "setup",
      provider: "groq",
      service: { ...service, model: "openai/gpt-oss-120b", key: "k" },
      pressed: {},
    };
    expect(await save("local", {}, groq)).toEqual({
      ...current,
      asr_provider: "local",
      llm_provider: "groq",
      refine_enabled: true,
      providers: { groq: { llm_model: "openai/gpt-oss-120b" } },
    });
    // Switched off, it is only filled in: what polishes goes on, and stops with its own switch.
    const on = { ...current, refine_enabled: true };
    expect(await save("local", {}, { ...groq, pressed: { groq: false } }, on)).toEqual({
      ...on,
      asr_provider: "local",
      providers: { groq: { llm_model: "openai/gpt-oss-120b" } },
    });
    expect(await save("local", {}, { ...builtin, pressed: { builtin: false } }, on)).toEqual({
      ...current,
      asr_provider: "local",
    });
    // A build without the built-in service starts on this device's own recognition.
    const bare = new MockBackend({ builtIn: {} }).peek().engines;
    expect(initialChoice(bare)).toBe("local");
    expect(vendorsFor(bare)).toEqual([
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
  });

  describe("the AI polish of step 3 (docs/dictation.md §3.19)", () => {
    /** A build without the built-in clean-up (closed, or one that does not carry it), on its first
     *  start with `&polish=off`. */
    const fresh = (query = ""): MockBackendOptions =>
      mockOptionsFromQuery(new URLSearchParams(`refine=retired${query}`));
    const part = () => within(screen.getByTestId("onboarding-polish"));
    const next = () => screen.getByRole("button", { name: "保存并继续" });
    /** Where the text goes, under the switch. */
    const target = () => part().getByTestId("onboarding-polish-target");

    async function step3(mock: MockBackendOptions) {
      const user = userEvent.setup();
      const { backend } = renderApp({ path: "/onboarding?step=3", mock });
      await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
      return { user, backend };
    }

    it("is skipped and off to begin with, and skipping it changes nothing", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      expect(part().getByRole("radio", { name: "暂时跳过" })).toBeChecked();
      expect(part().queryByRole("switch")).toBeNull();
      const before = backend.peek().settings.engines;
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toHaveTextContent("不润色");
      expect(backend.peek().settings.engines).toEqual(before);
    });

    it("a recognition service gets no text by being chosen; set up to polish too, it is on with the key typed above", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
      const recognition = within(screen.getByTestId("onboarding-provider"));
      await user.selectOptions(recognition.getByLabelText("服务商"), "groq");
      await user.type(recognition.getByLabelText("API 密钥"), "gsk_guide");
      // The polish is a choice of its own: skipped, Groq recognises and polishes nothing.
      expect(part().getByRole("radio", { name: "暂时跳过" })).toBeChecked();
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toHaveTextContent("不润色");
      const recognitionOnly = {
        asr_provider: "groq",
        llm_provider: "builtin",
        refine_enabled: false,
      };
      expect(backend.peek().settings.engines).toMatchObject(recognitionOnly);
      await user.click(screen.getByRole("button", { name: "上一步" }));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().getByLabelText("服务商")).toHaveValue("groq");
      const on = part().getByRole("switch", { name: "开启 AI 润色" });
      expect(on).toBeChecked();
      expect(target()).toHaveTextContent(/^开启后，每次听写的文字会发送到 api\.groq\.com 整理。$/);
      // Switched off, it is filled in and nothing more; the choice is there on the way back.
      await user.click(on);
      expect(target()).toHaveTextContent("文字会发送到 api.groq.com 整理。现在未开启");
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toHaveTextContent("不润色");
      expect(backend.peek().settings.engines).toMatchObject(recognitionOnly);
      await user.click(screen.getByRole("button", { name: "上一步" }));
      expect(part().getByRole("switch")).not.toBeChecked();
      await user.click(part().getByRole("switch"));
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).not.toHaveTextContent("不润色");
      expect(backend.peek().engines).toMatchObject({
        llm_provider: "groq",
        refine_enabled: true,
        refine_ready: true,
      });
    });

    it("the key typed for the recognition is all a polish by the same vendor needs", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
      const recognition = within(screen.getByTestId("onboarding-provider"));
      await user.selectOptions(recognition.getByLabelText("服务商"), "groq");
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().getByRole("switch")).not.toBeChecked();
      await user.type(recognition.getByLabelText("API 密钥"), "gsk_guide");
      // Groq's services share it: no second field.
      expect(part().getByTestId("onboarding-polish-key")).toHaveTextContent(
        "使用上面为语音识别填写的密钥",
      );
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().engines).toMatchObject({
        asr_provider: "groq",
        llm_provider: "groq",
        refine_ready: true,
      });
    });

    // Filled in and saved, the service polished nothing until somebody found the switch.
    it("the switch goes on by itself once the form is complete, and stays where it is put for that service", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      const on = () => part().getByRole("switch", { name: "开启 AI 润色" });
      const key = () => part().getByLabelText("API 密钥");
      // Where the text would go stands there from the start, on or off.
      expect(on()).not.toBeChecked();
      expect(target()).toHaveTextContent("发送到 api.groq.com 整理。填写完成后自动开启。");
      await user.type(key(), "gsk_guide");
      expect(on()).toBeChecked();
      expect(target()).toHaveTextContent(/发送到 api\.groq\.com 整理。$/);
      await user.clear(key());
      expect(on()).not.toBeChecked();
      await user.type(key(), "gsk_guide");
      // Pressed, it no longer follows the form.
      await user.click(on());
      expect(target()).toHaveTextContent("现在未开启，只保存设置，不发送文字。");
      await user.clear(key());
      await user.type(key(), "gsk_other");
      expect(on()).not.toBeChecked();
      // Another service has a switch of its own; back at Groq it is as it was put.
      await user.selectOptions(part().getByLabelText("服务商"), "deepseek");
      expect(on()).not.toBeChecked();
      expect(target()).toHaveTextContent("填写完成后自动开启。");
      await user.type(key(), "sk_guide");
      expect(on()).toBeChecked();
      expect(target()).toHaveTextContent("发送到 api.deepseek.com 整理。");
      await user.selectOptions(part().getByLabelText("服务商"), "groq");
      await user.type(key(), "gsk_guide");
      expect(on()).not.toBeChecked();
      await user.click(on());
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().engines).toMatchObject({ llm_provider: "groq", refine_ready: true });
    });

    it("needs the service's key before 保存并继续, and offers the one already stored", async () => {
      const { user } = await step3(fresh("&polish=off&keys=deepseek"));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(next()).toBeDisabled();
      expect(screen.getByText("AI 润色：请填写 API 密钥")).toBeInTheDocument();
      expect(part().getByRole("switch")).not.toBeChecked();
      await user.selectOptions(part().getByLabelText("服务商"), "deepseek");
      expect(part().getByText("使用本机已保存的密钥")).toBeInTheDocument();
      expect(part().getByRole("switch")).toBeChecked();
      expect(next()).toBeEnabled();
    });

    it("a service on this computer says that the text stays here, and needs a model", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      await user.selectOptions(part().getByLabelText("服务商"), "ollama");
      expect(part().queryByLabelText(/API 密钥/)).toBeNull();
      expect(part().getByTestId("onboarding-polish-target")).toHaveTextContent("文字不离开本机");
      expect(next()).toBeDisabled();
      expect(part().getByRole("switch")).not.toBeChecked();
      await user.type(part().getByLabelText("模型"), "qwen3");
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().engines).toMatchObject({ llm_provider: "ollama", refine_ready: true });
    });

    it("the custom service takes its own address and key", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      await user.selectOptions(part().getByLabelText("服务商"), "custom");
      await user.type(part().getByLabelText("模型"), "qwen3");
      await user.type(part().getByLabelText("API 密钥（可选）"), "local-key");
      // Its form is complete with the address, the key is the server's to ask for.
      expect(part().getByRole("switch")).not.toBeChecked();
      await user.type(part().getByLabelText("接口地址"), "http://192.168.1.20:8000/v1");
      expect(target()).toHaveTextContent("192.168.1.20:8000");
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toMatchObject({
        llm_provider: "custom",
        refine_enabled: true,
      });
      expect(document.body.textContent).not.toContain("local-key");
    });

    it("a polish that cannot be saved keeps the step and says that the recognition was", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      backend.simulateKeyStoreFailure("钥匙串不可用");
      await user.click(screen.getByRole("radio", { name: /本地识别/ }));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      await user.type(part().getByLabelText("API 密钥"), "gsk_guide");
      await user.click(next());
      expect(await screen.findByTestId("onboarding-save-problem")).toHaveTextContent(
        "语音识别已保存，AI 润色未保存。密钥未保存：钥匙串不可用。",
      );
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "local",
        llm_provider: "builtin",
      });
      expect(part().getByLabelText("API 密钥")).toHaveValue("gsk_guide");
    });

    // The built-in service still answers and closes on a known day.
    const option = (name: RegExp) =>
      within(part().getByTestId("onboarding-polish-options")).getByRole("radio", { name });

    it("before the built-in polish closes a key of one's own stands first and the built-in one, with the day, stays the start", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced")),
      );
      const options = within(part().getByTestId("onboarding-polish-options"));
      const [own, builtin] = options.getAllByRole("radio");
      expect(own).toHaveTextContent("填写自己的 Groq 密钥推荐免费额度通常足够日常使用");
      expect(builtin).toHaveTextContent("内置 AI 润色1 月 15 日关闭无需配置");
      expect([own?.ariaChecked, builtin?.ariaChecked]).toEqual(["false", "true"]);
      // It is on, as before, and there is nothing to fill in.
      expect(part().getByRole("switch", { name: "开启 AI 润色" })).toBeChecked();
      expect(part().queryByLabelText("服务商")).toBeNull();
      // Having read the day here is having been told.
      await waitFor(() => {
        expect(backend.peek().settings.refine_reminder).toBe("reminded");
      });
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toMatchObject({
        llm_provider: "builtin",
        refine_enabled: true,
      });
    });

    it("before it closes a key of one's own is filled in, is on with it and saved like any other service", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced")),
      );
      await user.click(option(/填写自己的 Groq 密钥/));
      expect(part().getByLabelText("服务商")).toHaveValue("groq");
      // The built-in one is the card above, not a line of the list.
      expect(
        within(part().getByLabelText("服务商")).queryByRole("option", { name: "内置服务" }),
      ).toBeNull();
      expect(part().getByRole("switch")).not.toBeChecked();
      expect(target()).toHaveTextContent("api.groq.com");
      await user.type(part().getByLabelText("API 密钥"), "gsk_guide");
      expect(part().getByRole("switch")).toBeChecked();
      expect(target()).toHaveTextContent("api.groq.com");
      // Pressed again, the chosen one keeps what was typed; the other way round, it runs as it did.
      await user.click(option(/填写自己的 Groq 密钥/));
      expect(part().getByLabelText("API 密钥")).toHaveValue("gsk_guide");
      await user.click(option(/内置 AI 润色/));
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(option(/填写自己的 Groq 密钥/));
      await user.type(part().getByLabelText("API 密钥"), "gsk_guide");
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().engines).toMatchObject({ llm_provider: "groq", refine_ready: true });
      expect(backend.peek().refine_closing?.reminder).toBeUndefined();
    });

    it("the form of a service that takes a key says where the key comes from", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced")),
      );
      // The built-in service takes none.
      expect(part().queryByTestId("provider-key-links")).toBeNull();
      await user.click(option(/填写自己的 Groq 密钥/));
      const links = within(part().getByTestId("provider-key-links"));
      await user.click(links.getByRole("button", { name: "获取密钥" }));
      await user.click(links.getByRole("button", { name: "图文教程" }));
      // Without a tutorial of its own, a provider's section of the guide.
      await user.selectOptions(part().getByLabelText("服务商"), "deepseek");
      await user.click(part().getByRole("button", { name: "获取密钥" }));
      expect(part().queryByRole("button", { name: "图文教程" })).toBeNull();
      await user.click(part().getByRole("button", { name: "完整说明" }));
      expect(backend.consolesOpened).toEqual(["groq", "deepseek"]);
      expect(backend.guidesOpened).toEqual([
        { page: "groq", locale: "zh-CN" },
        { page: "providers", locale: "zh-CN", provider: "deepseek" },
      ]);
      // Nothing to fetch for one's own server.
      await user.selectOptions(part().getByLabelText("服务商"), "custom");
      expect(part().queryByTestId("provider-key-links")).toBeNull();
    });

    // The recommended card filled in and saved turned the polish off, with nothing in its place.
    it("regression: a key of one's own that is filled in and switched off leaves the built-in polish running", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced")),
      );
      await user.click(option(/填写自己的 Groq 密钥/));
      await user.type(part().getByLabelText("API 密钥"), "gsk_guide");
      await user.click(part().getByRole("switch"));
      expect(target()).toHaveTextContent("现在未开启，只保存设置，仍由内置服务润色。");
      expect(
        within(screen.getByTestId("onboarding-flow")).getByText("AI 润色").closest("li"),
      ).toHaveTextContent("内置服务");
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toMatchObject({
        llm_provider: "builtin",
        refine_enabled: true,
      });
      // The home page's card then hands the polish over, and it stays on.
      await user.click(screen.getByRole("button", { name: "稍后设置" }));
      await user.click(await screen.findByRole("button", { name: "使用已配置的 Groq" }));
      await waitFor(() => {
        expect(backend.peek().settings.engines).toMatchObject({
          llm_provider: "groq",
          refine_enabled: true,
        });
      });
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });

    it("names the service that is filled in once another one than Groq is picked", async () => {
      const { user } = await step3(mockOptionsFromQuery(new URLSearchParams("refine=announced")));
      await user.click(option(/填写自己的 Groq 密钥/));
      await user.selectOptions(part().getByLabelText("服务商"), "deepseek");
      expect(option(/使用自己的 AI 服务/)).toBeChecked();
      expect(
        within(part().getByTestId("onboarding-polish-options")).queryByText(/Groq/),
      ).toBeNull();
    });

    // Somebody whose own DeepSeek polished was told to enter a Groq key; the built-in card and back
    // left an empty form of Groq's, and DeepSeek picked again was saved switched off.
    it("regression: with a service of one's own the guide says nothing of the closing, and going back to it keeps it on", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced&keys=deepseek&llm=deepseek")),
      );
      expect(part().queryByTestId("onboarding-polish-options")).toBeNull();
      expect(part().queryByTestId("closing-tag")).toBeNull();
      expect(part().getByLabelText("服务商")).toHaveValue("deepseek");
      expect(part().getByRole("switch")).toBeChecked();
      // The built-in one is a line of the list, with its day; it has nothing to fill in.
      await user.selectOptions(part().getByLabelText("服务商"), "builtin");
      expect(part().getByTestId("closing-tag")).toHaveTextContent("1 月 15 日关闭");
      expect(part().getByRole("switch")).toBeChecked();
      await user.selectOptions(part().getByLabelText("服务商"), "deepseek");
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toMatchObject({
        llm_provider: "deepseek",
        refine_enabled: true,
      });
      expect(backend.peek().settings.refine_reminder ?? "unseen").toBe("unseen");
    });

    it("skipping the polish says nothing of the day, and leaves the dialog to come", async () => {
      const { user, backend } = await step3(
        mockOptionsFromQuery(new URLSearchParams("refine=announced&polish=off")),
      );
      expect(part().queryByTestId("onboarding-polish-options")).toBeNull();
      expect(backend.peek().settings.refine_reminder).toBeUndefined();
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().getByTestId("onboarding-polish-options")).toBeInTheDocument();
      await waitFor(() => {
        expect(backend.peek().settings.refine_reminder).toBe("reminded");
      });
    });

    it("from the day on a new install is not offered the built-in polish, and who runs on it keeps it", async () => {
      const first = await step3(mockOptionsFromQuery(new URLSearchParams("refine=due&polish=off")));
      expect(screen.getByTestId("onboarding-polish")).toHaveTextContent("需要你自己的 AI 服务");
      await first.user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().queryByTestId("onboarding-polish-options")).toBeNull();
      expect(part().getByLabelText("服务商")).toHaveValue("groq");
      expect(
        within(part().getByLabelText("服务商")).queryByRole("option", { name: "内置服务" }),
      ).toBeNull();
      cleanup();
      await step3(mockOptionsFromQuery(new URLSearchParams("refine=due")));
      expect(option(/内置 AI 润色/)).toBeChecked();
      expect(option(/内置 AI 润色/)).toHaveTextContent("即将停止");
    });

    /** An update from a build whose built-in service polished: that service is still the one in the
     *  settings, and `providers` holds what was saved for the user's own. */
    const updated = (
      providers: EngineSettings["providers"],
      engines: Partial<EngineSettings> = {},
    ): MockBackendOptions => ({
      builtinRefine: false,
      providerKeys: (["groq", "siliconflow", "custom"] as const).flatMap((provider) =>
        (["asr", "llm"] as const).map((kind) => ({ provider, kind })),
      ),
      settings: { engines: { ...defaultEngineSettings(), ...engines, providers } },
    });

    // The form showed Groq with the model saved for it, over the empty draft of the built-in
    // service the build no longer has; saving that draft deleted the model and the address.
    for (const on of [true, false])
      it(`regression: what was saved for the service shown by default is kept, with the polish switched ${on ? "on" : "off"}`, async () => {
        const groq = { llm_model: "openai/gpt-oss-120b", llm_url: "https://gateway.example/v1" };
        const { user, backend } = await step3(updated({ groq }));
        await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
        expect(part().getByLabelText("服务商")).toHaveValue("groq");
        expect(part().getByLabelText("模型")).toHaveValue("openai/gpt-oss-120b");
        if (!on) await user.click(part().getByRole("switch"));
        await user.click(next());
        expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
        const { settings } = backend.peek();
        expect(settings.engines.providers).toEqual({ groq });
        expect(settings.engines.refine_enabled).toBe(on);
        expect(settings.engines.llm_provider).toBe(on ? "groq" : "builtin");
      });

    it("regression: the custom service shown by default keeps its address, interface and effort", async () => {
      const custom = {
        asr_model: "whisper-1",
        asr_url: "http://192.168.1.20:8000/v1",
        llm_model: "gpt-5.6",
        llm_url: "https://gateway.example/v1",
        llm_api: "responses" as const,
        llm_reasoning: "low" as const,
      };
      const { user, backend } = await step3(updated({ custom }, { asr_provider: "custom" }));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().getByLabelText("服务商")).toHaveValue("custom");
      expect(next()).toBeEnabled();
      expect(part().getByLabelText("接口地址")).toHaveValue("https://gateway.example/v1");
      // One field changed: the others go with it.
      await user.clear(part().getByLabelText("模型"));
      await user.type(part().getByLabelText("模型"), "gpt-5.7");
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines.providers).toEqual({
        custom: { ...custom, llm_model: "gpt-5.7" },
      });
    });

    it("regression: another recognition vendor brings its own saved polish settings, not the last one's", async () => {
      const providers = {
        groq: { llm_model: "openai/gpt-oss-120b", llm_url: "https://groq.example/v1" },
        siliconflow: { llm_model: "mine", llm_url: "https://sf.example/v1" },
      };
      const { user, backend } = await step3(updated(providers, { asr_provider: "groq" }));
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      expect(part().getByTestId("onboarding-polish-target")).toHaveTextContent("groq.example");
      await user.selectOptions(
        within(screen.getByTestId("onboarding-provider")).getByLabelText("服务商"),
        "siliconflow",
      );
      expect(part().getByLabelText("服务商")).toHaveValue("siliconflow");
      expect(part().getByTestId("onboarding-polish-target")).toHaveTextContent("sf.example");
      // Its switch pressed (off, and on again): the choice and its values stay with it from here on.
      await user.click(part().getByRole("switch"));
      await user.click(part().getByRole("switch"));
      await user.selectOptions(
        within(screen.getByTestId("onboarding-provider")).getByLabelText("服务商"),
        "groq",
      );
      expect(part().getByLabelText("服务商")).toHaveValue("siliconflow");
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toMatchObject({
        asr_provider: "groq",
        llm_provider: "siliconflow",
        providers,
      });
    });

    // The core stops waiting while the system still asks about the keychain: 「语音识别未保存。密钥未
    // 保存 …」 was said, and the key was stored a moment later.
    it("regression: a key without an answer in time keeps the step and the key, and claims neither", async () => {
      const pending = /^保存尚未完成，可能正在等待系统钥匙串确认。请稍后查看是否已保存。$/;
      const { user, backend } = await step3({
        ...fresh("&polish=off"),
        unanswered: "provider_key_set",
      });
      await user.click(part().getByRole("radio", { name: "配置 AI 润色" }));
      await user.type(part().getByLabelText("API 密钥"), "gsk_guide");
      await user.click(next());
      // The recognition was saved; the polish is the part that is not known.
      expect(await screen.findByTestId("onboarding-save-problem")).toHaveTextContent(pending);
      expect(part().getByLabelText("API 密钥")).toHaveValue("gsk_guide");
      expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
      await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
      const recognition = within(screen.getByTestId("onboarding-provider"));
      await user.selectOptions(recognition.getByLabelText("服务商"), "groq");
      await user.type(recognition.getByLabelText("API 密钥"), "gsk_guide");
      await user.click(next());
      await waitFor(() => {
        expect(next()).toBeEnabled();
      });
      expect(screen.getByTestId("onboarding-save-problem")).toHaveTextContent(pending);
      expect(recognition.getByLabelText("API 密钥")).toHaveValue("gsk_guide");
      expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    });

    it("a guide left while it saves reports the failure as a toast", async () => {
      const { user, backend } = await step3(fresh("&polish=off"));
      const answer: { refuse?: () => void } = {};
      const real = MockBackend.prototype.invoke.bind(backend) as (
        ...args: unknown[]
      ) => Promise<never>;
      vi.spyOn(backend, "invoke").mockImplementation((name: string, args: unknown) =>
        name === "core_commit"
          ? new Promise((_, reject) => {
              answer.refuse = () => {
                reject(new Error("磁盘已满"));
              };
            })
          : real(name, args),
      );
      await user.click(next());
      expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "稍后设置" }));
      act(() => {
        answer.refuse?.();
      });
      expect(await screen.findByText(/语音识别未保存。设置未保存：磁盘已满/)).toBeInTheDocument();
    });

    it("opened again it shows the service in use, and skipping leaves it", async () => {
      const { user, backend } = await step3(fresh("&llm=groq&keys=groq"));
      expect(part().getByRole("radio", { name: "配置 AI 润色" })).toBeChecked();
      expect(part().getByRole("switch")).toBeChecked();
      await user.click(part().getByRole("radio", { name: "暂时跳过" }));
      expect(screen.getByTestId("onboarding-polish")).toHaveTextContent(
        "保持现在的设置：由 Groq 润色。",
      );
      const before = backend.peek().settings.engines;
      await user.click(next());
      expect(await screen.findByTestId("trial-note")).toBeInTheDocument();
      expect(backend.peek().settings.engines).toEqual(before);
    });
  });

  it("regression: the trial step runs a real dictation and shows the inserted text; 完成设置 is always available", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({
        path: "/onboarding?step=4",
        backend: new MockBackend({ now: () => Date.now() }),
      });
      const finish = await screen.findByRole("button", { name: "完成设置" });
      expect(finish).toBeEnabled();
      expect(screen.queryByRole("button", { name: /跳过/ })).toBeNull();
      expect(screen.queryByTestId("deferred-badge")).toBeNull();
      expect(document.body.textContent).not.toMatch(/第二阶段|示例数据/);
      expect(screen.getByTestId("trial-wave")).toHaveAttribute("data-active", "false");
      expect(screen.getByText("就绪")).toBeInTheDocument();
      const box = screen.getByRole("textbox", { name: "在这里试说" });
      expect(box).toHaveValue("");
      await user.click(screen.getByRole("button", { name: "试说一句" }));
      expect(backend.peek().dictation.phase.phase).toBe("listening");
      expect(screen.getByTestId("trial-status")).toHaveAttribute("data-phase", "listening");
      expect(screen.getByText(/正在录音… 00:0\d/)).toBeInTheDocument();
      // The wave follows the recorder while it is open.
      expect(screen.getByTestId("trial-wave")).toHaveAttribute("data-active", "true");
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(1);
      });
      await user.click(screen.getByRole("button", { name: "停止" }));
      expect(screen.getByText("正在识别…")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "处理中…" })).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
      });
      expect(box).toHaveValue(MOCK_DICTATION_TEXT);
      expect(screen.getByTestId("trial-note")).toHaveTextContent(
        "听到了 · 已润色 · 文字也已按「粘贴」写入当时光标所在的位置。",
      );
      expect(screen.getByText(/已写入 \d+ 字 · 已润色/)).toBeInTheDocument();
      expect(backend.activeMeters()).toBe(0);
      // The core goes idle after its dwell; the result stays in the box and the button offers another go.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByText("就绪")).toBeInTheDocument();
      expect(box).toHaveValue(MOCK_DICTATION_TEXT);
      expect(screen.getByRole("button", { name: "再说一句" })).toBeEnabled();
      // Done: it says so, and the button names what comes next.
      expect(screen.getByTestId("trial-done")).toHaveTextContent("设置完成");
      expect(screen.queryByRole("button", { name: "完成设置" })).toBeNull();
      expect(screen.queryByRole("button", { name: "稍后设置" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "进入首页" }));
      expect(await screen.findByText("设置向导已完成")).toBeInTheDocument();
      expect(screen.getAllByRole("heading", { name: "首页", level: 1 }).length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // New installs start with 按一下开始, where a release ends nothing: 「按住快捷键…松开」 left the
  // recording running.
  it.each([
    ["hold", "按住快捷键说一句短话，松开。", "按住 Ctrl+Alt+Space，或点麦克风按钮，说："],
    [
      "toggle",
      "按一下快捷键，说一句短话，再按一下结束。",
      "按一下 Ctrl+Alt+Space，或点麦克风按钮，说：",
    ],
    [
      "hold_or_toggle",
      "按住快捷键说一句短话，松开；也可以按一下开始，再按一下结束。",
      "按住或按一下 Ctrl+Alt+Space，或点麦克风按钮，说：",
    ],
  ] as const)(
    "regression: under %s the trial step says how the key ends the recording",
    async (activation, lede, placeholder) => {
      renderApp({
        path: "/onboarding?step=4",
        backend: new MockBackend({ settings: { activation } }),
      });
      expect(await screen.findByText(`把光标放进输入框，${lede}`)).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "在这里试说" })).toHaveAttribute(
        "placeholder",
        expect.stringContaining(placeholder),
      );
    },
  );

  it("the trial step can be cancelled mid-recording", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=4" });
    await user.click(await screen.findByRole("button", { name: "试说一句" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    expect(screen.getByText("已取消")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "在这里试说" })).toHaveValue("");
  });

  // The keycap on the button says Esc: it must not leave the guide with the take still running.
  it("Esc ends a take of the trial step before it leaves the guide", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=4" });
    await user.click(await screen.findByRole("button", { name: "试说一句" }));
    act(() => {
      screen.getByRole("heading", { name: "试说一句", level: 2 }).focus();
    });
    await user.keyboard("{Escape}");
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    expect(screen.getByRole("heading", { name: "试说一句", level: 2 })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    // Nothing was written, so Esc is 稍后设置: it says where the guide is.
    expect(
      await screen.findByText("以后可以在「设置 › 通用与外观」中打开设置向导"),
    ).toBeInTheDocument();
    expect(screen.queryByText("设置向导已完成")).toBeNull();
  });

  it("step 4 names the Windows injection preflight; hosts that do not check show nothing", async () => {
    const checked = (
      decision: InjectPreflight["decision"],
      process: string | null,
    ): InjectPreflight => ({
      platform: "windows",
      checked: true,
      decision,
      target_process: process,
      self_level: "medium",
      target_level: decision === "elevated_target" ? "high" : "medium",
    });
    const table: [InjectPreflight, string][] = [
      [
        checked("elevated_target", "regedit.exe"),
        "目标窗口 regedit.exe 以管理员身份运行 · 文本只能复制到剪贴板",
      ],
      [checked("secure_desktop", null), "当前是安全桌面（UAC / 锁屏）· 无法写入文字"],
      [checked("proceed", "notepad.exe"), "目标窗口 notepad.exe · 可以写入"],
      [checked("unknown", null), "目标窗口未知 · 将直接尝试写入"],
    ];
    for (const [preflight, text] of table) {
      const view = renderApp({ path: "/onboarding?step=4", mock: { injectPreflight: preflight } });
      const line = await screen.findByTestId("trial-preflight");
      expect(line).toHaveTextContent(text);
      expect(line).toHaveAttribute("data-decision", preflight.decision);
      view.unmount();
    }
    // Default mock: an unchecked `proceed` (macOS / Linux have no UIPI) draws no line.
    const unchecked = renderApp({ path: "/onboarding?step=4" });
    await screen.findByRole("button", { name: "试说一句" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("trial-preflight")).toBeNull();
    unchecked.unmount();
    // A failing query draws nothing either (the injector reports the real outcome anyway).
    const failing = new MockBackend({ now: () => 1_758_700_000_000 });
    failing.injectPreflight = () => Promise.reject(new Error("no foreground window"));
    renderApp({ path: "/onboarding?step=4", backend: failing });
    await screen.findByRole("button", { name: "试说一句" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("trial-preflight")).toBeNull();
  });

  it("regression: the footer's Enter / Shift Enter / Esc are real; Enter follows the step's gate and fields keep their keys", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/onboarding",
      mock: { identity: { ...desktopIdentity(), platform: "linux", name: "ThinkPad" } },
    });
    await screen.findByTestId("nothing-to-grant");
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(await screen.findByTestId("nothing-to-grant")).toBeInTheDocument();
    await user.keyboard("{Enter}{Enter}");
    expect(
      await screen.findByRole("heading", { name: "选择语音模型", level: 2 }),
    ).toBeInTheDocument();
    // Step 3: Enter is 保存并继续 only while the choice is complete, and never from inside a field.
    const group = screen.getByRole("radiogroup", { name: "识别服务" });
    await user.click(within(group).getByRole("radio", { name: /其他服务商/ }));
    const key = screen.getByLabelText(/API 密钥/);
    await user.click(key);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "选择语音模型", level: 2 })).toBeInTheDocument();
    key.blur();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "选择语音模型", level: 2 })).toBeInTheDocument();
    await user.click(within(group).getByRole("radio", { name: /内置服务/ }));
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "试说一句", level: 2 })).toBeInTheDocument();
    expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    // Esc is 稍后设置.
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
  });

  it("regression: Enter does not pass a permission gate that 继续 would not", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ identity: mac() });
    backend.permissionsStatus = () =>
      Promise.resolve(macReport({ microphone: "denied", accessibility: "denied" }));
    renderApp({ path: "/onboarding", backend });
    expect(await screen.findByTestId("permission-hint")).toBeInTheDocument();
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("permission-hint")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "快捷键", level: 2 })).toBeNull();
  });

  it("稍后设置 leaves the wizard from any step", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=3" });
    await user.click(await screen.findByRole("button", { name: "稍后设置" }));
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
  });
});

/** The guide's own frame: the window's strip, the list of steps, and what a screen reader hears. */
describe("the setup guide's frame", () => {
  it.each([1, 2, 3, 4])(
    "step %i stands without the sidebar, under the mark, the language and the theme",
    async (step) => {
      renderApp({ path: `/onboarding?step=${step}` });
      await screen.findByTestId("onboarding");
      expect(screen.queryByTestId("sidebar-nav")).toBeNull();
      expect(screen.queryByRole("button", { name: /历史记录/ })).toBeNull();
      const bar = within(screen.getByTestId("title-bar"));
      expect(bar.getByTestId("guide-brand")).toHaveTextContent("Voltip");
      expect(bar.getByRole("button", { name: /^界面语言 · / })).toBeEnabled();
      expect(bar.getByRole("button", { name: /^主题 · / })).toBeEnabled();
    },
  );

  it("changes the language and the theme from the window's strip and stays on its step", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=3" });
    await screen.findByRole("heading", { name: "选择语音模型", level: 2 });
    await user.click(screen.getByRole("button", { name: /^主题 · / }));
    // It hangs from the strip: there is nothing above it.
    expect(screen.getByRole("menu", { name: "主题" })).toHaveClass("top-full");
    await user.click(screen.getByRole("menuitemradio", { name: "暖纸" }));
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("warm");
    });
    await user.click(screen.getByRole("button", { name: /^界面语言 · / }));
    await user.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(
      await screen.findByRole("heading", {
        name: "Choose a speech model",
        level: 2,
      }),
    ).toBeInTheDocument();
    expect(backend.peek().settings.locale).toBe("en");
  });

  it("Ctrl B does nothing here: a sidebar that is not on screen is not hidden behind the user's back", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=2" });
    await screen.findByTestId("edge-monitor");
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    expect(await screen.findByTestId("sidebar-nav")).toBeInTheDocument();
    expect(screen.queryByTestId("sidebar-reveal")).toBeNull();
  });

  it("says which step it is, gives the new step's title the focus and marks it in the list", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding" });
    await permissionCell("microphone", "granted");
    const steps = within(screen.getByRole("list", { name: "步骤" })).getAllByRole("listitem");
    expect(steps.map((li) => li.getAttribute("aria-current"))).toEqual(["step", null, null, null]);
    expect(screen.getByRole("heading", { level: 2 })).toHaveAccessibleDescription(
      "第 1 步，共 4 步",
    );
    await user.click(screen.getByRole("button", { name: "继续" }));
    const title = screen.getByRole("heading", { name: "快捷键", level: 2 });
    expect(title).toHaveFocus();
    expect(title).toHaveAccessibleDescription("第 2 步，共 4 步");
    expect(steps.map((li) => li.getAttribute("aria-current"))).toEqual([null, "step", null, null]);
    expect(steps.map((li) => li.dataset["state"])).toEqual(["done", "current", "next", "next"]);
    await user.click(screen.getByRole("button", { name: "上一步" }));
    expect(screen.getByRole("heading", { name: "系统权限", level: 2 })).toHaveFocus();
  });

  it("the keyboard alone goes through the guide", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/onboarding",
      mock: { settings: { solo_key: null } },
    });
    await permissionCell("microphone", "granted");
    /** Tab to the button of this name, however many controls are before it, and press it. */
    const press = async (name: string) => {
      const button = screen.getByRole("button", { name });
      for (let i = 0; i < 60 && document.activeElement !== button; i += 1) await user.tab();
      expect(button).toHaveFocus();
      await user.keyboard("{Enter}");
    };
    await press("继续");
    expect(screen.getByRole("heading", { name: "快捷键", level: 2 })).toHaveFocus();
    await press("继续");
    expect(screen.getByRole("heading", { name: "选择语音模型", level: 2 })).toHaveFocus();
    await press("保存并继续");
    expect(await screen.findByRole("heading", { name: "试说一句", level: 2 })).toHaveFocus();
    await press("试说一句");
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    await press("取消");
    await press("完成设置");
    expect(await screen.findByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
  });
});

describe("what each step of the guide shows", () => {
  it("step 1 says 可以开始 once the system has allowed everything, and what it waits for before", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/onboarding",
      mock: {
        identity: mac(),
        permissions: macReport({ accessibility: "denied" }),
      },
    });
    await permissionCell("accessibility", "denied");
    const panel = screen.getByTestId("permission-summary");
    expect(panel).toHaveAttribute("data-state", "waiting");
    expect(panel).toHaveTextContent("等待授权");
    expect(panel).not.toHaveTextContent("可以开始");
    await user.click(screen.getByRole("button", { name: "请求授权" }));
    await permissionCell("accessibility", "granted");
    expect(panel).toHaveAttribute("data-state", "ready");
    expect(panel).toHaveTextContent("可以开始");
  });

  it("step 1: a microphone the system has not asked about yet does not hold the guide up, and it says when it will", async () => {
    renderApp({
      path: "/onboarding",
      mock: {
        identity: mac(),
        permissions: macReport({ microphone: "not_determined" }),
      },
    });
    await permissionCell("microphone", "not_determined");
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
    const panel = screen.getByTestId("permission-summary");
    expect(panel).toHaveAttribute("data-state", "later");
    expect(panel).toHaveTextContent("首次录音时系统会询问");
  });

  it("step 1 shows what the app does with its own pill; the picture is one image to a screen reader and holds still with less motion", async () => {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ reduceMotion: true }));
    onTestFinished(() => {
      window.localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    renderApp({ path: "/onboarding" });
    const scene = await screen.findByRole("img", {
      name: /文字写入光标所在的位置/,
    });
    expect(scene.querySelector("[data-pill-surface]")).not.toBeNull();
    expect(scene.querySelector("[inert]")).not.toBeNull();
    const shown = scene.textContent;
    expect(shown).toContain("下周三之前把安装包发给测试同学");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(scene.textContent).toBe(shown);
  });

  it("step 1's picture goes from the voice to the text and round again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    renderApp({ path: "/onboarding" });
    const scene = await screen.findByRole("img", {
      name: /文字写入光标所在的位置/,
    });
    const seen = new Set<string | undefined>();
    for (let i = 0; i < 12; i += 1) {
      seen.add(scene.dataset["phase"]);
      const written = scene.textContent?.includes("下周三之前把安装包发给测试同学");
      expect(written).toBe(scene.dataset["phase"] === "inserted");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    expect(seen).toEqual(new Set(["listening", "processing", "inserted"]));
  });

  it("step 2: the key on screen goes down with the real one, the lone key and the chord alike", async () => {
    const caps = () =>
      [...screen.getByTestId("onboarding-keys").querySelectorAll("kbd")].map(
        (k) => k.dataset["pressed"] === "true",
      );
    const { backend, unmount } = renderApp({ path: "/onboarding?step=2" });
    await screen.findByTestId("onboarding-keys");
    expect(caps()).toEqual([false, false, false]);
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        pressed: true,
      });
    });
    expect(caps()).toEqual([true, true, true]);
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        pressed: false,
      });
    });
    expect(caps()).toEqual([false, false, false]);
    // Typed into this window, where the system has not registered it: also after the test is over.
    expect(screen.getByTestId("edge-monitor")).toHaveAttribute("data-edges", "passed");
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          ctrlKey: true,
          altKey: true,
        }),
      );
    });
    expect(caps()).toEqual([true, true, true]);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space" }));
    });
    expect(caps()).toEqual([false, false, false]);
    unmount();

    const lone = renderApp({
      path: "/onboarding?step=2",
      backend: new MockBackend({ settings: { solo_key: "right_alt" } }),
    });
    await screen.findByTestId("onboarding-other-keys");
    expect(caps()).toEqual([false]);
    act(() => {
      lone.backend.publish({
        type: "hotkey",
        ...lone.backend.peek().hotkey,
        solo_pressed: true,
      });
    });
    expect(caps()).toEqual([true]);
  });

  it("step 2 changes the key and how it records in place; a new key is tested from the start", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=2" });
    const monitor = await screen.findByTestId("edge-monitor");
    await user.click(screen.getByRole("button", { name: "跳过测试" }));
    expect(monitor).toHaveAttribute("data-edges", "skipped");
    await user.selectOptions(screen.getByLabelText("单键触发的按键"), "right_ctrl");
    await waitFor(() => {
      expect(backend.peek().settings.solo_key).toBe("right_ctrl");
    });
    expect(within(screen.getByTestId("onboarding-keys")).getByText("右 Ctrl")).toBeInTheDocument();
    expect(monitor).toHaveAttribute("data-edges", "waiting");
    const modes = screen.getByRole("radiogroup", { name: "录音方式" });
    // Alike whether the words take one line or two.
    for (const mode of within(modes).getAllByRole("radio")) {
      expect(mode).toHaveClass("text-center");
      expect(mode).not.toHaveClass("text-left");
    }
    await user.click(within(modes).getByRole("radio", { name: /^按住说话/ }));
    await waitFor(() => {
      expect(backend.peek().settings.activation).toBe("hold");
    });
    expect(within(modes).getByRole("radio", { name: /^按住说话/ })).toBeChecked();
  });

  it("step 2 records another chord, during which neither the test nor the guide's own keys act", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/onboarding?step=2" });
    const monitor = await screen.findByTestId("edge-monitor");
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(screen.getByTestId("onboarding-chord")).toHaveAttribute("data-recording", "true");
    act(() => {
      for (const code of ["ControlLeft", "ShiftLeft", "KeyD"])
        window.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true }));
    });
    expect(screen.getByTestId("onboarding-chord")).toHaveTextContent(/Ctrl\s*Shift\s*D/);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD", bubbles: true }));
    });
    await waitFor(() => {
      expect(backend.peek().settings.hotkey).toBe("Ctrl+Shift+D");
    });
    expect(monitor).toHaveAttribute("data-edges", "waiting");
    // Esc gives the recording up, not the guide.
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Escape",
          key: "Escape",
          bubbles: true,
        }),
      );
    });
    expect(screen.getByTestId("onboarding-chord")).toHaveAttribute("data-recording", "false");
    expect(screen.getByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
  });

  it("step 2 names the three things a take is for with their keys, and what two of them need", async () => {
    const { unmount } = renderApp({
      path: "/onboarding?step=2",
      backend: new MockBackend({
        ...mockOptionsFromQuery(new URLSearchParams("refine=retired&polish=off")),
        settings: { translate_hotkey: "Ctrl+Alt+T", translate_selection_hotkey: "Ctrl+Alt+U" },
      }),
    });
    const uses = await screen.findByTestId("onboarding-uses");
    expect(
      within(uses)
        .getAllByRole("listitem")
        .map((li) => li.dataset["mode"]),
    ).toEqual(["talk", "translate", "ask"]);
    // In the words of the home page's cards.
    expect(uses).toHaveTextContent("说完后写成另一种语言");
    expect(uses).toHaveTextContent("语音提问，或用语音修改选中的文字");
    expect(within(uses).getByText("T")).toBeInTheDocument();
    // A selection is translated without speaking, on a key of its own (docs/dictation.md §39.11).
    const selection = within(uses).getByTestId("onboarding-use-selection");
    expect(selection).toHaveTextContent("选中文字后直接翻译，不用说话");
    expect(within(selection).getByText("U")).toBeInTheDocument();
    expect(uses).toHaveTextContent("翻译和 AI 助手需要 AI 服务，可以在下一步配置。");
    unmount();
    // With one there is nothing to say; without a key of its own neither is the selection.
    renderApp({ path: "/onboarding?step=2" });
    expect(await screen.findByTestId("onboarding-uses")).not.toHaveTextContent("需要 AI 服务");
    expect(screen.queryByTestId("onboarding-use-selection")).toBeNull();
  });

  it("step 3 says that polishing, translating and asking need the user's own service, and that they can wait", async () => {
    renderApp({
      path: "/onboarding?step=3",
      mock: mockOptionsFromQuery(new URLSearchParams("refine=retired&polish=off")),
    });
    const polish = await screen.findByTestId("onboarding-polish");
    expect(polish).toHaveTextContent("AI 润色、翻译和 AI 助手需要你自己的 AI 服务");
    expect(polish).toHaveTextContent("可以先跳过，听写不受影响");
  });

  it("step 3's picture follows what is chosen, and each choice names what is good about it", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=3" });
    const flow = await screen.findByTestId("onboarding-flow");
    expect(flow).toHaveTextContent("内置服务");
    expect(flow).toHaveAttribute("data-place", "online");
    expect(screen.getByRole("radio", { name: /内置服务/ })).toHaveTextContent("无需密钥");
    await user.click(screen.getByRole("radio", { name: /本地识别/ }));
    expect(flow).toHaveAttribute("data-place", "here");
    expect(flow).toHaveTextContent("本机模型");
    expect(screen.getByRole("radio", { name: /本地识别/ })).toHaveTextContent("可离线使用");
    await user.click(screen.getByRole("radio", { name: /其他服务商/ }));
    await user.selectOptions(
      within(screen.getByTestId("onboarding-provider")).getByLabelText("服务商"),
      "groq",
    );
    expect(flow).toHaveTextContent("Groq");
    expect(screen.getByRole("radio", { name: /其他服务商/ })).toHaveTextContent("需要 API 密钥");
  });

  it("step 4 is not called done before something was written, a take given up included", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/onboarding?step=4" });
    await user.click(await screen.findByRole("button", { name: "试说一句" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("trial-done")).toBeNull();
    expect(screen.getByRole("button", { name: "完成设置" })).toBeEnabled();
  });
});

describe("onboarding constants", () => {
  it("regression: the TCC reset names the bundle identifier tauri.conf.json ships", () => {
    const conf: unknown = JSON.parse(
      // vitest runs from apps/desktop (jsdom has no file: import.meta.url).
      readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
    );
    const identifier =
      typeof conf === "object" && conf !== null && "identifier" in conf
        ? conf.identifier
        : undefined;
    expect(MACOS_BUNDLE_ID).toBe(identifier);
    expect(MACOS_TCC_RESET).toBe(`tccutil reset Accessibility ${MACOS_BUNDLE_ID}`);
    expect(MACOS_TCC_RESET_MICROPHONE).toBe(`tccutil reset Microphone ${MACOS_BUNDLE_ID}`);
  });
});
