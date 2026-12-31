import {
  defaultEngineSettings,
  defaultOverlayStyle,
  defaultRecordingSettings,
  joinLiveText,
  livePreviewText,
  type DictationPhase,
  type DictationStatus,
  type HomeAnswer,
  type HotkeyEdgeArgs,
  type LearnNotice,
  type PasteOutcome,
  createTranslator,
} from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_COPY_MS,
  MOCK_CLOSED_DONE_DWELL_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_DICTATION_FAILED_DWELL_MS,
  MOCK_EDIT_TEXT,
  MOCK_DICTATION_RAW,
  MOCK_DICTATION_TEXT,
  MOCK_ENGINE_BUILTIN,
  MOCK_FINALIZE_MS,
  MOCK_HOME_MS,
  MOCK_HOME_RAW,
  MOCK_LIVE_SCRIPT,
  MOCK_LIVE_STEP_MS,
  MOCK_METER_INTERVAL_MS,
  MOCK_MIC_READY_MS,
  MOCK_REFINE_MS,
  MOCK_STREAMING_MODEL_ID,
} from "@voltip/shared/mock";
import { filledColours, hueOf } from "../test/canvas";
import { MockBackend } from "../test/mock";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { clipTail } from "@voltip/ui";
import {
  doneLabelKey,
  isOverlayWindowState,
  isPillState,
  pillKindFor,
  pillLiveCaption,
  pillLiveNotice,
  pillStateFor,
  resultCardFor,
  resultCardText,
  stageStart,
  takeLanguage,
} from "./Overlay";
import { takeTarget } from "../features/dictation/take-target";
import { PRESS_HINT_STORAGE_KEY } from "../features/overlay/usePressHint";
import { SWITCH_NOTICE_MS } from "../features/overlay/useSwitchRefusal";
import { fakeLevels } from "./OverlaySheet";

/** Fixed pixel panel sizes and two-fixed-column grids broke the 1440 / 1920 px windows (Windows
 *  test 2026-09-24); `max-w-[…]` / `min-w-[…]` caps stay allowed (the root is `max-w-[1440px]`). */
const FIXED_SIZE = /(?:^|\s)w-\[\d+px\]|(?:^|\s)h-\[604px\]|grid-cols-\[[^\]]*\d+px_\d+px[^\]]*\]/;

/** docs/dictation.md §2: 写入后保留提示 on, so the pill keeps the take's end 1.5 s and a test can
 *  read what the 已写入 pill says. By default the pill closes as the take went in. */
const KEPT = { ...defaultEngineSettings(), done_dwell_ms: 1500 };

/** Allow-list: the pills and the live caption (`role="status"`) are the overlay artefacts drawn at
 *  their real widths (52 / 260–340 / 420 px, 2 px waveform bars); the sheet around them is fluid. */
function isAllowedFixedSize(el: Element): boolean {
  return el.closest('[role="status"]') !== null;
}

function fixedSizeOffenders(root: HTMLElement): string[] {
  return [...root.querySelectorAll("*")]
    .filter((el) => !isAllowedFixedSize(el))
    .map((el) => el.getAttribute("class") ?? "")
    .filter((cls) => FIXED_SIZE.test(cls));
}

describe("Overlay page", () => {
  it("regression: overlay is fluid (no fixed-width panels)", async () => {
    renderApp({ path: "/overlay" });
    const page = await screen.findByTestId("page-overlay");
    expect(page).toHaveClass("mx-auto", "w-full", "max-w-[1440px]", "p-6");
    expect(fixedSizeOffenders(page)).toEqual([]);
    const [states, band] = [...page.querySelectorAll<HTMLElement>(":scope > .grid")];
    expect(states?.className).toMatch(/grid-cols-2 gap-4 lg:grid-cols-3/);
    expect(band?.className).toContain("grid-cols-1");
    expect(band?.className).toMatch(/lg:grid-cols-\[minmax\(320px,380px\)_minmax\(0,1fr\)\]/);
    // The pills themselves keep their real overlay geometry (that is what the sheet documents).
    expect(screen.getByText("预览").closest('[role="status"]')).toHaveClass("w-[420px]");
    // Bridge & MCP is being removed: nothing on the sheet names it.
    expect(page.textContent).not.toMatch(/Bridge|MCP/);
    // The processing pill names the preset, as the overlay does while AI polish runs (§21).
    const processing = page.querySelector<HTMLElement>('[role="status"][data-state="processing"]');
    expect(processing?.textContent).toContain("校对");
    expect(processing?.textContent).not.toContain("AI 润色");
  });

  it("regression: the single-pill overlay window render is untouched by the sheet layout", async () => {
    renderApp({ path: "/overlay?state=inserted" });
    const win = await screen.findByTestId("overlay-window");
    expect(win).toHaveClass(
      "flex",
      "h-full",
      "flex-col",
      "items-center",
      "justify-end",
      "bg-transparent",
    );
    expect(win.children).toHaveLength(1);
    expect(win.firstElementChild).toHaveAttribute("data-state", "inserted");
    expect(screen.queryByTestId("page-overlay")).toBeNull();
  });

  it("renders the spec sheet's eight pill states, the live caption, a result card, toasts, fallback card and causes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp({ path: "/overlay" });
    expect(await screen.findByRole("heading", { name: "悬浮窗", level: 1 })).toBeInTheDocument();
    await screen.findByTestId("page-overlay");
    const pills = screen.getAllByRole("status").filter((el) => el.hasAttribute("data-state"));
    expect(pills.map((p) => p.getAttribute("data-state"))).toEqual([
      "armed",
      "listening",
      "locked",
      "processing",
      "inserted",
      "error",
      "cancel-armed",
      "blocked",
      // docs/dictation.md §28: the result card of a paste the field never received.
      "error",
      // docs/dictation.md §36: the home take's answer cards — all done, some done, not handled
      // (the error style), and a question back.
      "inserted",
      "inserted",
      "error",
      "inserted",
    ]);
    const answers = screen.getAllByTestId("overlay-answer-card");
    expect(answers.map((tile) => tile.getAttribute("data-sample"))).toEqual([
      "done",
      "partial",
      "error",
      "question",
    ]);
    const done = within(answers[0] as HTMLElement);
    expect(done.getByTestId("pill-tag")).toHaveTextContent("家居");
    expect(done.getByTestId("pill-answer-command")).toHaveTextContent("打开客厅灯");
    expect(done.getByTestId("pill-answer-line")).toHaveTextContent(
      "已打开客厅的灯 · 成功：客厅、吸顶灯、灯带",
    );
    expect(done.getByTestId("pill-answer").getAttribute("title")).toContain(
      "识别：打开客厅等 → 纠正后：打开客厅灯",
    );
    const partial = within(answers[1] as HTMLElement);
    expect(partial.getByText("部分完成")).toBeInTheDocument();
    expect(partial.getByTestId("pill-answer-line")).toHaveTextContent(
      /^已打开部分灯 · 成功：客厅灯/,
    );
    // What could not be done has a row of its own.
    expect(partial.getByTestId("pill-answer-failed")).toHaveTextContent(/^未成功：卧室灯、书房$/);
    expect(within(answers[3] as HTMLElement).getByText("等待回答")).toBeInTheDocument();
    expect(within(answers[3] as HTMLElement).getByTestId("pill-answer-reply")).toHaveTextContent(
      "再按家居键回答",
    );
    const card = within(screen.getByTestId("overlay-card"));
    expect(card.getByText("未写入")).toBeInTheDocument();
    expect(
      card.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual(["粘贴", "复制", "关闭"]);
    expect(screen.getByText("预览")).toBeInTheDocument();
    expect(screen.getByText("文字没有送进目标窗口")).toBeInTheDocument();
    expect(screen.getByText("uipi_denied")).toBeInTheDocument();
    expect(screen.getByText("已取消 · 录音已丢弃")).toBeInTheDocument();
    expect(screen.queryByTestId("sample-data-notice")).toBeNull();
    expect(document.body.textContent).not.toMatch(/第二阶段|示例数据/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    vi.useRealTimers();
  });

  // In 澄空 the sheet drew its caption and toasts in the page's light theme (dim
  // caption text, white toasts) while the real ones use 夜空. The pill follows the page's theme, or
  // the light or dark one of its pair (docs/dictation.md §39.6).
  it("regression: the spec sheet draws its pills, caption and toasts in the theme the real ones float in", async () => {
    const themeOf = (el: Element) => el.closest("[data-theme]")?.getAttribute("data-theme");
    const { unmount } = renderApp({ path: "/overlay", mock: { settings: { theme: "glass" } } });
    const page = await screen.findByTestId("page-overlay");
    await waitFor(() => {
      expect(themeOf(page)).toBe("glass");
    });
    const pills = screen.getAllByRole("status").filter((el) => el.hasAttribute("data-state"));
    // The eight states, the result card (docs/dictation.md §28) and the four answer cards (§36).
    expect(pills).toHaveLength(13);
    for (const pill of pills) expect(themeOf(pill)).toBe("glass");
    expect(themeOf(screen.getByText("预览"))).toBe("glass_dark");
    expect(themeOf(screen.getByText(/^主题已/))).toBe("glass_dark");
    // The fallback card is part of the page, not a floating window.
    expect(themeOf(screen.getByText("文字没有送进目标窗口"))).toBe("glass");
    unmount();
    // With a dark ground chosen for it the pill is in the dark theme of the pair.
    const dark = renderApp({
      path: "/overlay",
      mock: {
        settings: { theme: "glass", overlay_style: { ...defaultOverlayStyle(), surface: "dark" } },
      },
    });
    await screen.findByTestId("page-overlay");
    await waitFor(() => {
      const drawn = screen.getAllByRole("status").filter((el) => el.hasAttribute("data-state"));
      expect(drawn.map(themeOf)).toEqual(drawn.map(() => "glass_dark"));
    });
    dark.unmount();
    // A classic theme floats in itself.
    renderApp({ path: "/overlay", mock: { settings: { theme: "light" } } });
    await screen.findByTestId("page-overlay");
    await waitFor(() => {
      expect(themeOf(screen.getByText(/^主题已/))).toBe("light");
    });
  });

  it("regression: copy is real, the locked pill's 结束录音 is the real dictation_stop, demo undo does nothing and 打开历史 navigates", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { backend } = renderApp({ path: "/overlay" });
    await screen.findByRole("heading", { name: "悬浮窗", level: 1 });
    await screen.findByTestId("page-overlay");
    await user.click(screen.getAllByRole("button", { name: "复制文本" })[0] as HTMLElement);
    expect(writeText).toHaveBeenCalledWith("把 fetchUser 改成 async，然后加三次 retry。");
    expect(await screen.findByText("已复制到剪贴板 · 33 字")).toBeInTheDocument();
    // docs/dictation.md §13: a locked take is real now (hold_or_toggle short press), so the
    // sample pill's stop ends a running take through the core and never claims to be unwired.
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    const locked = document.querySelector<HTMLElement>('[role="status"][data-state="locked"]');
    if (locked === null) throw new Error("no locked pill");
    await user.click(within(locked).getByRole("button", { name: "结束录音" }));
    await waitFor(() => {
      expect(backend.peek().dictation.phase.phase).toBe("processing");
    });
    expect(screen.queryByText(/尚未接入/)).toBeNull();
    expect(screen.queryByText("已结束持续收音")).toBeNull();
    await user.click(screen.getAllByRole("button", { name: /撤销/ })[0] as HTMLElement);
    expect(screen.queryByText("录音已恢复，正在识别")).toBeNull();
    await user.click(screen.getByRole("button", { name: "打开历史" }));
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    expect(screen.queryByText("已在历史中打开")).toBeNull();
  });

  it("renders a single pill for the transparent overlay window and ignores unknown states", async () => {
    renderApp({ path: "/overlay?state=listening" });
    const win = await screen.findByTestId("overlay-window");
    expect(win.querySelector('[data-state="listening"]')).not.toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    renderApp({ path: "/overlay?state=bogus" });
    expect(await screen.findByRole("heading", { name: "悬浮窗", level: 1 })).toBeInTheDocument();
    expect(isPillState("armed")).toBe(true);
    expect(isPillState("x")).toBe(false);
    expect(isOverlayWindowState("live")).toBe(true);
    expect(isOverlayWindowState("blank")).toBe(true);
    expect(isOverlayWindowState("listening")).toBe(true);
    expect(isOverlayWindowState("nope")).toBe(false);
    // A release build: the shell loads only `live` (and paints `blank`); sample pills are dev views.
    expect(isOverlayWindowState("live", false)).toBe(true);
    expect(isOverlayWindowState("blank", false)).toBe(true);
    expect(isOverlayWindowState("listening", false)).toBe(false);
    expect(pillStateFor({ phase: "idle" })).toBeUndefined();
    expect(pillStateFor({ phase: "listening", started_at: 0, ready: false, locked: false })).toBe(
      "listening",
    );
    expect(pillStateFor({ phase: "processing", stage: "inserting", started_at: 0 })).toBe(
      "processing",
    );
    expect(pillStateFor({ phase: "failed", message: "x" })).toBe("error");
    expect(pillStateFor({ phase: "cancelled", injected_chars: 0 })).toBe("cancel-armed");
    const levels = fakeLevels(3, 10);
    expect(levels).toHaveLength(10);
    expect(levels.every((l) => l >= 0 && l <= 1)).toBe(true);
  });

  it("regression: the prewarmed pill window (state=blank) paints nothing and never falls back to the spec sheet", async () => {
    renderApp({ path: "/overlay?state=blank" });
    const win = await screen.findByTestId("overlay-window");
    expect(win).toHaveAttribute("data-state", "blank");
    expect(win).toBeEmptyDOMElement();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/悬浮胶囊 · 八态/)).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("Overlay in a release build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("regression: a release build has no spec sheet and no sample pill; /overlay is a 404 and state=live still follows the core", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    const release = await import("../test/render");
    const sheet = release.renderApp({ path: "/overlay" });
    expect(await screen.findByTestId("page-notfound")).toBeInTheDocument();
    expect(screen.queryByTestId("page-overlay")).toBeNull();
    sheet.unmount();
    const sample = release.renderApp({ path: "/overlay?state=listening" });
    expect(await screen.findByTestId("page-notfound")).toBeInTheDocument();
    expect(screen.queryByTestId("overlay-window")).toBeNull();
    sample.unmount();
    release.renderApp({ path: "/overlay?state=live" });
    const win = await screen.findByTestId("overlay-window");
    expect(win).toHaveAttribute("data-state", "blank");
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("Overlay live window (state=live follows the core's dictation)", () => {
  it("regression: a phone's take leads the live pill with the phone's name while it records and processes (docs/dictation.md section 20)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now() });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      act(() => {
        backend.simulatePhoneTake("Pixel 8");
      });
      expect(await screen.findByTestId("pill-tag")).toHaveTextContent("手机 · Pixel 8");
      act(() => {
        backend.simulatePhoneTakeStop();
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("手机 · Pixel 8");
      // A take from the computer's own microphone carries no phone tag.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      expect(await screen.findByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.queryByTestId("pill-tag")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the live pill names what the take records, reads hours past an hour and counts a long take's segments while it records and processes (docs/dictation.md section 22)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // By the backend's clock the device started 1:02:03 before the pill's.
      const backend = new MockBackend({ now: () => Date.now() - 3_723_000 });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("settings_set_recording", {
          recording: {
            source: "mixed",
            output_device: null,
            max_minutes: 120,
            echo_cancel: true,
            ready_sound: "off",
          },
        });
      });
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      expect(await screen.findByTestId("pill-source")).toHaveTextContent("麦克风 + 系统音频");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS);
      });
      expect(screen.getByRole("status")).toHaveTextContent(/1:02:0\d/);
      expect(screen.queryByTestId("pill-progress")).toBeNull();
      act(() => {
        backend.simulateLongTakeProgress(12, 13);
      });
      expect(screen.getByTestId("pill-progress")).toHaveTextContent("已识别 12 段");
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      act(() => {
        backend.simulateLongTakeProgress(13, 14);
      });
      const processing = screen.getByRole("status");
      expect(processing).toHaveAttribute("data-state", "processing");
      expect(processing).toHaveTextContent("已识别 13/14 段");
      expect(screen.queryByTestId("pill-progress")).toBeNull();
      expect(screen.queryByTestId("pill-source")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 3.6: a take whose polish was turned down says why on the inserted pill", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { engines: KEPT } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await act(async () => {
          await backend.invoke("dictation_start");
        });
        await screen.findByRole("status");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
        });
        await act(async () => {
          await backend.invoke("dictation_stop");
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
        });
        const done = screen.getByRole("status");
        expect(done).toHaveAttribute("data-state", "inserted");
        return done;
      };
      backend.simulateRefineFailure("rate_limited");
      const busy = await take();
      expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 服务繁忙");
      expect(busy).toHaveTextContent("已写入");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      // §3.12: an answer cut off at the output limit says the transcript was kept.
      backend.simulateRefineFailure("truncated");
      const cut = await take();
      expect(screen.getByTestId("pill-note")).toHaveTextContent("润色结果不完整，已保留识别原文");
      expect(cut).toHaveTextContent("已写入");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      // Polished again: no note.
      backend.simulateRefineFailure(null);
      await take();
      expect(screen.queryByTestId("pill-note")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // The reason is the same for every take until a service is set up.
  it("docs/dictation.md section 3.19: with no AI service set up only the first take of a run says why it was not polished, and other reasons still show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        builtinRefine: false,
        settings: { engines: KEPT },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await act(async () => {
          await backend.invoke("dictation_start");
        });
        await screen.findByRole("status");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
        });
        await act(async () => {
          await backend.invoke("dictation_stop");
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
        });
        expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      };
      const settle = async () => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
        });
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      };
      await take();
      expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 未配置 AI 服务");
      // Something else of the state changes while it shows: the note stays.
      await act(async () => {
        await backend.invoke("settings_set_theme", { theme: "dark", followSystem: false });
      });
      expect(screen.getByTestId("pill-note")).toBeInTheDocument();
      await settle();
      await take();
      expect(screen.queryByTestId("pill-note")).toBeNull();
      expect(backend.peek().history_recent[0]).toMatchObject({ refine_failure: "unconfigured" });
      await settle();
      act(() => {
        backend.setBuiltinRefine(true);
      });
      backend.simulateRefineFailure("rate_limited");
      await take();
      expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 服务繁忙");
      await settle();
      // The take that finds the built-in polish closed.
      backend.simulateRefineFailure("closed");
      await take();
      expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 内置 AI 润色已关闭");
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: with no AI service set up a first take the pill closed at once on does not use up the note of the run (§2, §3.19)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), builtinRefine: false });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await act(async () => {
          await backend.invoke("dictation_start");
        });
        await screen.findByRole("status");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
        });
        await act(async () => {
          await backend.invoke("dictation_stop");
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
        });
      };
      // 写入后保留提示 off: the take goes in and the pill closes at once, so nothing said why.
      await take();
      expect(backend.peek().dictation.phase).toMatchObject({
        phase: "done",
        refine_failure: "unconfigured",
        closes: true,
      });
      expect(screen.queryByTestId("pill-note")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_CLOSED_DONE_DWELL_MS);
      });
      // Switched on, the first take the pill shows says it.
      await act(async () => {
        await backend.invoke("settings_set_engines", { engines: KEPT });
      });
      await take();
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 未配置 AI 服务");
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 3.19: with no AI service set up a voice edit says at the press where to add one", async () => {
    const backend = new MockBackend({ builtinRefine: false });
    backend.setSelection("大家好，会议改到周四十点哈");
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    await act(async () => {
      await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey", purpose: "edit" });
    });
    const refused = await screen.findByRole("status");
    expect(refused).toHaveAttribute("data-state", "error");
    expect(refused).toHaveTextContent("语音编辑需要 AI 服务");
    expect(refused).toHaveTextContent("尚未配置可用的 AI 服务");
    expect(screen.getByRole("button", { name: "去配置" })).toBeInTheDocument();
  });

  it("docs/dictation.md section 14.3: a take whose window changed says the text was copied and stays as long as a failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // §28: with 识别结果卡片常驻 off the card leaves after a failure's time.
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { engines: { ...KEPT, result_cards_stay: false } },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await act(async () => {
          await backend.invoke("dictation_start");
        });
        await screen.findByRole("status");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
        });
        await act(async () => {
          await backend.invoke("dictation_stop");
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
        });
        const done = screen.getByRole("status");
        expect(done).toHaveAttribute("data-state", "inserted");
        return done;
      };
      backend.simulateWindowSwitch(true);
      const copied = await take();
      expect(copied).toHaveTextContent("窗口已切换，文字已复制");
      // Longer than an ordinary take: the person has to paste it themselves.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS + 100);
      });
      expect(screen.getByRole("status")).toHaveTextContent("窗口已切换，文字已复制");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_FAILED_DWELL_MS - MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      // The same window again: pasted, as usual.
      backend.simulateWindowSwitch(false);
      const pasted = await take();
      expect(pasted).not.toHaveTextContent("窗口已切换");
    } finally {
      vi.useRealTimers();
    }
  });

  // Talking is coral in 晨曦, and blue on the ink ground, from where a loud voice goes to rose.
  it.each([
    ["auto", 0, 40],
    ["ink", 200, 350],
  ] as const)(
    "the live pill on a ground of %s has the waveform of the theme it is drawn in",
    async (surface, least, most) => {
      const colours = filledColours();
      const backend = new MockBackend({
        settings: {
          theme: "dawn",
          follow_system_theme: false,
          overlay_style: { ...defaultOverlayStyle(), surface },
        },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      await waitFor(() => {
        expect(colours.size).toBeGreaterThan(0);
      });
      for (const colour of colours) {
        expect(hueOf(colour), `the hue of ${colour}`).toBeGreaterThanOrEqual(least);
        expect(hueOf(colour), `the hue of ${colour}`).toBeLessThanOrEqual(most);
      }
    },
  );

  it("regression: the live pill paints nothing while idle, then listening with the real meter, the processing stage, and the inserted count", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { engines: KEPT } });
      renderApp({ path: "/overlay?state=live", backend });
      const win = await screen.findByTestId("overlay-window");
      expect(win).toHaveAttribute("data-state", "blank");
      expect(screen.queryByRole("status")).toBeNull();
      expect(backend.activeMeters()).toBe(0);
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      const pill = await screen.findByRole("status");
      expect(pill).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-session", "1");
      // The pill is in the app's own theme (docs/dictation.md §39.6): 明亮 on a new install.
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-theme", "light");
      // Before the device delivered samples: the timer is parked and the hint says so (§11).
      expect(pill).toHaveTextContent("00:00");
      expect(pill).toHaveTextContent("正在打开麦克风");
      expect(pill).toHaveTextContent("内置服务");
      expect(screen.queryByTestId("pill-live")).toBeNull();
      // The waveform is the recorder's live level history, not the sample sequence.
      await waitFor(() => {
        expect(backend.activeMeters()).toBe(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS);
      });
      expect(screen.queryByTestId("pill-waiting")).toBeNull();
      // The timer counts from the device's first samples, so two ticks of the clock read 00:01.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_METER_INTERVAL_MS * 5 + 2000);
      });
      expect(screen.getByRole("status")).toHaveTextContent("00:01");
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByRole("status")).toHaveTextContent("正在识别…");
      expect(backend.activeMeters()).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByRole("status")).toHaveTextContent("正在润色…");
      // docs/dictation.md §21: the tag names the preset the clean-up runs with.
      expect(screen.getByRole("status")).toHaveTextContent("校对");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS);
      });
      const done = screen.getByRole("status");
      expect(done).toHaveAttribute("data-state", "inserted");
      expect(done).toHaveTextContent(`已写入 ${MOCK_DICTATION_TEXT.length} 字`);
      // How it got there is no news: the clock's place stays empty.
      expect(done).not.toHaveTextContent("粘贴");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 2: by default the pill closes as the take went in, without a frame of the result, while the take is done for the main window; a result card still shows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Every state the page painted, also one replaced within the same moment.
    const painted = new Set<string>();
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.oldValue !== null) painted.add(record.oldValue);
        const nodes = record.type === "childList" ? [...record.addedNodes] : [record.target];
        for (const node of nodes) {
          if (!(node instanceof Element)) continue;
          for (const el of [node, ...node.querySelectorAll("[data-state]")]) {
            const state = el.getAttribute("data-state");
            if (state !== null) painted.add(state);
          }
        }
      }
    });
    try {
      const backend = new MockBackend({ now: () => Date.now() });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
      });
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-state"],
        attributeOldValue: true,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS);
      });
      expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", closes: true });
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(painted.has("inserted")).toBe(false);
      observer.disconnect();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_CLOSED_DONE_DWELL_MS);
      });
      expect(backend.peek().dictation.phase.phase).toBe("idle");
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");

      // The window changed: the result card stays on the pill.
      backend.simulateWindowSwitch(true);
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
      });
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
      });
      expect(screen.getByRole("status")).toHaveTextContent("窗口已切换，文字已复制");
    } finally {
      observer.disconnect();
      vi.useRealTimers();
    }
  });

  it("counts the step from stage_started_at, or from the run's start when a core sent none", () => {
    const processing = { phase: "processing", stage: "refining", started_at: 5 } as const;
    expect(stageStart(processing)).toBe(5);
    expect(stageStart({ ...processing, stage_started_at: 0 })).toBe(5);
    expect(stageStart({ ...processing, stage_started_at: 9 })).toBe(9);
  });

  it("regression: the processing pill counts the stage time instead of a fixed 0.0 s", async () => {
    // User feedback 2026-09-29: while transcribing and polishing the pill's timer stood at 0.0 s.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now() });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      // The page loads with the clock following real time; from here only the test moves it. The
      // last read comes 100 ms before the mock finishes refining, and on a loaded CI runner
      // (2026-10-30) more real time than that passed during the test: the text was inserted in
      // between and the pill had no step time left to read.
      vi.setTimerTickMode("manual");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 1000);
      });
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      const seconds = () => Number.parseFloat(screen.getByTestId("pill-stage-time").textContent);
      expect(screen.getByRole("status")).toHaveTextContent("正在识别…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const transcribing = seconds();
      expect(transcribing).toBeGreaterThanOrEqual(0.3);
      // The next step starts its own clock.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS - 300);
      });
      expect(screen.getByRole("status")).toHaveTextContent("正在润色…");
      expect(seconds()).toBeLessThan(transcribing);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(seconds()).toBeGreaterThanOrEqual(0.2);
      expect(seconds()).toBeLessThan(MOCK_ASR_MS / 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a failed run shows the reason and its card's 复制 copies the kept text; cancel shows the danger pill", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => Date.now() });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    await act(async () => {
      await backend.invoke("dictation_start");
      backend.simulateDictationFailed("粘贴超时", "kept text");
    });
    const pill = await screen.findByRole("status");
    expect(pill).toHaveAttribute("data-state", "error");
    expect(pill).toHaveTextContent("未写入 · 粘贴超时");
    // docs/dictation.md §28: the shell writes the clipboard (`overlay_copy`).
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(backend.overlayCopies).toEqual(["kept text"]);
    // No text kept (silent take): there is nothing to copy, so the button is not offered at all.
    act(() => {
      backend.simulateDictationFailed("没有听到声音");
    });
    expect(screen.getByRole("status")).toHaveTextContent("未写入 · 没有听到声音");
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(backend.overlayCopies).toHaveLength(1);
    await act(async () => {
      await backend.invoke("dictation_start");
      await backend.invoke("dictation_cancel");
    });
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "cancel-armed");
    expect(screen.getByRole("status")).toHaveTextContent("已取消 · 录音已丢弃");
  });

  it("says the recording is kept when a take that gave no text, or was cancelled while processing, can be recognised again", async () => {
    // docs/dictation.md §26.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now() });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const stop = async () => {
        await act(async () => {
          await backend.invoke("dictation_start");
          await vi.advanceTimersByTimeAsync(1000);
          await backend.invoke("dictation_stop");
          await vi.advanceTimersByTimeAsync(backend.peek().settings.extra_recording_ms);
        });
        expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      };
      await stop();
      act(() => {
        backend.simulateDictationFailed("asr: 503 Service Unavailable", undefined, "asr");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      // §28: the card's sentence says it, and 重新识别 is right there.
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent(
        "识别服务出错：503 Service Unavailable · 录音已保留",
      );
      expect(screen.getByRole("button", { name: "重新识别" })).toBeInTheDocument();
      // A take that kept its text has 复制文本 instead, and says nothing about the recording.
      await stop();
      act(() => {
        backend.simulateDictationFailed("粘贴超时", "kept text");
      });
      expect(screen.getByRole("status")).not.toHaveTextContent("录音已保留");
      await stop();
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "cancel-armed");
      expect(screen.getByRole("status")).toHaveTextContent("已取消 · 录音已保留");
      // Newest first: the cancelled take, then the one whose recognition failed.
      const kinds = backend.peek().audio_cache.recordings.map((r) => r.status.kind);
      expect(kinds[0]).toBe("cancelled");
      expect(kinds.at(-1)).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("with the recording cache off a failed take says nothing about a recording", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { audio_cache: { enabled: false, keep: 20, max_mb: 200 } },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(1000);
        await backend.invoke("dictation_stop");
        await vi.advanceTimersByTimeAsync(backend.peek().settings.extra_recording_ms);
      });
      act(() => {
        backend.simulateDictationFailed("asr: 503 Service Unavailable", undefined, "asr");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      expect(screen.getByRole("status")).not.toHaveTextContent("录音已保留");
      expect(backend.peek().audio_cache.recordings).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: with live preview ready the pill shows the two-tone caption and the 预览 tag while listening, the preview under 正在识别… while processing, and nothing extra when degraded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { overlay_style: { ...defaultOverlayStyle(), text: "line" }, engines: KEPT },
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_758_600_000,
          },
        },
      });
      expect(backend.peek().engines.preview_source).toBe("local");
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      // Waiting for the device: no caption yet.
      expect(screen.getByTestId("pill-waiting")).toBeInTheDocument();
      expect(screen.queryByTestId("pill-live")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2 + 10);
      });
      // Two partials in: only the current sentence, dimmed, and the tag, in the box; the capsule
      // keeps its place and size.
      const capsule = screen.getByTestId("pill-capsule");
      const resting = { width: capsule.style.width, height: capsule.style.height };
      const second = MOCK_LIVE_SCRIPT[1];
      if (!second) throw new Error("script");
      const pill = screen.getByRole("status");
      expect(pill).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-live"));
      expect(screen.getByTestId("pill-live-committed")).toBeEmptyDOMElement();
      expect(screen.getByTestId("pill-live-current")).toHaveTextContent(second.current);
      expect(screen.getByTestId("pill-box")).toHaveTextContent("预览");
      // docs/dictation.md section 11.10: the tag names whose words they are.
      expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览 本机$/);
      expect(screen.getByTestId("pill-head")).toHaveTextContent(/麦克风·内置服务·预览 本机/);
      expect(screen.queryByTestId("pill-waiting")).toBeNull();
      // The endpoint commits the first sentence; the second one grows underneath it.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length - 2));
      });
      const last = MOCK_LIVE_SCRIPT.at(-1);
      const committed = last?.committed[0]?.text;
      if (!last || committed === undefined) throw new Error("script");
      // 41 characters in total: on one line the caption is clipped to its tail with a leading
      // ellipsis, so the words being spoken stay visible.
      expect(screen.getByTestId("pill-live")).toHaveAttribute("data-clipped", "true");
      expect(screen.getByTestId("pill-live-committed")).toHaveTextContent(
        new RegExp(`^…${committed.slice(1)}$`),
      );
      expect(screen.getByTestId("pill-live-current")).toHaveTextContent(last.current);
      // A degraded preview changes nothing in the pill: the text stays, no reason is shown.
      act(() => {
        backend.simulateLiveDegraded("live tap overrun: the decoder fell behind the microphone");
      });
      expect(screen.getByRole("status")).not.toHaveTextContent(/overrun|中断|stopped/);
      expect(screen.getByTestId("pill-live-current")).toHaveTextContent(last.current);
      // Stop: the preview stays under the stage, dimmed, until the whole take is recognised.
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      const { width, height } = screen.getByTestId("pill-capsule").style;
      expect({ width, height }).toEqual(resting);
      expect(screen.getByTestId("pill-preview")).toHaveTextContent(clipTail(livePreviewText(last)));
      expect(screen.getByTestId("pill-preview")).toHaveClass("text-pill-muted");
      expect(screen.getByText("正在识别…")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      // What was recognised takes its place in the box, in the colour of the text itself.
      expect(screen.queryByTestId("pill-preview")).toBeNull();
      expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-result"));
      expect(screen.getByTestId("pill-result")).toHaveTextContent(clipTail(MOCK_DICTATION_RAW));
      expect(screen.getByTestId("pill-result")).not.toHaveClass("text-pill-muted");
      expect(screen.getByRole("status")).toHaveTextContent("校对");
      expect(screen.getByText("正在润色…")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS);
      });
      // What was written stays there with what became of it, until the pill goes.
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.queryByTestId("pill-preview")).toBeNull();
      expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-result"));
      expect(screen.getByTestId("pill-result")).toHaveTextContent(clipTail(MOCK_DICTATION_TEXT));
      expect(screen.getByRole("status")).toHaveTextContent(
        `已写入 ${MOCK_DICTATION_TEXT.length} 字`,
      );
      // The pure mapping: no text yet → no caption; committed and current are joined per the CJK rule.
      expect(pillLiveCaption(undefined)).toBeUndefined();
      expect(pillLiveCaption({ committed: [], current: "", injected: 0 })).toBeUndefined();
      expect(
        pillLiveCaption({ committed: [], current: "", degraded: "x", injected: 0 }),
      ).toBeUndefined();
      expect(pillLiveCaption(last)).toEqual({
        committed,
        current: last.current,
        provisional: true,
      });
      // The words of a streaming model are the take's own text, not a preview.
      expect(pillLiveCaption({ ...last, streaming: true })).toEqual({
        committed,
        current: last.current,
      });
      // A preview that says where it comes from gets the tag naming that source.
      expect(pillLiveCaption({ ...last, source: "local" })).toEqual({
        committed,
        current: last.current,
        provisional: true,
        tag: "预览 本机",
      });
      expect(
        pillLiveCaption(
          { ...last, source: "stream", provider: "volcengine_speech" },
          { recognition: "builtin", locale: "en" },
        ),
      ).toEqual({
        committed,
        current: last.current,
        provisional: true,
        tag: "Preview: Doubao Speech",
      });
      expect(
        pillLiveCaption(
          { ...last, injected: 1, source: "cloud", provider: "builtin" },
          { recognition: "groq" },
        ),
      ).toEqual({
        injected: committed,
        committed: "",
        current: last.current,
        tag: "预览 内置服务",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the text that went in stays in the box of a take whose words the pill showed, for that take only, and a result card takes its place", async () => {
    const backend = new MockBackend({ history: [] });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    const step = (session: number, phase: DictationPhase) =>
      act(() => {
        backend.publish({ type: "dictation", session, kind: "dictation", phase });
      });
    const listening = (words: string): DictationPhase => ({
      phase: "listening",
      started_at: 1,
      ready: true,
      locked: false,
      ...(words.length === 0
        ? {}
        : {
            live: {
              committed: [],
              current: words,
              injected: 0,
              streaming: false,
              switched: false,
              source: "local" as const,
            },
          }),
    });
    const processing = (
      stage: "transcribing" | "refining" | "inserting",
      preview?: string,
    ): DictationPhase => ({
      phase: "processing",
      stage,
      started_at: 1,
      stage_started_at: 2,
      ...(preview === undefined ? {} : { preview }),
    });
    const done = (
      text: string,
      extra: Partial<Extract<DictationPhase, { phase: "done" }>> = {},
    ): DictationPhase => ({
      phase: "done",
      text,
      raw_text: text,
      chars: Array.from(text).length,
      via: "paste",
      refined: true,
      duration_ms: 1000,
      asr_ms: 10,
      mode: "whole_take",
      ...extra,
    });
    const box = () => screen.queryByTestId("pill-box");
    const result = () => screen.queryByTestId("pill-result")?.textContent;

    step(1, listening("今天天"));
    step(1, processing("transcribing", "今天天汽"));
    expect(screen.getByTestId("pill-preview")).toHaveTextContent("今天天汽");
    step(1, processing("refining", "今天天气很好"));
    expect(result()).toBe("今天天气很好");
    step(1, processing("inserting", "今天天气很好。"));
    expect(result()).toBe("今天天气很好。");
    step(1, done("今天天气很好。"));
    expect(box()).toContainElement(screen.getByTestId("pill-result"));
    expect(result()).toBe("今天天气很好。");
    expect(screen.getByRole("status")).toHaveTextContent("已写入 7 字");
    // The field never got it: the card has the text, and its buttons.
    step(1, done("今天天气很好。", { check: "not_written" }));
    expect(result()).toBeUndefined();
    expect(screen.getByTestId("pill-card-body")).toHaveTextContent("今天天气很好。");

    // The next take showed no words: the capsule alone says that its text went in.
    step(2, listening(""));
    expect(result()).toBeUndefined();
    step(2, processing("transcribing"));
    step(2, processing("refining"));
    step(2, done("第二句。"));
    expect(screen.getByRole("status")).toHaveTextContent("已写入 4 字");
    expect(box()).toBeNull();

    // Words that only came once the take was over count as well.
    step(3, listening(""));
    step(3, processing("transcribing"));
    step(3, processing("inserting", "第三句。"));
    step(3, done("第三句。"));
    expect(result()).toBe("第三句。");
    // A take that starts over it has a box of its own.
    step(4, listening("第"));
    expect(result()).toBeUndefined();
    expect(screen.getByTestId("pill-live-current")).toHaveTextContent("第");
  });

  it.each([
    { name: "the minimal look", style: { layout: "minimal" as const } },
    { name: "a pill set to show no text", style: { text: "off" as const } },
  ])("$name has no box for the text that went in", async ({ style }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { overlay_style: { ...defaultOverlayStyle(), ...style }, engines: KEPT },
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_758_600_000,
          },
        },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 3);
        await backend.invoke("dictation_stop");
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(backend.peek().dictation.phase).toMatchObject({ preview: MOCK_DICTATION_RAW });
      expect(screen.queryByTestId("pill-result")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.queryByTestId("pill-result")).toBeNull();
      expect(screen.queryByTestId("pill-box")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the pill names the service whose words it shows once, and another one that previews beside it: the built-in service, the realtime model's provider or this computer; there are no words when both switches hide a realtime model's (docs/dictation.md section 11.10)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const models = {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed" as const,
          path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
      };
      const realtime = (switches: { provider_preview?: boolean; local_preview?: boolean }) => ({
        providerKeys: [{ provider: "aliyun" as const, kind: "asr" as const }],
        models,
        settings: {
          engines: { ...defaultEngineSettings(), asr_provider: "aliyun" as const, ...switches },
        },
      });
      const cases = [
        {
          options: {
            builtIn: { asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true } },
            models,
          },
          // The same service recognises the whole take once more: these words are a preview.
          names: "麦克风·内置服务·预览",
          source: "cloud",
        },
        { options: realtime({}), names: "麦克风·百炼", source: "stream" },
        {
          options: realtime({ provider_preview: false }),
          names: "麦克风·百炼·预览 本机",
          source: "stream",
        },
        // The realtime model still recognises the take; the pill only shows no words.
        {
          options: realtime({ provider_preview: false, local_preview: false }),
          words: false,
          names: "麦克风·百炼",
          source: "stream",
        },
      ];
      const seen = [];
      for (const { options } of cases) {
        const backend = new MockBackend({ now: () => Date.now(), ...options });
        const view = renderApp({ path: "/overlay?state=live", backend });
        await screen.findByTestId("overlay-window");
        await act(async () => {
          await backend.invoke("dictation_start");
          await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2 + 10);
        });
        expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
        const { live_ready, live_source } = backend.peek().engines;
        seen.push({
          caption: screen.queryByTestId("pill-live") !== null,
          // What the take records, who recognises it, and who else writes the words so far.
          names: screen.getByTestId("pill-about").textContent,
          live_ready,
          live_source,
        });
        await act(async () => {
          await backend.invoke("dictation_cancel");
        });
        view.unmount();
      }
      expect(seen).toEqual(
        cases.map(({ words = true, names, source }) => ({
          caption: words,
          names,
          live_ready: true,
          live_source: source,
        })),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a hold_or_toggle short press locks the take and the pill shows the lock mark; live_inject draws pasted sentences fainter, finalizing keeps the preview next to 补齐最后一句…, and a cancel after pasting says the characters stay (docs/dictation.md §12–§13)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: {
          activation: "hold_or_toggle",
          hold_threshold_ms: 300,
          engines: { ...KEPT, output_mode: "live_inject" },
          overlay_style: { ...defaultOverlayStyle(), text: "line" },
        },
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_758_600_000,
          },
        },
      });
      expect(backend.peek().engines.effective_output_mode).toBe("live_inject");
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      // Short press: the take starts and locks; the pill swaps the icon for the lock mark.
      await act(async () => {
        await backend.invoke("hotkey_edge", { pressed: true });
      });
      expect(screen.queryByTestId("pill-lock")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        await backend.invoke("hotkey_edge", { pressed: false });
      });
      const pill = await screen.findByRole("status");
      expect(pill).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("pill-lock")).toHaveAttribute(
        "aria-label",
        "已锁定 · 再按一次结束",
      );
      // The first endpoint commits a sentence and live_inject pastes it: the caption shows it in
      // the fainter tone, the lock stays.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length + 10,
        );
      });
      const committed = MOCK_LIVE_SCRIPT.at(-1)?.committed[0]?.text;
      const current = MOCK_LIVE_SCRIPT.at(-1)?.current;
      if (committed === undefined || current === undefined) throw new Error("script");
      const phase = backend.peek().dictation.phase;
      expect(phase.phase === "listening" && phase.live?.injected).toBe(1);
      // 41 characters: the pasted part is the first to lose its head to the 40-char clip.
      expect(screen.getByTestId("pill-live")).toHaveAttribute("data-clipped", "true");
      expect(screen.getByTestId("pill-live-injected")).toHaveTextContent(
        new RegExp(`^…${committed.slice(1)}$`),
      );
      expect(screen.getByTestId("pill-live-injected")).toHaveAttribute("title", "已输入到当前窗口");
      expect(screen.getByTestId("pill-live-committed")).toBeEmptyDOMElement();
      expect(screen.getByTestId("pill-live-current")).toHaveTextContent(current);
      expect(screen.getByTestId("pill-lock")).toBeInTheDocument();
      // The next press ends the locked take: finalizing shows the stage next to the preview.
      await act(async () => {
        await backend.invoke("hotkey_edge", { pressed: true });
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByRole("status")).toHaveTextContent("补齐最后一句…");
      expect(screen.getByTestId("pill-preview")).toBeInTheDocument();
      expect(screen.queryByTestId("pill-lock")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_FINALIZE_MS * 2);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.getByRole("status")).not.toHaveTextContent("补齐最后一句…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      // A cancel after the first paste keeps what was pasted and says so.
      await act(async () => {
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4 + 10);
        await backend.invoke("dictation_cancel");
      });
      const n = Array.from(joinLiveText([committed])).length;
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "cancel-armed");
      expect(screen.getByRole("status")).toHaveTextContent(`已取消，已写入的 ${n} 字保留`);
      // The mapping: pasted sentences split off the committed text; none pasted → no key.
      const live = MOCK_LIVE_SCRIPT.at(-1);
      if (!live) throw new Error("script");
      expect(pillLiveCaption({ ...live, injected: 1 })).toEqual({
        injected: committed,
        committed: "",
        current: live.current,
      });
      expect(pillLiveCaption({ ...live, injected: 0 })).toEqual({
        committed,
        current: live.current,
        provisional: true,
      });
      // A locked take without a live preview still shows the lock (no streaming model needed).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
        await backend.invoke("hotkey_edge", { pressed: true });
        await backend.invoke("hotkey_edge", { pressed: false });
      });
      expect(screen.getByTestId("pill-lock")).toBeInTheDocument();
      expect(screen.queryByTestId("pill-live")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the listening pill says what happens to the rest of the text: another window in front under 边说边输入, the live session of a streaming take stopping; a whole take's preview says nothing (docs/dictation.md §12, §14.3)", async () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: once a sentence found another window
    // in front, or the session writing a streaming take's text failed, the pill went on as if the
    // text still arrived (`LiveText.switched` / `streaming`, engine.rs
    // `regression_live_inject_stops_pasting_after_a_window_switch_and_copies_the_rest`).
    expect(pillLiveNotice(undefined)).toBeUndefined();
    const base = { committed: [], current: "你好", injected: 0, streaming: false, switched: false };
    expect(pillLiveNotice(base)).toBeUndefined();
    expect(pillLiveNotice({ ...base, degraded: "tap overrun" })).toBeUndefined();
    expect(pillLiveNotice({ ...base, degraded: "tap overrun", streaming: true })).toBe(
      "overlay.live.streamDegradedNotice",
    );
    expect(pillLiveNotice({ ...base, streaming: true, switched: true })).toBe(
      "overlay.live.switchedNotice",
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const streamingModel = {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed" as const,
          path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
      };
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: {
          engines: {
            ...defaultEngineSettings(),
            output_mode: "live_inject",
            refine_enabled: false,
          },
        },
        models: streamingModel,
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2 + 10);
      });
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
      // Another window comes to the front before the first sentence is typed.
      act(() => {
        backend.simulateWindowSwitch(true);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_LIVE_STEP_MS * 2);
      });
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
        "窗口已切换，余下的文字录音结束后复制",
      );
      await act(async () => {
        await backend.invoke("dictation_cancel");
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      backend.simulateWindowSwitch(false);
      // 边说边识别 whose live session fails: the rest comes after the release.
      await act(async () => {
        await backend.invoke("settings_set_engines", {
          engines: { ...backend.peek().settings.engines, output_mode: "streaming_final" },
        });
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2 + 10);
      });
      act(() => {
        backend.simulateLiveDegraded("live tap overrun");
      });
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
        "实时识别中断，录音结束后补齐其余文字",
      );
      await act(async () => {
        await backend.invoke("dictation_cancel");
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      // A whole take's preview that stops: the final text is unaffected, the pill says nothing.
      await act(async () => {
        await backend.invoke("settings_set_engines", {
          engines: { ...backend.peek().settings.engines, output_mode: "whole_take" },
        });
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2 + 10);
      });
      act(() => {
        backend.simulateLiveDegraded("live tap overrun");
      });
      expect(screen.getByTestId("pill-live")).toBeInTheDocument();
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the live pill names the scene the take runs under next to the mode tag while listening and processing; a take without a scene shows no tag (docs/dictation.md section 18.6)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { engines: KEPT },
        scenes: [
          {
            id: "00000000-0000-4000-a000-000000000001",
            name: "聊天",
            enabled: true,
            match: { apps: ["slack"], title_contains: [] },
            overrides: { refine_enabled: false },
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        ],
        foregroundApp: { id: "Slack.exe", name: "Slack", title: "#dev" },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      const listening = await screen.findByRole("status");
      expect(listening).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("pill-scene")).toHaveTextContent("聊天");
      expect(screen.getByTestId("pill-scene")).toHaveAttribute("title", "场景：聊天");
      expect(screen.getByTestId("pill-about").textContent).toMatch(/内置服务·聊天/);
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByTestId("pill-scene")).toHaveTextContent("聊天");
      // The scene switched refine off: straight from recognition to the inserted pill, no LLM.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.queryByTestId("pill-scene")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");

      // Another app: the take has a context but no scene, so no tag.
      backend.setForegroundApp({ id: "code", name: "Code" });
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      expect(await screen.findByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.queryByTestId("pill-scene")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a voice edit leads the live pill with its tag and says rewriting and replaced once pasted and localises a refusal and a matching scene never tags an edit (section 19)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { engines: KEPT },
        scenes: [
          {
            id: "00000000-0000-4000-a000-000000000001",
            name: "聊天",
            enabled: true,
            match: { apps: ["slack"], title_contains: [] },
            overrides: { refine_enabled: false },
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        ],
        foregroundApp: { id: "Slack.exe", name: "Slack", title: "#dev" },
      });
      backend.setSelection("大家好，会议改到周四十点哈");
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const editEdge = async (pressed: boolean) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed, source: "hotkey", purpose: "edit" });
        });
      };
      const hue = () => screen.getByRole("status").style.getPropertyValue("--pill-hue");
      await editEdge(true);
      expect(await screen.findByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("编辑");
      expect(hue()).toBe("var(--fn-ask)");
      expect(screen.queryByTestId("pill-scene")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_COPY_MS + MOCK_MIC_READY_MS);
      });
      await editEdge(false);
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByRole("status")).toHaveTextContent("正在识别…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByRole("status")).toHaveTextContent("正在改写…");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("编辑");
      // The service writes the edit itself: the pill keeps the colour the take began with.
      expect(screen.getByRole("status")).toHaveAttribute("data-tone", "take");
      expect(hue()).toBe("var(--fn-ask)");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_REFINE_MS + MOCK_FINALIZE_MS);
      });
      const done = screen.getByRole("status");
      expect(done).toHaveAttribute("data-state", "inserted");
      expect(done).toHaveTextContent(`已替换 ${Array.from(MOCK_EDIT_TEXT).length} 字`);
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("编辑");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_DWELL_MS);
      });
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      // Nothing selected: the pill says why, still as an edit.
      backend.setSelection(null);
      await editEdge(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_COPY_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      expect(screen.getByRole("status")).toHaveTextContent("未写入 · 没有选中文本");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("编辑");
      await editEdge(false);
      // A dictation afterwards carries no tag.
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      expect(await screen.findByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.queryByTestId("pill-tag")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a home take leads the live pill with its tag, says it hands the command to Home Assistant, and ends in the answer card with ×; a failed request and no Home Assistant say why (section 36)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { home: { url: "http://192.168.1.20:8123" } },
        home: { tokenSaved: true },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const homeEdge = async (pressed: boolean) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed, source: "hotkey", purpose: "home" });
        });
      };
      await homeEdge(true);
      expect(await screen.findByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("家居");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 500);
      });
      await homeEdge(false);
      expect(screen.getByRole("status")).toHaveTextContent("正在识别…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      expect(screen.getByRole("status")).toHaveTextContent("正在交给 Home Assistant…");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("家居");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_HOME_MS);
      });
      const card = screen.getByRole("status");
      expect(card).toHaveAttribute("data-state", "inserted");
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("家居");
      expect(screen.getByTestId("pill-answer-command")).toHaveTextContent(MOCK_HOME_RAW);
      expect(screen.getByTestId("pill-answer-line")).toHaveTextContent(
        "已打开客厅的灯 · 成功：客厅、吸顶灯",
      );
      // Nothing was typed: no paste readout, no buttons but 关闭, which closes the card.
      expect(card).not.toHaveTextContent("粘贴");
      expect(
        within(card)
          .getAllByRole("button")
          .map((b) => b.getAttribute("aria-label")),
      ).toEqual(["关闭"]);
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
      await user.click(within(card).getByRole("button", { name: "关闭" }));
      await waitFor(() => {
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      });
      // Home Assistant did not handle it: the error style.
      backend.setHome({
        answer: {
          kind: { type: "error", code: "no_valid_targets" },
          speech: "抱歉，没有找到叫书房灯的设备",
          success: [],
          failed: [],
          continue_conversation: false,
        },
      });
      await homeEdge(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 500);
      });
      await homeEdge(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_HOME_MS);
      });
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      expect(screen.getByTestId("pill-answer-line")).toHaveTextContent(
        "抱歉，没有找到叫书房灯的设备",
      );
      // The request failed: the reason alone (nothing was to be inserted), with 关闭.
      backend.setHome({ answer: { failure: "unreachable", detail: "connection refused" } });
      await homeEdge(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 500);
      });
      await homeEdge(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_HOME_MS);
      });
      const failed = screen.getByRole("status");
      expect(failed).toHaveAttribute("data-state", "error");
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent(
        "连不上 Home Assistant：connection refused",
      );
      expect(failed).not.toHaveTextContent("未写入");
      expect(within(failed).getByRole("button", { name: "关闭" })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_FAILED_DWELL_MS);
      });
      // No Home Assistant: refused at the press, the pill says where to set one up.
      await act(async () => {
        await backend.invoke("settings_set_home", { url: null, pipeline: null, token: null });
      });
      await homeEdge(true);
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      expect(screen.getByTestId("pill-error-text")).toHaveTextContent(
        "没有设置 Home Assistant：请在设置的「智能家居」中填写地址和令牌",
      );
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("家居");
      await homeEdge(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a home take's command with Home Assistant names the step next to the words that were recognised, and nothing but the step without them", async () => {
    const backend = new MockBackend();
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    const commanding = (preview?: string) =>
      act(() => {
        backend.publish({
          type: "dictation",
          session: 4,
          kind: "home",
          phase: {
            phase: "processing",
            stage: "commanding",
            started_at: 1,
            stage_started_at: 2,
            ...(preview === undefined ? {} : { preview }),
          },
        });
      });
    commanding("打开客厅等");
    const pill = await screen.findByRole("status");
    // The command goes out as it was recognised: it is no preview any more.
    expect(screen.getByTestId("pill-result")).toHaveTextContent("打开客厅等");
    expect(pill).toHaveTextContent("正在交给 Home Assistant…");
    commanding();
    expect(screen.queryByTestId("pill-result")).toBeNull();
    expect(screen.queryByTestId("pill-preview")).toBeNull();
    // Where the audio went is over by now, so the row says the step alone.
    expect(screen.getByRole("status")).toHaveTextContent("正在交给 Home Assistant…");
    expect(screen.getByRole("status")).not.toHaveTextContent("内置服务");
  });

  it("the overlay's mapping of a home take: the answer card's state by the error rule, and its card kinds", () => {
    const answered = (answer: Partial<HomeAnswer>): DictationPhase => ({
      phase: "answered",
      text: "x",
      raw_text: "x",
      duration_ms: 1,
      asr_ms: 1,
      answer: {
        kind: { type: "action_done" },
        success: [],
        failed: [],
        continue_conversation: false,
        ...answer,
      },
    });
    const lamp = { name: "灯", kind: "entity" };
    expect(pillStateFor(answered({}))).toBe("inserted");
    expect(pillStateFor(answered({ kind: { type: "error", code: "" } }))).toBe("error");
    expect(pillStateFor(answered({ failed: [lamp] }))).toBe("error");
    expect(pillStateFor(answered({ failed: [lamp], success: [lamp] }))).toBe("inserted");
    const status = (phase: DictationPhase): DictationStatus => ({
      session: 1,
      phase,
      kind: "home",
    });
    expect(resultCardFor(status(answered({})))).toBe("answer");
    expect(resultCardFor(status({ phase: "failed", code: "home", message: "home: x" }))).toBe(
      "home_failed",
    );
    expect(
      resultCardFor(status({ phase: "failed", code: "home_unavailable", message: "home: x" })),
    ).toBeUndefined();
    expect(resultCardText(answered({}))).toBeUndefined();
  });
});

describe("Overlay translation and question (docs/dictation.md §39)", () => {
  /** A take of `purpose`, started and ended with its command, to the end of its run. */
  async function run(backend: MockBackend, purpose: "translate" | "ask") {
    const press = async () => {
      await act(async () => {
        await backend.invoke("hotkey_edge", { pressed: true, source: "cli", purpose });
      });
    };
    await press();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_COPY_MS + MOCK_MIC_READY_MS);
    });
    const tag = screen.getByTestId("pill-tag").textContent;
    await press();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        backend.peek().settings.extra_recording_ms + MOCK_ASR_MS + MOCK_REFINE_MS,
      );
      await vi.advanceTimersByTimeAsync(MOCK_FINALIZE_MS);
    });
    return tag;
  }

  it("the answer stays on the card: 粘贴 puts it into the window in front, 复制 copies it, × closes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({ now: () => Date.now() });
      backend.setAskReply({ text: "十点。" });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      expect(await run(backend, "ask")).toBe("AI 助手");
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent("十点。");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
      });
      await user.click(screen.getByRole("button", { name: "复制" }));
      expect(await screen.findByTestId("pill-feedback")).toHaveTextContent("已复制");
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      expect(backend.overlayPastes).toEqual(["十点。"]);
      await waitFor(() => {
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      });
      // Only the beginning of an answer came: the card says so.
      backend.setAskReply({ text: "十", truncated: true });
      await run(backend, "ask");
      expect(screen.getByRole("status")).toHaveTextContent("回答超出长度上限，未完整显示");
      await user.click(screen.getByRole("button", { name: "关闭" }));
      expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a rewrite of the selection that nobody asked for waits on the card: 替换原文 puts it in, × leaves the text as it is", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({ now: () => Date.now() });
      backend.setSelection("会议改到周四十点");
      backend.setAskReply({ text: "会议改至周四十点。", replace: true, unasked: true });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      expect(await run(backend, "ask")).toBe("AI 助手");
      const card = screen.getByRole("status");
      expect(card).toHaveAttribute("data-state", "inserted");
      expect(card).toHaveTextContent("已改写，未替换原文");
      expect(card).not.toHaveTextContent("已回答");
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent("会议改至周四十点。");
      expect(screen.queryByRole("button", { name: "粘贴" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "替换原文" }));
      expect(backend.overlayPastes).toEqual(["会议改至周四十点。"]);
      await waitFor(() => {
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      });
      await run(backend, "ask");
      await user.click(screen.getByRole("button", { name: "关闭" }));
      expect(backend.overlayPastes).toHaveLength(1);
      expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
      // Nothing selected, nothing to replace: a plain answer.
      backend.setSelection(null);
      await run(backend, "ask");
      expect(screen.getByRole("status")).toHaveTextContent("已回答");
      expect(screen.getByRole("button", { name: "粘贴" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: with the pill off the page paints the answer alone, so nothing of a take is seen as the window comes and goes", async () => {
    // The shell shows the window for the answer and hides it a frame after the next take began: the
    // page still had the pill of the step before in it, and the recording pill of the next take.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { overlay: "off" } });
      backend.setAskReply({ text: "十点。" });
      renderApp({ path: "/overlay?state=live", backend });
      const seen: string[] = [];
      const look = () => {
        const root = screen.getByTestId("overlay-window");
        const now = `${backend.peek().dictation.phase.phase}: ${root.dataset.state === "blank" ? "blank" : "pill"}`;
        if (seen.at(-1) !== now) seen.push(now);
      };
      await screen.findByTestId("overlay-window");
      const press = async () => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed: true, source: "cli", purpose: "ask" });
        });
        look();
      };
      await press();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_COPY_MS + MOCK_MIC_READY_MS);
      });
      await press();
      while (backend.peek().dictation.phase.phase !== "replied") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });
        look();
      }
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent("十点。");
      // The next take begins over the answer.
      await press();
      expect(seen).toEqual([
        "listening: blank",
        "processing: blank",
        "replied: pill",
        "listening: blank",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: with the pill off a translation or a question that failed says so in one line, without a card, and a dictation says nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { overlay: "off" } });
      renderApp({ path: "/overlay?state=live", backend });
      const page = await screen.findByTestId("overlay-window");
      const fail = async (
        purpose: "dictation" | "translate" | "ask",
        code: "translate" | "refine" | "no_speech",
        text?: string,
      ) => {
        await act(async () => {
          await backend.invoke("hotkey_edge", { pressed: true, source: "cli", purpose });
          await vi.advanceTimersByTimeAsync(MOCK_COPY_MS + MOCK_MIC_READY_MS);
        });
        expect(page).toHaveAttribute("data-state", "blank");
        act(() => {
          backend.simulateDictationFailed(`${code}: 503`, text, code);
        });
      };
      for (const [purpose, code, text, says] of [
        ["translate", "translate", "几点开会", "翻译失败："],
        ["ask", "refine", "几点开会", "未能完成："],
        ["ask", "no_speech", undefined, "没有听到声音"],
      ] as const) {
        await fail(purpose, code, text);
        const line = screen.getByRole("status");
        expect(line).toHaveAttribute("data-state", "error");
        expect(screen.getByTestId("pill-error-text")).toHaveTextContent(says);
        // It goes by itself: nothing to press, no text to read on.
        expect(within(line).queryAllByRole("button")).toEqual([]);
        expect(within(line).queryByTestId("pill-card-text")).toBeNull();
        expect(within(line).queryByTestId("pill-box")).toBeNull();
      }
      await fail("dictation", "refine", "几点开会");
      expect(page).toHaveAttribute("data-state", "blank");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an answer in the selection's place is a replacement; a translation that failed keeps what was said", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { engines: KEPT } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      backend.setSelection("会议改到周四");
      backend.setAskReply({ text: "周四开会", replace: true });
      await run(backend, "ask");
      expect(screen.getByRole("status")).toHaveTextContent("已替换 4 字");
      backend.simulateRefineFailure("rate_limited");
      expect(await run(backend, "translate")).toBe("翻译");
      const failed = screen.getByRole("status");
      expect(failed).toHaveAttribute("data-state", "error");
      // The reason alone: "not inserted" would say it twice.
      expect(screen.getByTestId("pill-card-text").textContent).toMatch(/^翻译失败：/);
      expect(screen.getByRole("button", { name: "粘贴" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Overlay · the translation of the selected text (docs/dictation.md §39.11)", () => {
  const SETTINGS = { solo_key: "right_alt", translate_selection_combo: "period" } as const;
  async function open(options: ConstructorParameters<typeof MockBackend>[0] = {}) {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const backend = new MockBackend({ now: () => Date.now(), settings: SETTINGS, ...options });
    backend.setSelection("会议改到周四十点");
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    const press = async (ms: number) => {
      await act(async () => {
        await backend.invoke("hotkey_edge", {
          pressed: true,
          source: "cli",
          purpose: "translate_selection",
        });
      });
      const during = screen.queryByRole("status")?.getAttribute("data-state");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      return during;
    };
    return { user, backend, press, translate: () => press(MOCK_COPY_MS + MOCK_REFINE_MS) };
  }
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the text, its translation and the language, and waits there: 替换原文 puts it in, 复制 copies it, × leaves the text as it is", async () => {
    const { user, backend, translate } = await open();
    expect(await translate()).toBe("processing");
    const card = screen.getByRole("status");
    expect(card).toHaveAttribute("data-state", "inserted");
    expect(card).toHaveTextContent("已翻译，未替换原文");
    expect(card).not.toHaveTextContent(/已回答|已改写/);
    expect(card).toHaveTextContent("会议改到周四十点");
    expect(card).toHaveTextContent("译为 English");
    const { phase } = backend.peek().dictation;
    if (phase.phase !== "replied") throw new Error(phase.phase);
    expect(screen.getByTestId("pill-card-text")).toHaveTextContent(phase.text);
    // The keys that made it replace the text as well.
    expect(card).toHaveTextContent("再按 右 Alt + 句号 替换原文");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(await screen.findByTestId("pill-feedback")).toHaveTextContent("已复制");
    await user.click(screen.getByRole("button", { name: "替换原文" }));
    expect(backend.overlayPastes).toEqual([phase.text]);
    await waitFor(() => {
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
    });
    await translate();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(backend.overlayPastes).toHaveLength(1);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
  });

  // 0.4.0, Windows 2026-12-26: the translation from 15:13 was still covering Settings after 复制.
  it("regression: copying a selection translation confirms briefly then closes both the card and pill, only on success", async () => {
    const { user, backend, translate } = await open();
    await translate();
    const { phase } = backend.peek().dictation;
    if (phase.phase !== "replied") throw new Error(phase.phase);
    vi.spyOn(backend, "overlayCopy").mockRejectedValueOnce(new Error("clipboard busy"));
    const copy = () => user.click(screen.getByRole("button", { name: "复制" }));
    await copy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByTestId("pill-feedback")).toHaveTextContent("复制失败");
    expect(screen.getByTestId("pill-card-text")).toHaveTextContent(phase.text);
    await copy();
    expect(backend.overlayCopies).toEqual([phase.text]);
    expect(screen.getByTestId("pill-feedback")).toHaveTextContent("已复制");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
    expect(screen.queryByTestId("pill-card-text")).toBeNull();
    expect(backend.overlayPastes).toHaveLength(0);
  });

  it("regression: a late copy from a translated selection leaves the next result open", async () => {
    const { user, backend, translate } = await open();
    await translate();
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((finish) => {
      resolve = finish;
    });
    vi.spyOn(backend, "overlayCopy").mockReturnValueOnce(promise);
    await user.click(screen.getByRole("button", { name: "复制" }));
    await user.click(screen.getByRole("button", { name: "关闭" }));
    backend.setSelection("明天开会");
    await translate();
    await act(async () => {
      resolve();
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("明天开会");
    expect(screen.queryByTestId("pill-feedback")).toBeNull();
  });

  // The clipboard write from a closed card may finish after a successful copy on the next card.
  it("regression: an old clipboard response cannot cancel the next translation's dismissal", async () => {
    const { user, backend, translate } = await open();
    await translate();
    let finish: () => void = () => undefined;
    vi.spyOn(backend, "overlayCopy").mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await user.click(screen.getByRole("button", { name: "复制" }));
    await user.click(screen.getByRole("button", { name: "关闭" }));
    backend.setSelection("明天开会");
    await translate();
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(screen.getByTestId("pill-feedback")).toHaveTextContent("已复制");
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
  });

  it("the same keys once more replace the text, and the pill says how much", async () => {
    const { press, translate } = await open({ settings: { ...SETTINGS, engines: KEPT } });
    await translate();
    await press(MOCK_COPY_MS + MOCK_FINALIZE_MS);
    expect(screen.getByRole("status")).toHaveTextContent(/已替换 \d+ 字/);
  });

  it("a translation shows as it was written, without reading marks into it; one cut short says so and cannot replace the text", async () => {
    const { backend } = await open();
    const replied = (truncated: boolean) => {
      act(() => {
        backend.publish({
          type: "dictation",
          session: 7,
          kind: "translate_selection",
          phase: {
            phase: "replied",
            question: "**重要**：见 [文档](https://example.com)",
            text: "**Important**: see [the docs](https://example.com)",
            truncated,
            replacement: !truncated,
            language: "en",
          },
        });
      });
      return screen.getByRole("status");
    };
    replied(false);
    const text = screen.getByTestId("pill-card-text");
    expect(text).toHaveTextContent("**Important**: see [the docs](https://example.com)");
    expect(within(text).queryByRole("link")).toBeNull();
    const cut = replied(true);
    expect(cut).toHaveTextContent("译文超出长度上限，未完整显示");
    expect(cut).not.toHaveTextContent("再按");
    expect(screen.queryByRole("button", { name: "替换原文" })).toBeNull();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
  });

  it("with the pill off the translation is shown all the same, and why there is none in one line", async () => {
    const { backend, press, translate } = await open({
      settings: { ...SETTINGS, overlay: "off" },
    });
    expect(await translate()).toBeUndefined();
    expect(screen.getByTestId("pill-card-text")).toBeInTheDocument();
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    backend.setSelection(null);
    await press(MOCK_COPY_MS);
    const line = screen.getByRole("status");
    expect(line).toHaveAttribute("data-state", "error");
    expect(screen.getByTestId("pill-error-text")).toHaveTextContent("没有选中文本");
    expect(within(line).queryAllByRole("button")).toEqual([]);
  });
});

describe("Overlay · the pill's look (docs/dictation.md §39.6)", () => {
  const live = async (options: ConstructorParameters<typeof MockBackend>[0] = {}) => {
    const backend = new MockBackend({ now: () => Date.now(), ...options });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    return backend;
  };
  const start = async (backend: MockBackend, purpose: "dictation" | "translate" = "dictation") => {
    await act(async () => {
      await backend.invoke("hotkey_edge", { pressed: true, source: "cli", purpose });
    });
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
  };

  it("draws the take in the chosen form, size and colours, on the ground chosen for it", async () => {
    const backend = await live({
      settings: {
        theme: "glass",
        overlay_style: {
          ...defaultOverlayStyle(),
          layout: "panel",
          size: "large",
          wave: "echo",
          surface: "dark",
        },
      },
    });
    await start(backend);
    const pill = screen.getByRole("status");
    expect(pill).toHaveAttribute("data-layout", "panel");
    expect(pill).toHaveAttribute("data-size", "large");
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-theme", "glass_dark");
    await waitFor(() => {
      expect(screen.getByTestId("level-wave")).toHaveAttribute("data-wave", "echo");
    });
    expect(screen.getByTestId("level-wave")).toHaveAttribute("data-active");
    // A change in the settings reaches the pill that is on screen.
    await act(async () => {
      await backend.invoke("settings_set_overlay_style", {
        style: { ...defaultOverlayStyle(), layout: "minimal" },
      });
    });
    expect(screen.getByRole("status")).toHaveAttribute("data-layout", "minimal");
    expect(screen.queryByTestId("pill-box")).toBeNull();
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-theme", "glass");
  });

  it("the waveform goes on into the line while it is recognised and into the check mark of the result, in one capsule", async () => {
    const backend = await live({
      settings: {
        overlay_style: { ...defaultOverlayStyle(), wave: "liuli", surface: "ink" },
        engines: KEPT,
      },
    });
    await start(backend);
    const capsule = screen.getByTestId("pill-capsule");
    expect(screen.getByTestId("pill-wave")).not.toHaveAttribute("data-phase");
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    await waitFor(() => {
      expect(screen.getByTestId("pill-wave")).toHaveAttribute("data-phase", "working");
    });
    expect(screen.getByTestId("pill-wave")).toHaveAttribute("data-wave", "liuli");
    expect(screen.getByTestId("pill-capsule")).toBe(capsule);
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "inserted");
    });
    expect(screen.getByTestId("pill-wave")).toHaveAttribute("data-phase", "done");
    expect(screen.getByTestId("pill-check")).toBeInTheDocument();
    expect(screen.getByTestId("pill-capsule")).toBe(capsule);
    expect(capsule).toHaveClass("pill-ink");
  });

  // The capsule's own meter opened the microphone for a moment after a take of the computer's sound,
  // and it said that it waits for the microphone, which such a take does not use.
  it("regression: a take of system audio alone draws its own levels and has nothing to do with the microphone", async () => {
    const backend = new MockBackend({
      now: () => Date.now(),
      settings: { recording: { ...defaultRecordingSettings(), source: "system" } },
    });
    const microphone = vi.spyOn(backend, "meter");
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    await start(backend);
    expect(backend.peek().dictation.source).toBe("system");
    expect(screen.getByTestId("pill-waiting")).toHaveTextContent("正在准备系统音频");
    await waitFor(() => {
      expect(screen.getByTestId("level-wave")).toHaveAttribute("data-active");
    });
    expect(backend.activeMeters()).toBe(1);
    expect(microphone).not.toHaveBeenCalled();
    await act(async () => {
      await backend.invoke("dictation_cancel");
    });
    await waitFor(() => {
      expect(backend.activeMeters()).toBe(0);
    });
  });

  it("a new install and an older settings file have the capsule with a box over it", async () => {
    const backend = await live();
    expect(backend.peek().settings.overlay_style).toBeUndefined();
    // The window that waits has room for the box; with the capsule alone it needs none.
    expect(backend.overlayResizes).toEqual([280]);
    await start(backend);
    expect(screen.getByRole("status")).toHaveAttribute("data-layout", "split");
    expect(screen.getByTestId("pill-box")).toBeInTheDocument();
    expect(backend.overlayAreas).toHaveLength(2);
  });

  it("the capsule's ✓ ends the take and its × gives it up", async () => {
    const user = userEvent.setup();
    const backend = await live();
    await start(backend);
    await user.click(screen.getByRole("button", { name: "结束录音" }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
    });
    await user.click(screen.getByRole("button", { name: "取消（Esc）" }));
    expect(backend.peek().dictation.phase.phase).toBe("cancelled");
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "cancel-armed");
  });

  it("a translation says the language it goes into, and a press takes the next one of the list while it records", async () => {
    const user = userEvent.setup();
    const backend = await live({
      settings: { translate_targets: ["en", "ja"], translate_target: "en" },
    });
    await start(backend, "translate");
    const language = screen.getByRole("button", { name: "译为 English" });
    expect(language).toHaveAttribute("title", "点击改为 日本語");
    await user.click(language);
    await waitFor(() => {
      expect(backend.peek().settings.translate_target).toBe("ja");
    });
    expect(screen.getByRole("button", { name: "译为 日本語" })).toBeInTheDocument();
    expect(backend.peek().dictation.phase.phase).toBe("listening");
  });

  it("the first takes a single press started say how to end them: five on this computer, and none that is held", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = await live({
        settings: { activation: "toggle", solo_key: "right_alt" },
      });
      const take = async () => {
        await start(backend);
        const hint = screen.queryByTestId("pill-key-hint")?.textContent;
        await act(async () => {
          await backend.invoke("dictation_cancel");
          await vi.advanceTimersByTimeAsync(5000);
        });
        return hint;
      };
      const said = [];
      for (let i = 0; i < 7; i += 1) said.push(await take());
      expect(said.map((hint) => hint !== undefined)).toEqual([
        true,
        true,
        true,
        true,
        true,
        false,
        false,
      ]);
      expect(said[0]).toMatch(/再按右 Alt结束.*Esc取消/);
      // Counted once a take, and kept: after a restart there is none left to say.
      expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBe("6");
      window.localStorage.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a take that is held to talk says nothing of a second press", async () => {
    const backend = await live({ settings: { activation: "hold" } });
    await start(backend);
    expect(screen.queryByTestId("pill-key-hint")).toBeNull();
    expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBeNull();
  });

  it("says where the text goes by the application's name, and what a question is about", () => {
    const { t } = createTranslator("zh-CN");
    const status = (extra: Partial<DictationStatus>): DictationStatus => ({
      session: 1,
      phase: { phase: "idle" },
      kind: "dictation",
      ...extra,
    });
    const context = { app: { id: "word.exe", name: "Word" } };
    const pasted = (extra: Partial<DictationStatus>) => takeTarget(status(extra), "paste", t);
    expect(pasted({ context })).toBe("写入 Word");
    expect(pasted({ context: { app: { id: "word.exe", name: "" } } })).toBe("写入 word.exe");
    expect(pasted({ context, kind: "home" })).toBeUndefined();
    expect(pasted({ context, kind: "ask" })).toBeUndefined();
    expect(pasted({ context, kind: "ask", has_selection: true })).toBe("可修改或询问选中的文字");
    expect(pasted({})).toBeUndefined();
    // Nothing is pasted: the text only goes to the clipboard, whatever is in front.
    expect(pasted({ context, retake: true })).toBe("复制到剪贴板");
    const copied = (extra: Partial<DictationStatus>) =>
      takeTarget(status(extra), "clipboard_only", t);
    expect(copied({ context })).toBe("复制到剪贴板");
    expect(copied({ context, kind: "home" })).toBeUndefined();
    expect(copied({ context, kind: "ask", has_selection: true })).toBe("可修改或询问选中的文字");
    expect(pillKindFor(status({ remote: "Pixel 8" }))).toBe("phone");
    expect(pillKindFor(status({ kind: "ask" }))).toBe("ask");
    // One language, or one that is no longer in the list: nothing to change to, or the first.
    expect(takeLanguage({ translate_target: "en", translate_targets: ["en"] }, t).next).toBe(
      undefined,
    );
    expect(takeLanguage({ translate_target: "fr", translate_targets: ["en", "ja"] }, t).next).toBe(
      "en",
    );
  });
});

describe("Overlay · what the pill says is what happens", () => {
  const live = async (options: ConstructorParameters<typeof MockBackend>[0] = {}) => {
    const backend = new MockBackend({ now: () => Date.now(), ...options });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    return backend;
  };
  const press = async (
    backend: MockBackend,
    purpose: "dictation" | "edit" | "translate" | "ask" | "translate_selection" = "dictation",
  ) => {
    await act(async () => {
      await backend.invoke("hotkey_edge", { pressed: true, source: "cli", purpose });
    });
  };
  const WORD = { id: "word.exe", name: "Word", title: "" };

  // 插入方式 was 仅复制到剪贴板 and the pill said 写入 Word all the same.
  it.each(["split", "panel"] as const)(
    "regression: a text that is only copied is not said to go into the application in front (%s)",
    async (layout) => {
      const backend = await live({
        foregroundApp: WORD,
        settings: {
          engines: { ...defaultEngineSettings(), inject: "clipboard_only" },
          overlay_style: { ...defaultOverlayStyle(), layout },
        },
      });
      await press(backend);
      const pill = screen.getByRole("status");
      expect(pill).toHaveAttribute("data-state", "listening");
      expect(pill).toHaveTextContent("复制到剪贴板");
      expect(pill).not.toHaveTextContent(/写入|Word/);
    },
  );

  // A pure Wayland session gives the shell no global Esc, and the pill named the key all the same.
  it("regression: Esc is named only where it cancels", async () => {
    const backend = await live({ settings: { activation: "toggle", solo_key: "right_alt" } });
    await press(backend);
    expect(screen.getByRole("button", { name: "取消（Esc）" })).toBeInTheDocument();
    expect(screen.getByTestId("pill-key-hint")).toHaveTextContent("Esc");
    act(() => {
      backend.publish({ type: "hotkey", ...backend.peek().hotkey, cancel_key_active: false });
    });
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
    expect(screen.getByTestId("pill-key-hint")).toHaveTextContent(/再按右 Alt结束/);
    expect(screen.getByRole("status")).not.toHaveTextContent("Esc");
    window.localStorage.clear();
  });

  // Five takes with the pill off used the five hints up, though nobody had seen one of them.
  it("regression: a take counts for the hint of the second press only when the pill showed it", async () => {
    const backend = await live({
      settings: { activation: "toggle", solo_key: "right_alt", overlay: "off" },
    });
    const take = async () => {
      await press(backend);
      const hint = screen.queryByTestId("pill-key-hint");
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      return hint !== null;
    };
    for (let i = 0; i < 6; i += 1) expect(await take()).toBe(false);
    expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBeNull();
    await act(async () => {
      await backend.invoke("settings_set_overlay", { placement: "bottom" });
    });
    expect(await take()).toBe(true);
    expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBe("1");
    window.localStorage.clear();
  });

  // A press that is a shortcut of another application is a take for a moment. The shell takes the
  // window away, 80 ms after the page had its status: what stood on the pill turned into a recording
  // first, and five such presses used the hint up.
  it("regression: a press that has not said what it is for paints no recording over the card on screen, and is no take for the hint", async () => {
    const backend = await live({ settings: { activation: "toggle", solo_key: "right_alt" } });
    const page = screen.getByTestId("overlay-window");
    act(() => {
      backend.simulateDictationFailed("粘贴超时", "kept text");
    });
    expect(screen.getByRole("status")).toHaveTextContent("粘贴超时");
    const session = backend.peek().dictation.session + 1;
    const listening = (undecided: boolean) => {
      act(() => {
        backend.publish({
          type: "dictation",
          session,
          kind: "dictation",
          phase: { phase: "listening", started_at: Date.now(), ready: true, locked: false },
          ...(undecided ? { undecided } : {}),
        });
      });
    };
    listening(true);
    expect(page).toHaveAttribute("data-state", "blank");
    expect(screen.queryByTestId("pill-key-hint")).toBeNull();
    expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBeNull();
    // The key went up: a dictation, and the pill says how to end it.
    listening(false);
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
    expect(screen.getByTestId("pill-key-hint")).toHaveTextContent(/再按右 Alt结束/);
    expect(window.localStorage.getItem(PRESS_HINT_STORAGE_KEY)).toBe("1");
    window.localStorage.clear();
  });

  // The box said 取消 in red beside the capsule's ×, and named the polish and the cloud under the
  // step that said the same.
  it("regression: one way to cancel on the pill, and the step alone says what is being done", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = await live();
      await press(backend);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + 1000);
      });
      const pill = () => within(screen.getByRole("status"));
      expect(pill().getAllByRole("button", { name: /取消/ })).toHaveLength(1);
      expect(within(screen.getByTestId("pill-box")).queryByText(/取消/)).toBeNull();
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      expect(screen.getByTestId("pill-box")).toHaveTextContent("正在识别…");
      expect(screen.getByTestId("pill-box")).not.toHaveTextContent(/云端|麦克风|取消/);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS);
      });
      expect(screen.getByTestId("pill-box")).toHaveTextContent("正在润色…");
      expect(screen.getByTestId("pill-box")).not.toHaveTextContent(/AI 润色|云端|取消/);
      expect(pill().getAllByRole("button", { name: /取消/ })).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // A question without a service ended in one long line and nothing to press.
  it.each([
    ["edit", "语音编辑需要 AI 服务"],
    ["translate", "翻译需要 AI 服务"],
    ["translate_selection", "翻译需要 AI 服务"],
    ["ask", "AI 助手需要 AI 服务"],
  ] as const)(
    "regression: without an AI service %s says so on a card whose button opens the page to set one up",
    async (purpose, title) => {
      for (const overlay of ["bottom", "off"] as const) {
        // With the pill off a voice edit is not shown at all, as before.
        if (overlay === "off" && purpose === "edit") continue;
        const user = userEvent.setup();
        const backend = await live({ builtinRefine: false, settings: { overlay } });
        await press(backend, purpose);
        const card = within(screen.getByRole("status"));
        expect(card.getByText(title)).toBeInTheDocument();
        expect(card.getByTestId("pill-card-text")).toHaveTextContent(/^尚未配置可用的 AI 服务$/);
        await user.click(card.getByRole("button", { name: "去配置" }));
        expect(backend.mainNavigations).toEqual(["/ai"]);
        expect(backend.peek().dictation.phase.phase).toBe("idle");
        cleanup();
      }
    },
  );

  it("a link of an answer opens in the browser and nothing but a web address is one", async () => {
    const user = userEvent.setup();
    const backend = await live();
    act(() => {
      backend.publish({
        type: "dictation",
        session: 3,
        kind: "ask",
        phase: {
          phase: "replied",
          question: "怎么装",
          text: "见 [**官方文档**](https://example.com/install)，不是 [这个](file:///etc/passwd)。",
          truncated: false,
          replacement: false,
        },
      });
    });
    const text = screen.getByTestId("pill-card-text");
    expect(within(text).getAllByRole("link")).toHaveLength(1);
    await user.click(within(text).getByRole("link", { name: "官方文档" }));
    expect(backend.openedLinks).toEqual(["https://example.com/install"]);
    expect(text).toHaveTextContent("[这个](file:///etc/passwd)");
  });

  it("a command of a home take done in part says so in the warning's words, and one that asks back names the key to answer with", async () => {
    const backend = await live({ settings: { home_hotkey: "Ctrl+Alt+H" } });
    const answered = (answer: Partial<HomeAnswer>) => {
      act(() => {
        backend.publish({
          type: "dictation",
          session: 5,
          kind: "home",
          phase: {
            phase: "answered",
            text: "打开所有的灯",
            raw_text: "打开所有的灯",
            duration_ms: 1200,
            asr_ms: 300,
            answer: {
              kind: { type: "action_done" },
              speech: "已打开部分灯",
              success: [{ name: "客厅灯", kind: "entity" }],
              failed: [{ name: "卧室灯", kind: "entity" }],
              continue_conversation: false,
              ...answer,
            },
          },
        });
      });
      return screen.getByRole("status");
    };
    const partial = answered({});
    expect(partial).toHaveTextContent("部分完成");
    expect(partial).not.toHaveTextContent("已完成");
    expect(screen.queryByTestId("pill-check")).toBeNull();
    expect(screen.getByTestId("pill-answer-failed")).toHaveTextContent(/^未成功：卧室灯$/);
    const asking = answered({
      speech: "要调到多少度？",
      success: [],
      failed: [],
      continue_conversation: true,
    });
    expect(asking).toHaveTextContent("等待回答");
    expect(asking).not.toHaveTextContent("已完成");
    expect(screen.queryByTestId("pill-check")).toBeNull();
    expect(screen.getByTestId("pill-answer-reply")).toHaveTextContent("再按 Ctrl+Alt+H 回答");
  });
});

describe("Overlay · a pill that cannot be drawn", () => {
  // React writes what a boundary caught to the console as well.
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A phase no version sends: drawing it throws. */
  const broken = (phase: object) =>
    ({ type: "dictation", session: 9, kind: "dictation", phase }) as never;

  // One phase that could not be drawn emptied the window for good, with the take still running.
  it("regression: it leaves a capsule that says so, with × for the take, writes the error to the log, and the next take is drawn again", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => Date.now() });
    const invoke = vi.spyOn(backend, "invoke");
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    act(() => {
      backend.publish(
        broken({ phase: "listening", started_at: 1, ready: true, locked: false, live: 1 }),
      );
    });
    const capsule = screen.getByTestId("pill-broken");
    expect(capsule).toHaveTextContent("悬浮窗显示出错");
    expect(backend.pageErrors.length).toBeGreaterThan(0);
    await user.click(within(capsule).getByRole("button", { name: "取消" }));
    expect(invoke).toHaveBeenCalledWith("dictation_cancel");
    // The core ended it: nothing is left on screen.
    act(() => {
      backend.publish({
        type: "dictation",
        session: 9,
        kind: "dictation",
        phase: { phase: "idle" },
      });
    });
    expect(screen.queryByTestId("pill-broken")).toBeNull();
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    expect(screen.queryByTestId("pill-broken")).toBeNull();
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
  });
});

describe("Overlay · a refused switch (docs/dictation.md §39.4)", () => {
  const edge = async (backend: MockBackend, args: HotkeyEdgeArgs) => {
    await act(async () => {
      await backend.invoke("hotkey_edge", { source: "hotkey", ...args });
    });
  };
  const pass = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it("regression: the pill says why a second key changed nothing, records on, and the line goes after a few seconds", async () => {
    // With the main window hidden nobody saw why: the reason went to its toasts alone, and every
    // refusal but the missing AI service was not said at all.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: {
          activation: "hold",
          engines: { ...defaultEngineSettings(), llm_provider: "groq" },
        },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await edge(backend, { pressed: true });
      await pass(MOCK_MIC_READY_MS);
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
      await edge(backend, { pressed: true, joined: "translate" });
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
        "翻译需要 AI 服务，这一段仍按听写处理",
      );
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
      await pass(SWITCH_NOTICE_MS - 500);
      // Another key, another reason: it has its own few seconds.
      await edge(backend, { pressed: true, joined: "ask" });
      await pass(SWITCH_NOTICE_MS - 500);
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent("AI 助手需要 AI 服务");
      await pass(1_000);
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
      // The pill's window has no toasts: the main window says it there.
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reason belongs to its take: gone with it, and one for a start that still waits shows once that take records", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { activation: "hold" } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await edge(backend, { pressed: true });
        await pass(MOCK_MIC_READY_MS);
      };
      await take();
      act(() => {
        backend.simulateSwitchRefused("typed");
      });
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
        "已经写入了一部分文字，不能再切换用途",
      );
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      await edge(backend, { pressed: false });
      await take();
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      await edge(backend, { pressed: false });
      // Nothing records yet: a start is waiting (`Joined::Pending` in the core).
      act(() => {
        backend.simulateSwitchRefused("ask_unavailable");
      });
      await take();
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent("AI 助手需要 AI 服务");
      // Asked while nothing records at all: there is no take to say it on.
      await act(async () => {
        await backend.invoke("dictation_cancel");
      });
      await edge(backend, { pressed: false });
      await act(async () => {
        await backend.invoke("take_switch_kind", { kind: "ask" });
      });
      await take();
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a reason never shows on another take: not when its take ended at once, not when the start that waited was given up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { activation: "hold" } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      const take = async () => {
        await edge(backend, { pressed: true });
        await pass(MOCK_MIC_READY_MS);
      };
      const stop = async () => {
        await edge(backend, { pressed: false });
        await act(async () => {
          await backend.invoke("dictation_stop");
        });
      };
      // The key goes up right after the second key: both events are there before the page paints.
      await take();
      await act(async () => {
        backend.simulateSwitchRefused("typed");
        await backend.invoke("dictation_cancel");
      });
      await edge(backend, { pressed: false });
      await take();
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();

      // A start waits for this take, is refused, and its key goes up before the take is done.
      await stop();
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      act(() => {
        backend.simulateSwitchRefused("ask_unavailable");
      });
      await pass(10_000);
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      await take();
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();

      // One that does start when the take is done says it, for its few seconds.
      await stop();
      act(() => {
        backend.simulateSwitchRefused("ask_unavailable");
      });
      while (backend.peek().dictation.phase.phase === "processing") await pass(50);
      await take();
      expect(screen.getByTestId("pill-live-notice")).toHaveTextContent("AI 助手需要 AI 服务");
      await pass(SWITCH_NOTICE_MS);
      expect(screen.queryByTestId("pill-live-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Overlay result cards (docs/dictation.md §28)", () => {
  /** A take to its end: start, the device ready, stop, and the run. */
  async function finishTake(backend: MockBackend) {
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_METER_INTERVAL_MS * 2);
    });
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
    });
    return screen.getByRole("status");
  }

  /** A take whose recognition failed after its recording was kept. */
  async function failKept(backend: MockBackend) {
    await act(async () => {
      await backend.invoke("dictation_start");
      await vi.advanceTimersByTimeAsync(1000);
      await backend.invoke("dictation_stop");
      await vi.advanceTimersByTimeAsync(backend.peek().settings.extra_recording_ms);
    });
    act(() => {
      backend.simulateDictationFailed("asr: 503 Service Unavailable", undefined, "asr");
    });
    return screen.getByRole("status");
  }

  const buttons = () =>
    screen.queryAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);

  it("each of the four cards says what happened and offers its buttons; anything else is unchanged", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({
        now: () => Date.now(),
        insertCheck: "not_written",
        settings: { engines: KEPT },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      // 未写入: the clipboard holds the person's own content again.
      let card = await finishTake(backend);
      expect(card).toHaveAttribute("data-state", "error");
      expect(card).toHaveTextContent("未写入");
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      // 窗口已切换: the text is on the clipboard.
      backend.setInsertCheck(undefined);
      backend.simulateWindowSwitch(true);
      card = await finishTake(backend);
      expect(card).toHaveAttribute("data-state", "inserted");
      expect(card).toHaveTextContent("窗口已切换，文字已复制");
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      backend.simulateWindowSwitch(false);
      // A failure that kept its text.
      await act(async () => {
        await backend.invoke("dictation_start");
        backend.simulateDictationFailed("粘贴超时", "kept text");
      });
      expect(screen.getByRole("status")).toHaveTextContent("未写入 · 粘贴超时");
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      // A failure without text whose recording is kept.
      card = await failKept(backend);
      expect(card).toHaveAttribute("data-state", "error");
      expect(screen.getByTestId("pill-card-text")).toHaveTextContent(
        /^识别服务出错：503 Service Unavailable · 录音已保留$/,
      );
      expect(card).not.toHaveTextContent("未写入");
      expect(buttons()).toEqual(["重新识别", "打开历史", "关闭"]);
      // Anything else is the pill it was: a paste, no speech, a failure without a recording.
      card = await finishTake(backend);
      expect(card).toHaveTextContent(`已写入 ${Array.from(MOCK_DICTATION_TEXT).length} 字`);
      expect(buttons()).toEqual([]);
      act(() => {
        backend.simulateDictationFailed("没有听到声音", undefined, "no_speech");
      });
      expect(buttons()).toEqual([]);
      await act(async () => {
        await backend.invoke("dictation_start");
        backend.simulateDictationFailed("识别失败");
      });
      expect(screen.getByRole("status")).toHaveTextContent("未写入");
      expect(buttons()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 14.9: a paste the system did not allow is a card that says so, with 粘贴 and 复制", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { engines: KEPT } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      backend.simulatePasteRefused(true);
      const card = await finishTake(backend);
      expect(card).toHaveAttribute("data-state", "inserted");
      expect(card).toHaveTextContent("未获准远程交互，文字已复制");
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      // The card stays past every dwell, until 关闭.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_FAILED_DWELL_MS * 2);
      });
      expect(screen.getByRole("status")).toHaveTextContent("未获准远程交互，文字已复制");
      // Allowed again: the next take pastes and is no card.
      backend.simulatePasteRefused(false);
      const pasted = await finishTake(backend);
      expect(pasted).toHaveTextContent(`已写入 ${Array.from(MOCK_DICTATION_TEXT).length} 字`);
      expect(buttons()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 14.9: a paste GNOME's remote interaction could not take is a card that says so, with 粘贴 and 复制", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const backend = new MockBackend({ now: () => Date.now(), settings: { engines: KEPT } });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      backend.simulatePortalUnavailable(true);
      const card = await finishTake(backend);
      expect(card).toHaveAttribute("data-state", "inserted");
      expect(card).toHaveTextContent("远程交互不可用，文字已复制");
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      // The card stays past every dwell, until 关闭.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_DICTATION_FAILED_DWELL_MS * 2);
      });
      expect(screen.getByRole("status")).toHaveTextContent("远程交互不可用，文字已复制");
      // The portal works again: the next take pastes and is no card.
      backend.simulatePortalUnavailable(false);
      const pasted = await finishTake(backend);
      expect(pasted).toHaveTextContent(`已写入 ${Array.from(MOCK_DICTATION_TEXT).length} 字`);
      expect(buttons()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("docs/dictation.md section 14.9: both GNOME clipboard reasons are cards with their own line, for a take and for a rewrite", () => {
    const done = (
      clipboard_code: "remote_denied" | "remote_unavailable",
    ): Extract<DictationPhase, { phase: "done" }> => ({
      phase: "done",
      text: "t",
      raw_text: "t",
      chars: 1,
      via: "clipboard",
      refined: false,
      duration_ms: 1000,
      asr_ms: 100,
      mode: "whole_take",
      clipboard_code,
    });
    const status = (phase: DictationPhase): DictationStatus => ({
      phase,
      session: 1,
      kind: "dictation",
    });
    expect(resultCardFor(status(done("remote_denied")))).toBe("remote_denied");
    expect(resultCardFor(status(done("remote_unavailable")))).toBe("remote_unavailable");
    expect(doneLabelKey(done("remote_unavailable"), false)).toBe(
      "overlay.live.doneRemoteUnavailable",
    );
    expect(doneLabelKey(done("remote_unavailable"), true)).toBe(
      "overlay.live.editDoneRemoteUnavailable",
    );
    expect(doneLabelKey(done("remote_denied"), true)).toBe("overlay.live.editDoneRemoteDenied");
  });

  it("regression: after a window switch under 边说边输入 the card says how much was copied and its 粘贴 and 复制 take only the rest (docs/dictation.md §12, §14.3)", async () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: the card offered `done.text`, the
    // whole take, whose first sentence was in the application already; the core sends what went
    // to the clipboard as `done.rest`.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({
        now: () => Date.now(),
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
        models: {
          [MOCK_STREAMING_MODEL_ID]: {
            kind: "installed",
            path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
            installed_at: 1_758_600_000,
          },
        },
      });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      // The first sentence is typed, then another window comes to the front.
      await act(async () => {
        await backend.invoke("dictation_start");
        await vi.advanceTimersByTimeAsync(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4 + 10);
      });
      act(() => {
        backend.simulateWindowSwitch(true);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_LIVE_STEP_MS * 2);
        await backend.invoke("dictation_stop");
        await vi.advanceTimersByTimeAsync(MOCK_FINALIZE_MS * 2);
      });
      const phase = backend.peek().dictation.phase;
      if (phase.phase !== "done" || phase.rest === undefined) throw new Error("no rest");
      const rest = phase.rest;
      expect(phase.text.endsWith(rest)).toBe(true);
      const card = screen.getByRole("status");
      expect(card).toHaveTextContent(`窗口已切换，余下 ${Array.from(rest).length} 字已复制`);
      expect(buttons()).toEqual(["粘贴", "复制", "关闭"]);
      await user.click(screen.getByRole("button", { name: "复制" }));
      expect(backend.overlayCopies).toEqual([rest]);
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      expect(backend.overlayPastes).toEqual([rest]);
      // Without a rest (nothing typed before the switch) the card keeps its sentence and the text.
      expect(doneLabelKey({ ...phase, rest: undefined }, false)).toBe(
        "overlay.live.doneTargetChanged",
      );
      expect(doneLabelKey(phase, false)).toBe("overlay.live.doneTargetChangedRest");
      expect(resultCardText({ ...phase, rest: undefined })).toBe(phase.text);
      expect(resultCardText(phase)).toBe(rest);
    } finally {
      vi.useRealTimers();
    }
  });

  it("粘贴 pastes and closes the card; when it could only copy, the card stays and says why", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({ now: () => Date.now(), insertCheck: "not_written" });
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await finishTake(backend);
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      expect(backend.overlayPastes).toEqual([MOCK_DICTATION_TEXT]);
      await waitFor(() => {
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      });
      expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
      // The paste fell back to the clipboard: the card says so and stays.
      await finishTake(backend);
      backend.setPasteOutcome({ kind: "copied", reason: "timeout" });
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      expect(await screen.findByTestId("pill-feedback")).toHaveTextContent(
        "未找到上一个窗口 · 已复制到剪贴板",
      );
      expect(screen.getByRole("status")).toHaveTextContent("未写入");
      backend.setPasteOutcome({ kind: "failed", reason: "inject" });
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      await waitFor(() => {
        expect(screen.getByTestId("pill-feedback")).toHaveTextContent("无法粘贴，也无法复制");
      });
      expect(backend.peek().dictation.phase.phase).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: a 粘贴 that answers after the next take's card is up leaves that card", async () => {
    // docs/dictation.md §28.4: 粘贴 closes the card of its own take only.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({ now: () => Date.now(), insertCheck: "not_written" });
      const invoke = vi.spyOn(backend, "invoke");
      let answer: (outcome: PasteOutcome) => void = () => undefined;
      vi.spyOn(backend, "overlayPaste").mockImplementationOnce(
        () =>
          new Promise<PasteOutcome>((resolve) => {
            answer = resolve;
          }),
      );
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await finishTake(backend);
      const first = backend.peek().dictation.session;
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      // The next take ends in a card of its own before that paste answers.
      await act(async () => {
        await backend.invoke("dictation_start");
        backend.simulateDictationFailed("粘贴超时", "kept text");
      });
      expect(backend.peek().dictation.session).toBe(first + 1);
      await act(async () => {
        answer({ kind: "pasted" });
        await Promise.resolve();
      });
      expect(invoke).toHaveBeenCalledWith("dictation_dismiss", { session: first });
      expect(backend.peek().dictation.phase).toMatchObject({ phase: "failed", text: "kept text" });
      expect(screen.getByRole("status")).toHaveTextContent("未写入 · 粘贴超时");
    } finally {
      vi.useRealTimers();
    }
  });

  it("regression: the overlay copy does not rely on navigator.clipboard", async () => {
    // The pill's webview cannot take focus, so `navigator.clipboard` may refuse it, and it has no
    // toast viewport: the card copies through the shell and says so itself.
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const backend = new MockBackend({ now: () => Date.now() });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    await act(async () => {
      await backend.invoke("dictation_start");
      backend.simulateDictationFailed("粘贴超时", "kept text");
    });
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(backend.overlayCopies).toEqual(["kept text"]);
    expect(writeText).not.toHaveBeenCalled();
    expect(await screen.findByTestId("pill-feedback")).toHaveTextContent("已复制");
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    vi.spyOn(backend, "overlayCopy").mockRejectedValueOnce(new Error("clipboard busy"));
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(screen.getByTestId("pill-feedback")).toHaveTextContent("复制失败");
    });
  });

  it("重新识别 recognises the kept recording again, 打开历史 opens the history, and 关闭 closes the card", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const backend = new MockBackend({ now: () => Date.now() });
      const invoke = vi.spyOn(backend, "invoke");
      renderApp({ path: "/overlay?state=live", backend });
      await screen.findByTestId("overlay-window");
      await failKept(backend);
      const recording = backend.peek().dictation.recording;
      expect(recording).toBeDefined();
      await user.click(screen.getByRole("button", { name: "重新识别" }));
      expect(invoke).toHaveBeenCalledWith("audio_retake", { id: recording });
      await waitFor(() => {
        expect(screen.getByRole("status")).toHaveAttribute("data-state", "processing");
      });
      await failKept(backend);
      await user.click(screen.getByRole("button", { name: "打开历史" }));
      expect(backend.historyOpens).toBe(1);
      expect(screen.getByRole("status")).toHaveAttribute("data-state", "error");
      await user.click(screen.getByRole("button", { name: "关闭" }));
      expect(invoke).toHaveBeenCalledWith("dictation_dismiss", {
        session: backend.peek().dictation.session,
      });
      await waitFor(() => {
        expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the shell's copied state flashes 已复制上一条结果, in a release build too", async () => {
    renderApp({ path: "/overlay?state=copied" });
    const pill = await screen.findByRole("status");
    expect(pill).toHaveAttribute("data-state", "inserted");
    expect(pill).toHaveTextContent("已复制上一条结果");
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(isOverlayWindowState("copied", false)).toBe(true);
  });
});

describe("Overlay learn notice (docs/dictation.md §35)", () => {
  const pick = {
    heard: "Quinn for",
    polished: "Qwen 4",
    history_id: "00000000-0000-4000-8000-000000000035",
  };
  const learned = (safe: boolean, more: Partial<LearnNotice> = {}): LearnNotice => ({
    id: 3,
    outcome: { kind: "learned", pairs: [pick], safe },
    shown: true,
    ...more,
  });
  const buttons = () =>
    within(screen.getByTestId("overlay-window"))
      .queryAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
  /** The window once the core's state (with the notice) has arrived. */
  const notice = async () => {
    await waitFor(() => {
      expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "learned");
    });
    return screen.getByTestId("overlay-window");
  };

  it("offers the pair with 加入词典 and 查看, and the buttons go to the core and the shell", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => Date.now() });
    const invoke = vi.spyOn(backend, "invoke");
    const view = vi.spyOn(backend, "openSuggestions");
    backend.showLearnNotice(learned(true));
    renderApp({ path: "/overlay?state=learned", backend });
    const pill = await notice();
    expect(pill).toHaveTextContent("已记下 1 处改动：Quinn for → Qwen 4");
    expect(buttons()).toEqual(["加入词典", "查看", "关闭"]);
    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(view).toHaveBeenCalledTimes(1);
    // D3: every button starts the notice's 8 seconds again, 查看 included.
    expect(invoke).toHaveBeenCalledWith("learn_notice_keep", { id: 3 });
    await user.click(screen.getByRole("button", { name: "加入词典" }));
    expect(invoke).toHaveBeenCalledWith("learn_notice_accept", { id: 3 });
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(invoke).toHaveBeenCalledWith("learn_notice_dismiss", { id: 3 });
  });

  it("a short spelling is only viewed; after 加入词典 there is 撤销, then what it did", async () => {
    const backend = new MockBackend({ now: () => Date.now() });
    backend.showLearnNotice(learned(false));
    renderApp({ path: "/overlay?state=learned", backend });
    await notice();
    expect(buttons()).toEqual(["查看", "关闭"]);
    act(() => {
      backend.showLearnNotice(learned(true, { accepted: { added: 1, refused: 0, undo: "batch" } }));
    });
    expect(screen.getByTestId("overlay-window")).toHaveTextContent(
      "已加入词典：Quinn for → Qwen 4",
    );
    expect(buttons()).toEqual(["撤销", "关闭"]);
    act(() => {
      backend.showLearnNotice(learned(true, { accepted: { added: 1, refused: 1, undo: "batch" } }));
    });
    expect(screen.getByTestId("overlay-window")).toHaveTextContent("1 处已加入，1 处无法加入");
    expect(buttons()).toEqual(["查看", "撤销", "关闭"]);
    act(() => {
      backend.showLearnNotice(
        learned(true, {
          accepted: { added: 1, refused: 0, undo: "batch" },
          undone: { kind: "undone" },
        }),
      );
    });
    expect(screen.getByTestId("overlay-window")).toHaveTextContent("已撤销");
  });

  it("says why there was nothing to learn, and offers the privacy settings while the history is off", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ now: () => Date.now() });
    const privacy = vi.spyOn(backend, "openPrivacy");
    const invoke = vi.spyOn(backend, "invoke");
    const say = (outcome: LearnNotice["outcome"]) => {
      act(() => {
        backend.showLearnNotice({ id: 4, outcome, shown: true });
      });
      return screen.getByTestId("overlay-window").textContent;
    };
    backend.showLearnNotice({ id: 4, outcome: { kind: "no_match", context: false }, shown: true });
    renderApp({ path: "/overlay?state=learned", backend });
    // docs/dictation.md §35 (2026-11-25): with only the selection compared, the notice asks for
    // the unchanged words around the change; with the paragraph read, it says so. Both fit the
    // pill's one line (the review of 2026-11-25: the first text was cut off), and 没有改动 no
    // longer speaks of a selection the user may not have made.
    expect(await notice()).toHaveTextContent("没找到这段文字，请连同前后没改的字一起选中");
    expect(say({ kind: "no_match", context: true })).toContain(
      "最近 50 次听写里没有找到光标附近的文字",
    );
    expect(say({ kind: "no_selection" })).toContain("没有选中文字");
    expect(say({ kind: "unchanged" })).toContain("这段文字和听写结果相同");
    expect(say({ kind: "no_pairs" })).toContain("没有可以加入词典的改动");
    expect(say({ kind: "too_long", max: 8000 })).toContain("最多 8000 字");
    expect(say({ kind: "terminal" })).toContain("终端里的文字不能用来学习");
    expect(say({ kind: "failed", message: "clipboard busy" })).toContain(
      "无法读取选中的文字：clipboard busy",
    );
    expect(say({ kind: "history_off" })).toContain("需要先开启历史记录");
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    expect(privacy).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("learn_notice_keep", { id: 4 });
    act(() => {
      backend.showLearnNotice(null);
    });
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
  });
});

describe("Overlay · dragging the pill (docs/dictation.md section 38)", () => {
  /** A failed take that kept its text: its card stays until it is closed, with 复制 and 粘贴. */
  async function heldCard(options: ConstructorParameters<typeof MockBackend>[0] = {}) {
    const backend = new MockBackend({ now: () => Date.now(), ...options });
    renderApp({ path: "/overlay?state=live", backend });
    await screen.findByTestId("overlay-window");
    await act(async () => {
      await backend.invoke("dictation_start");
      backend.simulateDictationFailed("粘贴超时", "kept text");
    });
    // The pill's own surface: what is around it in the window is not the pill.
    const pill = await screen.findByTestId("pill-capsule");
    return { backend, pill, root: screen.getByTestId("overlay-drag") };
  }
  /** The pointer at `x`, `y` on the screen, over a page whose top-left is at 60,80 on it. */
  const at = (x: number, y: number) => ({
    pointerId: 1,
    isPrimary: true,
    button: 0,
    screenX: x,
    screenY: y,
    clientX: x - 60,
    clientY: y - 80,
  });
  const phases = (backend: MockBackend) => backend.overlayDrags.map((d) => d.phase);

  /** User report 2026-11-19 (Paseo agent smart-cougar): 「提示bar固定顯示在螢幕中央偏下的位置無法自行
   *  調整顯示位置……建議允許使用者移動提示bar」. */
  it("a press on the pill that moves 4 px drags it: start, at most one move a frame, and end when it is let go", async () => {
    const { backend, pill, root } = await heldCard();
    await waitFor(() => {
      expect(root).toHaveAttribute("data-movable");
    });
    expect(root).toHaveClass("touch-none");
    fireEvent.pointerDown(pill, at(100, 100));
    fireEvent.pointerMove(pill, at(102, 101));
    expect(backend.overlayDrags).toEqual([]);
    fireEvent.pointerMove(pill, at(105, 100));
    expect(phases(backend)).toEqual(["start"]);
    // The shell holds the point that was pressed: the start says where on the page it was.
    expect(backend.overlayDrags[0]?.pressed).toEqual({ x: 40, y: 20 });
    expect(root).toHaveAttribute("data-dragging");
    // Three moves within a frame are one message: the shell reads the cursor itself.
    // Drive the frame explicitly: jsdom 31's scheduler can stall after earlier fake timers.
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      fireEvent.pointerMove(pill, at(140, 100));
      fireEvent.pointerMove(pill, at(160, 110));
      fireEvent.pointerMove(pill, at(180, 120));
      expect(phases(backend)).toEqual(["start"]);
      vi.advanceTimersToNextFrame();
      expect(phases(backend)).toEqual(["start", "move"]);
    } finally {
      vi.useRealTimers();
    }
    // Let go away from the pill: the document hears it.
    fireEvent.pointerUp(document.body, at(180, 120));
    expect(phases(backend)).toEqual(["start", "move", "end"]);
    expect(new Set(backend.overlayDrags.map((d) => d.id)).size).toBe(1);
    expect(backend.overlayDrags.map((d) => d.seq)).toEqual([0, 1, 2]);
    expect(root).not.toHaveAttribute("data-dragging");
    // Nothing more is sent once it ended, and the next drag has a name of its own.
    fireEvent.pointerMove(pill, at(300, 300));
    fireEvent.pointerDown(pill, at(10, 10));
    fireEvent.pointerMove(pill, at(30, 10));
    fireEvent.pointerCancel(pill, at(30, 10));
    expect(phases(backend)).toEqual(["start", "move", "end", "start", "end"]);
    expect(backend.overlayDrags[3]?.id).not.toBe(backend.overlayDrags[0]?.id);
  });

  /** The X11 smoke on CI, 2026-12-03 (PR run 46955255353): the pill ended one xdotool step short
   *  of the cursor. The start said how far the pointer had moved since the press, and the shell
   *  added that to the cursor it read when it heard the start, by then one step further. The start
   *  says where on the page the pointer was pressed, in device pixels: a number that does not
   *  change while the message is on its way. */
  it("regression: the start says where on the page the pointer was pressed, in device pixels", async () => {
    const ratio = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.5 });
    try {
      const { backend, pill, root } = await heldCard();
      await waitFor(() => {
        expect(root).toHaveAttribute("data-movable");
      });
      fireEvent.pointerDown(pill, at(300, 100));
      fireEvent.pointerMove(pill, at(280, 85));
      fireEvent.pointerMove(pill, at(260, 70));
      fireEvent.pointerUp(document.body, at(260, 70));
      expect(phases(backend)).toEqual(["start", "end"]);
      expect(backend.overlayDrags[0]?.pressed).toEqual({ x: 240 * 1.5, y: 20 * 1.5 });
      expect(backend.overlayDrags[1]?.pressed).toBeUndefined();
    } finally {
      if (ratio === undefined) Reflect.deleteProperty(window, "devicePixelRatio");
      else Object.defineProperty(window, "devicePixelRatio", ratio);
    }
  });

  it("a click on the pill, a press on its buttons or on the window around it, and another pointer never drag", async () => {
    const { backend, pill, root } = await heldCard();
    await waitFor(() => {
      expect(root).toHaveAttribute("data-movable");
    });
    fireEvent.pointerDown(pill, at(100, 100));
    fireEvent.pointerUp(pill, at(100, 100));
    for (const name of ["复制", "粘贴"]) {
      const button = screen.getByRole("button", { name });
      fireEvent.pointerDown(button, at(100, 100));
      fireEvent.pointerMove(button, at(160, 100));
      fireEvent.pointerUp(button, at(160, 100));
    }
    // Around the pill, and in the gap between its capsule and its box.
    for (const around of [screen.getByTestId("overlay-window"), screen.getByRole("status")]) {
      fireEvent.pointerDown(around, at(5, 5));
      fireEvent.pointerMove(around, at(60, 5));
      fireEvent.pointerUp(around, at(60, 5));
    }
    fireEvent.pointerDown(pill, { ...at(100, 100), button: 2 });
    fireEvent.pointerMove(pill, at(160, 100));
    fireEvent.pointerUp(pill, at(160, 100));
    // A second finger's moves are not the drag's.
    fireEvent.pointerDown(pill, at(100, 100));
    fireEvent.pointerMove(pill, { ...at(160, 100), pointerId: 2 });
    fireEvent.pointerUp(pill, { ...at(160, 100), pointerId: 2 });
    expect(backend.overlayDrags).toEqual([]);
    fireEvent.pointerUp(pill, at(100, 100));
    expect(backend.overlayCopies).toEqual([]);
  });

  /** The pill must not vanish in the user's hand: a card closed, a take gone idle, while it is held,
   *  keeps showing until it is let go (the shell then hides the window). */
  it("the pill held while its take goes idle keeps showing until it is let go", async () => {
    const { backend, pill } = await heldCard();
    await waitFor(() => {
      expect(screen.getByTestId("overlay-drag")).toHaveAttribute("data-movable");
    });
    fireEvent.pointerDown(pill, at(100, 100));
    fireEvent.pointerMove(pill, at(120, 100));
    await act(async () => {
      await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    });
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    expect(screen.getByRole("status")).toHaveTextContent("未写入 · 粘贴超时");
    fireEvent.pointerUp(document.body, at(120, 100));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
  });

  /** Review of 2026-12-01: with 插入后提示显示时长 at 0.5 s the pill can go before the pointer has
   *  moved 4 px. Nothing is dragged then: no start, so the shell neither brings back nor moves a
   *  window the user no longer sees, and saves no place. */
  it("regression: a pill that went before the drag began is not dragged", async () => {
    const { backend, pill } = await heldCard();
    await waitFor(() => {
      expect(screen.getByTestId("overlay-drag")).toHaveAttribute("data-movable");
    });
    fireEvent.pointerDown(pill, at(100, 100));
    await act(async () => {
      await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    });
    expect(screen.getByTestId("overlay-window")).toHaveAttribute("data-state", "blank");
    fireEvent.pointerMove(document.body, at(140, 100));
    fireEvent.pointerUp(document.body, at(140, 100));
    expect(backend.overlayDrags).toEqual([]);
    expect(screen.getByTestId("overlay-drag")).not.toHaveAttribute("data-dragging");
  });

  it("where the pill cannot be placed (macOS, a pure Wayland session) nothing drags and the cursor stays", async () => {
    const { backend, pill, root } = await heldCard({ overlayMovable: false });
    fireEvent.pointerDown(pill, at(100, 100));
    fireEvent.pointerMove(pill, at(160, 100));
    fireEvent.pointerUp(pill, at(160, 100));
    expect(backend.overlayDrags).toEqual([]);
    expect(root).not.toHaveAttribute("data-movable");
    expect(root).not.toHaveClass("touch-none");
  });
});
