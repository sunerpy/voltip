// The phone's talk card (docs/dictation.md §20.11): holding or tapping (user request 2026-10-13),
// how far a held finger may slip before letting go cancels, and how a take the computer recognised
// but could not insert reads.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import {
  type DictationPhase,
  type LevelFrame,
  type PhoneTakeState,
  defaultEngineSettings,
  idleDictation,
  zhT,
} from "@voltip/shared";
import type { MockBackend } from "@voltip/shared/mock";
import { StyleSheet, type ViewStyle } from "react-native";

import { fakeBubble } from "../test/fakeBubble";
import { hold, openSettingsGroup, openTab, renderApp } from "../test/render";
import type { FunctionHue } from "../theme/functions";
import { appTheme } from "../theme/themes";
import { liveBall, micBall } from "../ui/mic";
import { CANCEL_DISTANCE, levelFraction, localTakeLine, phoneTakeLine } from "./PhoneMic";

/** A press at a point on the page; `at` is where the finger is over the child it touches. */
function touch(page: { x: number; y: number }, at = { x: 22, y: 22 }) {
  return { nativeEvent: { pageX: page.x, pageY: page.y, locationX: at.x, locationY: at.y } };
}

describe("the talk card", () => {
  it("regression: a finger that slips while holding still sends; only a release well away cancels", async () => {
    // User report 2026-10-13: letting go after a small slip cancelled the take. The check read
    // `locationX`, which is relative to the icon under the finger, so a slip to the left or up
    // inside the button already counted as leaving it.
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    const button = await screen.findByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    // 50 dp to the left and 30 up, still on the button: over the 44 dp icon the finger pressed in
    // the middle of, this reads x = -28, past the old margin of 24.
    await fireEvent(button, "responderMove", touch({ x: 150, y: 500 }, { x: -28, y: 22 }));
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("松开识别");
    await fireEvent(button, "responderRelease", touch({ x: 150, y: 470 }, { x: -28, y: -8 }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_stop");
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_cancel");
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("按住说话");
    });

    // A release further than CANCEL_DISTANCE from the press cancels.
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-hold")).toBeEnabled();
    });
    invoke.mockClear();
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    const away = { x: 200, y: 500 - CANCEL_DISTANCE - 4 };
    await fireEvent(button, "responderMove", touch(away));
    expect(await screen.findByText("松开取消")).toBeOnTheScreen();
    await fireEvent(button, "responderRelease", touch(away));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_cancel");
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
  });

  it("regression: a held button keeps its gesture from the page's scroll view", async () => {
    // React Native hands the gesture to a native responder (the page's scroll view, once the page
    // can scroll) unless the grant returns true; a finger that moved up or down while holding then
    // scrolled the page and the take was cancelled.
    await renderApp();
    const button = await screen.findByTestId("phone-mic-hold");
    let blocks: unknown;
    await act(async () => {
      blocks = (button.props as { onResponderGrant: (e: unknown) => unknown }).onResponderGrant(
        touch({ x: 200, y: 500 }),
      );
    });
    expect(blocks).toBe(true);
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("松开识别");
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
  });

  it("点按说话 under the button: a tap starts, the next tap sends, 取消录音 discards", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    expect(await screen.findByTestId("phone-talk-mode-hold")).toBeChecked();
    expect(screen.getByText("手指滑出按钮再松开则取消")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("phone-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    expect(screen.getByTestId("phone-talk-mode-tap")).toBeChecked();
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("点按开始说话");
    expect(screen.getByText("点按开始录音，再次点按结束")).toBeOnTheScreen();

    // The first tap starts; letting go does not stop it.
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_start");
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("再次点按，开始识别");
    // The mode cannot change under a running take.
    expect(screen.getByTestId("phone-talk-mode-hold")).toBeDisabled();
    // The next tap sends.
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_stop");
    });
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("点按开始说话");
    });

    // A take tapped open is discarded with 取消录音.
    await waitFor(() => {
      expect(screen.getByTestId("phone-talk-mode-hold")).toBeEnabled();
    });
    invoke.mockClear();
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
    await fireEvent.press(await screen.findByTestId("phone-mic-cancel"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_cancel");
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
    expect(screen.queryByTestId("phone-mic-cancel")).toBeNull();

    // The choice stays with the phone's settings.
    await openTab("settings");
    await openTab("talk");
    expect(await screen.findByTestId("phone-talk-mode-tap")).toBeChecked();
  });

  it("点按说话: after a start the phone refused, the next tap starts again", async () => {
    const { backend } = await renderApp();
    const invoke = jest.spyOn(backend, "invoke");
    await fireEvent.press(await screen.findByTestId("phone-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    invoke.mockClear();
    invoke.mockRejectedValueOnce(new Error("MICROPHONE_DENIED"));
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("点按开始说话");
    });
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await waitFor(() => {
      expect(invoke.mock.calls.filter(([name]) => name === "dictation_start")).toHaveLength(2);
    });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("再次点按，开始识别");
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
  });

  it("regression: a take the computer recognised but could not insert is a notice with its text", () => {
    // User report 2026-10-13: 「未插入：inject: keystroke: enigo: input refused: …」 although the
    // computer had the text in its history.
    const t = zhT.t;
    expect(
      phoneTakeLine(
        {
          state: "failed",
          code: "failed",
          message: "inject: keystroke: enigo: input refused: blocked by UIPI",
          text: "把 fetchUser 改成 async",
        },
        0,
        t,
      ),
    ).toBe("未能写入电脑当前的窗口，文字已保存在电脑的历史记录中：把 fetchUser 改成 async");
    // A failure with nothing recognised still says what went wrong.
    expect(phoneTakeLine({ state: "failed", code: "failed", message: "asr: 401" }, 0, t)).toBe(
      "未写入：asr: 401",
    );
  });
});

const KEY = "1".repeat(64);
const STUDIO = {
  device: {
    device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b",
    public_key: KEY,
    name: "Studio",
    platform: "windows",
    fingerprint: "AB:CD",
    trusted_at: 1_758_700_000,
    last_seen: 1_758_700_600,
  },
  connection: { state: "online" },
} as never;

async function phase(backend: MockBackend, next: DictationPhase) {
  await act(async () => {
    backend.publish({ type: "dictation", ...idleDictation(), phase: next });
    await Promise.resolve();
  });
}

async function take(backend: MockBackend, state: PhoneTakeState, opus?: boolean) {
  await act(async () => {
    backend.publish({
      type: "phone_take",
      take: {
        device: KEY,
        take: 1,
        started_at: Date.now() - 3_000,
        state,
        ...(opus === undefined ? {} : { opus }),
      },
    });
    await Promise.resolve();
  });
}

const stateLine = () => screen.getByTestId("phone-mic-state");

describe("the talk card's lines", () => {
  const t = zhT.t;

  it("words every state of a take sent to a computer", () => {
    expect(phoneTakeLine({ state: "starting" }, 0, t)).toBe("正在打开麦克风…");
    expect(phoneTakeLine({ state: "listening" }, 65_000, t)).toBe("正在录音 · 01:05");
    // The button says 正在识别: the line adds where, and for how long.
    expect(phoneTakeLine({ state: "processing" }, 3_000, t, "Studio")).toBe(
      "Studio · 已用时 00:03",
    );
    expect(phoneTakeLine({ state: "done", text: "好的", pasted: true }, 0, t)).toBe(
      "已写入电脑：好的",
    );
    expect(phoneTakeLine({ state: "done", text: "好的", pasted: false }, 0, t)).toBe(
      "已放到电脑剪贴板：好的",
    );
    expect(phoneTakeLine({ state: "failed", code: "busy", message: "", text: "  " }, 0, t)).toBe(
      "电脑正在听写，稍后再试",
    );
    expect(phoneTakeLine({ state: "cancelled" }, 0, t)).toBe("已取消");
  });

  it("words every phase of a take the phone recognises", () => {
    expect(localTakeLine({ phase: "idle" }, 0, t)).toBe("");
    expect(
      localTakeLine({ phase: "listening", started_at: 0, ready: true, locked: false }, 3_000, t),
    ).toBe("正在录音 · 00:03");
    const processing = (stage: "transcribing" | "refining" | "inserting") =>
      localTakeLine({ phase: "processing", stage, started_at: 0 }, 2_000, t, "Groq");
    // The button says what goes on; the line adds the service and the time, and no word of it twice.
    expect(processing("transcribing")).toBe("Groq · 已用时 00:02");
    expect(processing("refining")).toBe("Groq · 已用时 00:02");
    expect(
      localTakeLine({ phase: "processing", stage: "inserting", started_at: 0 }, 2_000, t),
    ).toBe("已用时 00:02");
    expect(
      localTakeLine(
        {
          phase: "done",
          text: "好的",
          raw_text: "好的",
          chars: 2,
          via: "clipboard",
          refined: false,
          duration_ms: 1_000,
          asr_ms: 100,
          mode: "whole_take",
        },
        0,
        t,
      ),
    ).toBe("已复制到剪贴板：好的");
    expect(localTakeLine({ phase: "failed", message: "", code: "no_speech" }, 0, t)).toBe(
      "没有听到声音",
    );
    expect(localTakeLine({ phase: "failed", message: "asr: 401", code: "asr" }, 0, t)).toMatch(
      /^未完成：/,
    );
    expect(localTakeLine({ phase: "cancelled", injected_chars: 0 }, 0, t)).toBe("已取消");
  });

  it("maps a level in dBFS onto the wave and clamps it", () => {
    expect(levelFraction(-90)).toBe(0);
    expect(levelFraction(-30)).toBe(0.5);
    expect(levelFraction(6)).toBe(1);
  });
});

describe("the talk card on the page", () => {
  it("follows a take the phone recognises: its time and wave while it records, then each outcome", async () => {
    const { backend } = await renderApp();
    const invoke = hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    const button = await screen.findByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, {
      phase: "listening",
      started_at: Date.now(),
      ready: true,
      locked: false,
    });
    expect(await screen.findByTestId("phone-mic-wave")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent(/^正在录音 · /);
    // The take's capture feeds the wave.
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-wave").props.accessibilityValue.now).toBeGreaterThan(0);
    });
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("dictation_stop");
    });
    await phase(backend, { phase: "processing", stage: "refining", started_at: Date.now() });
    expect(await screen.findByText("正在润色")).toBeOnTheScreen();
    expect(stateLine()).toHaveAccessibleName("processing");
    await phase(backend, { phase: "failed", message: "", code: "no_speech" });
    expect(await screen.findByText("没有听到声音")).toBeOnTheScreen();
    await phase(backend, { phase: "cancelled", injected_chars: 0 });
    expect(await screen.findByText("已取消")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent("用手机说话");
  });

  it("records without a wave when the meter cannot start", async () => {
    const { backend } = await renderApp();
    hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    jest.spyOn(backend, "meter").mockRejectedValueOnce(new Error("no meter"));
    const button = await screen.findByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, {
      phase: "listening",
      started_at: Date.now(),
      ready: true,
      locked: false,
    });
    expect(await screen.findByTestId("phone-mic-wave")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-wave").props.accessibilityValue.now).toBe(0);
    await fireEvent(button, "responderTerminate");
  });

  it("lets go of a tapped take that ends on its own", async () => {
    const { backend } = await renderApp();
    await fireEvent.press(await screen.findByTestId("phone-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, {
      phase: "listening",
      started_at: Date.now(),
      ready: true,
      locked: false,
    });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("再次点按，开始识别");
    // The longest recording was reached: the core stopped the take by itself.
    await phase(backend, { phase: "idle" });
    await waitFor(() => {
      expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("点按开始说话");
    });
  });

  it("says why the talk mode or the scene did not change, and clears the scene", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-mic");
    const invoke = jest.spyOn(backend, "invoke");
    invoke.mockRejectedValueOnce(new Error("设置写不进去"));
    await fireEvent.press(screen.getByTestId("phone-talk-mode-tap"));
    expect(await screen.findByText(/设置写不进去/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("phone-scene"));
    const sheet = within(await screen.findByTestId("phone-scene-sheet"));
    await fireEvent.press(sheet.getByRole("radio", { name: "编程开发" }));
    await waitFor(() => {
      expect(backend.peek().settings.pinned_scene).toBeDefined();
    });
    await fireEvent.press(screen.getByTestId("phone-scene"));
    await fireEvent.press(
      within(await screen.findByTestId("phone-scene-sheet")).getByRole("radio", {
        name: "不使用场景",
      }),
    );
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("settings_set_pinned_scene", { id: null });
    });
    invoke.mockRejectedValueOnce(new Error("场景写不进去"));
    await fireEvent.press(screen.getByTestId("phone-scene"));
    await fireEvent.press(
      within(await screen.findByTestId("phone-scene-sheet")).getByRole("radio", { name: "金融" }),
    );
    expect(await screen.findByText(/场景写不进去/)).toBeOnTheScreen();
  });

  it("follows a take sent to a computer, its Opus stream and each outcome", async () => {
    const { backend } = await renderApp({ mock: { devices: [STUDIO] } });
    await screen.findByTestId("phone-route");
    await take(backend, { state: "starting" });
    expect(await screen.findByText("正在打开麦克风…")).toBeOnTheScreen();
    await take(backend, { state: "listening" }, true);
    expect(await screen.findByText("Opus 压缩传输 · 约 24 kbit/s")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-eyebrow")).toHaveTextContent(/^正在录音 · 00:0\d$/);
    await take(backend, { state: "processing" }, true);
    expect(await screen.findByText(/^Studio · 已用时 00:0\d$/)).toBeOnTheScreen();
    await take(backend, { state: "done", text: "会议改到三点", pasted: false });
    expect(await screen.findByText("已放到电脑剪贴板：会议改到三点")).toBeOnTheScreen();
    expect(screen.queryByText("Opus 压缩传输 · 约 24 kbit/s")).toBeNull();
    await take(backend, { state: "failed", code: "failed", message: "x", text: "会议改到三点" });
    expect(await screen.findByText(/^未能写入电脑当前的窗口/)).toBeOnTheScreen();
    await take(backend, { state: "failed", code: "offline", message: "" });
    expect(await screen.findByText("电脑已离线")).toBeOnTheScreen();
    await take(backend, { state: "cancelled" });
    expect(await screen.findByText("已取消")).toBeOnTheScreen();
  });

  it("picks the computer among several online, and says when the start was refused", async () => {
    const LAPTOP = {
      ...(STUDIO as { device: object; connection: object }),
      device: {
        ...(STUDIO as { device: object }).device,
        device_id: "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6c",
        public_key: "2".repeat(64),
        name: "笔记本",
      },
    } as never;
    const { backend } = await renderApp({ mock: { devices: [STUDIO, LAPTOP] } });
    await fireEvent.press(await screen.findByTestId("phone-mic-target"));
    await fireEvent.press(
      within(await screen.findByTestId("phone-mic-target-sheet")).getByRole("radio", {
        name: "笔记本",
      }),
    );
    expect(await screen.findByText("发送到 笔记本")).toBeOnTheScreen();
    const invoke = jest.spyOn(backend, "invoke").mockRejectedValueOnce("电脑正忙");
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    expect(invoke).toHaveBeenCalledWith("phone_take_start", { publicKey: "2".repeat(64) });
    expect(await screen.findByText(/电脑正忙/)).toBeOnTheScreen();
    await fireEvent(button, "responderRelease", touch({ x: 200, y: 500 }));
    expect(invoke).not.toHaveBeenCalledWith("phone_take_stop");
  });
});

describe("the talk button on the card", () => {
  const theme = appTheme("light");
  const LISTENING = (): DictationPhase => ({
    phase: "listening",
    started_at: Date.now(),
    ready: true,
    locked: false,
  });
  const ball = () => screen.getByTestId("phone-mic-ball");
  const drawn = (hue: FunctionHue) => ({ backgroundColor: micBall(theme, hue).mid });
  const DONE = {
    phase: "done",
    text: "好的",
    raw_text: "好的",
    chars: 2,
    via: "clipboard",
    refined: true,
    duration_ms: 1_000,
    asr_ms: 100,
    mode: "whole_take",
  } as const;

  it("keeps an edit temporary when saving history is off", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-mic-hold");
    const edit = jest.spyOn(backend, "historyEdit");
    await act(async () => {
      await backend.invoke("settings_set_history", { enabled: false, keep: 300 });
    });
    await phase(backend, DONE);
    await phase(backend, { phase: "idle" });
    await fireEvent.press(await screen.findByTestId("private-edit"));
    await fireEvent.changeText(screen.getByTestId("temporary-transcript"), "临时修改");
    await fireEvent.press(screen.getByTestId("temporary-copy"));
    await waitFor(() => expect(backend.phoneClipboard).toBe("临时修改"));
    expect(edit).not.toHaveBeenCalled();
    expect(backend.peek().history_total).toBe(0);
  });

  it("shows what a take the phone recognises is at, how it ended for a moment, then rests", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-mic-hold");
    expect(ball()).toHaveStyle(drawn("talk"));
    expect(screen.queryByTestId("phone-mic-band")).toBeNull();
    await phase(backend, {
      phase: "listening",
      started_at: Date.now(),
      ready: true,
      locked: false,
    });
    expect(ball()).toHaveStyle({ backgroundColor: liveBall(theme).mid });
    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(ball()).toHaveStyle(drawn("talk"));
    expect(screen.getByTestId("phone-mic-band")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-hold")).toBeBusy();
    await phase(backend, { phase: "processing", stage: "refining", started_at: Date.now() });
    expect(ball()).toHaveStyle(drawn("polish"));
    await phase(backend, DONE);
    expect(ball()).toHaveStyle(drawn("ok"));
    // The button is ready again; the line with the text stays.
    await waitFor(() => {
      expect(ball()).toHaveStyle(drawn("talk"));
    });
    expect(screen.getByText("已复制到剪贴板：好的")).toBeOnTheScreen();
  });

  it("shows that a take sent to a computer failed, and rests at once after a cancelled one", async () => {
    const { backend } = await renderApp({ mock: { devices: [STUDIO] } });
    await screen.findByTestId("phone-route");
    await take(backend, { state: "processing" });
    expect(screen.getByTestId("phone-mic-band")).toBeOnTheScreen();
    await take(backend, { state: "failed", code: "offline", message: "" });
    expect(ball()).toHaveStyle(drawn("warn"));
    await take(backend, { state: "starting" });
    expect(ball()).toHaveStyle({ backgroundColor: liveBall(theme).mid });
    await take(backend, { state: "cancelled" });
    expect(ball()).toHaveStyle(drawn("talk"));
  });

  it("the lamp beside the line goes with the button, state for state", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-mic-hold");
    const lamp = () => screen.getByTestId("phone-mic-line-lamp");
    const lit = (hue: FunctionHue) => ({ backgroundColor: theme.voltip.fn[hue].mark });
    await phase(backend, {
      phase: "listening",
      started_at: Date.now(),
      ready: true,
      locked: false,
    });
    expect(screen.getByTestId("phone-mic-recording")).toHaveStyle(lit("talk"));
    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(lamp()).toHaveStyle(lit("talk"));
    await phase(backend, { phase: "processing", stage: "refining", started_at: Date.now() });
    expect(lamp()).toHaveStyle(lit("polish"));
    await phase(backend, DONE);
    expect(lamp()).toHaveStyle({ backgroundColor: theme.voltip.ok });
    await phase(backend, { phase: "failed", message: "", code: "no_speech" });
    expect(lamp()).toHaveStyle({ backgroundColor: theme.voltip.warning });
    await phase(backend, { phase: "cancelled", injected_chars: 0 });
    expect(lamp()).toHaveStyle({ backgroundColor: theme.voltip.subtle });
  });

  it("the lamp of a take a computer recognises goes the same way", async () => {
    const { backend } = await renderApp({ mock: { devices: [STUDIO] } });
    await screen.findByTestId("phone-route");
    const lamp = () => screen.getByTestId("phone-mic-line-lamp");
    const lit = (hue: FunctionHue) => ({ backgroundColor: theme.voltip.fn[hue].mark });
    await take(backend, { state: "processing" });
    expect(lamp()).toHaveStyle(lit("talk"));
    await take(backend, { state: "done", text: "好的", pasted: true });
    expect(lamp()).toHaveStyle({ backgroundColor: theme.voltip.ok });
    await take(backend, { state: "failed", code: "offline", message: "" });
    expect(lamp()).toHaveStyle({ backgroundColor: theme.voltip.warning });
  });

  // The longest recording was reached: the core stops a take nobody let go of (the engine's
  // AutoStop). The button kept saying what the next tap or letting go would do, in the recording's
  // look with its rings, through the recognition and the polish; one more tap sent a second stop.
  it("regression: a tapped take the core ends by itself moves on with it", async () => {
    const { backend } = await renderApp();
    await fireEvent.press(await screen.findByTestId("phone-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    const invoke = hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, LISTENING());
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("再次点按，开始识别");
    expect(ball()).toHaveStyle({ backgroundColor: liveBall(theme).mid });

    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(ball()).toHaveStyle(drawn("talk"));
    expect(screen.getByTestId("phone-mic-band")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在识别");
    expect(screen.queryByTestId("phone-mic-cancel")).toBeNull();
    expect(button).toBeDisabled();
    expect(button).not.toBeSelected();
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, { phase: "processing", stage: "refining", started_at: Date.now() });
    expect(ball()).toHaveStyle(drawn("polish"));
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在润色");

    await phase(backend, DONE);
    expect(ball()).toHaveStyle(drawn("ok"));
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("点按开始说话");
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
  });

  it("regression: a take that ends under the holding finger moves on, and letting go sends nothing", async () => {
    const { backend } = await renderApp();
    const invoke = hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    const button = await screen.findByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await phase(backend, LISTENING());
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("松开识别");
    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(ball()).toHaveStyle(drawn("talk"));
    expect(screen.getByTestId("phone-mic-band")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在识别");
    await phase(backend, { phase: "failed", message: "", code: "no_speech" });
    expect(ball()).toHaveStyle(drawn("warn"));
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("按住说话");
    // The finger has held the gesture all along: its release still reaches the button.
    await act(async () => {
      (button.props as { onResponderRelease: (e: unknown) => void }).onResponderRelease(
        touch({ x: 200, y: 500 }),
      );
      await Promise.resolve();
    });
    expect(invoke).not.toHaveBeenCalledWith("dictation_stop");
    expect(invoke).not.toHaveBeenCalledWith("dictation_cancel");
  });

  it("regression: a take the computer ends by itself moves on the same way", async () => {
    const { backend } = await renderApp({ mock: { devices: [STUDIO] } });
    await screen.findByTestId("phone-route");
    const invoke = hold(backend, "phone_take_start", "phone_take_stop", "phone_take_cancel");
    const button = screen.getByTestId("phone-mic-hold");
    await fireEvent(button, "responderGrant", touch({ x: 200, y: 500 }));
    await take(backend, { state: "listening" });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("松开发送到 Studio");
    await take(backend, { state: "processing" });
    expect(screen.getByTestId("phone-mic-band")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在识别");
    await act(async () => {
      (button.props as { onResponderRelease: (e: unknown) => void }).onResponderRelease(
        touch({ x: 200, y: 500 }),
      );
      await Promise.resolve();
    });
    expect(invoke).not.toHaveBeenCalledWith("phone_take_stop");
  });

  it("regression: while it cannot be pressed the button says what goes on, in a quieter colour", async () => {
    // It was disabled but still said 按住说话 in the colour of a button that can be pressed; with a
    // take of the floating bubble it looked like one a tap would end.
    const { backend } = await renderApp({
      bubble: fakeBubble({
        enabled: true,
        running: true,
        permissions: { microphone: true, overlay: true, notifications: true },
      }),
    });
    const button = await screen.findByTestId("phone-mic-hold");
    const label = () => screen.getByTestId("phone-mic-label");
    const quiet = { color: theme.colors.onSurfaceVariant };
    expect(label()).toHaveTextContent("按住说话");
    expect(label()).toHaveStyle({ color: theme.colors.onSurface });
    expect(button).not.toHaveStyle({ opacity: 0.45 });

    await phase(backend, LISTENING());
    expect(button).toBeDisabled();
    await waitFor(() => {
      expect(label()).toHaveTextContent("正在用悬浮球录音");
    });
    expect(label()).toHaveStyle(quiet);
    expect(button).toHaveStyle({ opacity: 0.45 });
    expect(button).toHaveAccessibleName("正在用悬浮球录音");

    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(label()).toHaveTextContent("正在识别");
    expect(label()).toHaveStyle(quiet);
    await phase(backend, { phase: "processing", stage: "refining", started_at: Date.now() });
    expect(label()).toHaveTextContent("正在润色");
    expect(label()).toHaveStyle(quiet);
    expect(button).not.toHaveStyle({ opacity: 0.45 });

    await phase(backend, DONE);
    expect(label()).toHaveTextContent("按住说话");
    expect(label()).toHaveStyle({ color: theme.colors.onSurface });
  });

  it("regression: the line under 正在识别 adds the service and the time instead of saying it again", async () => {
    // The button said 正在识别 and the lamp right under it 「正在识别…」.
    const { backend } = await renderApp({
      mock: {
        settings: {
          engines: { ...defaultEngineSettings(), asr_provider: "groq", llm_provider: "groq" },
        },
      },
    });
    await screen.findByTestId("phone-mic-hold");
    const line = () => screen.getByTestId("phone-mic-line");
    const began = Date.now() - 65_000;
    await phase(backend, {
      phase: "processing",
      stage: "transcribing",
      started_at: began,
      stage_started_at: Date.now() - 4_000,
    });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在识别");
    // The step's own time, not the take's.
    await waitFor(() => {
      expect(line()).toHaveTextContent(/^Groq · whisper-large-v3-turbo · 已用时 00:0[4-9]$/);
    });
    expect(screen.getAllByText(/正在识别/)).toHaveLength(1);
    await phase(backend, {
      phase: "processing",
      stage: "refining",
      started_at: began,
      stage_started_at: Date.now(),
    });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在润色");
    expect(line()).toHaveTextContent(/^Groq · \S.* · 已用时 00:0\d$/);
    expect(screen.getAllByText(/正在润色/)).toHaveLength(1);
  });

  it("regression: how to press the button goes while it cannot be pressed", async () => {
    // Under 正在识别 the card still said what letting go would do and how to cancel.
    const { backend } = await renderApp();
    const button = await screen.findByTestId("phone-mic-hold");
    expect(screen.getByTestId("phone-mic-route")).toBeOnTheScreen();
    expect(screen.getByText("手指滑出按钮再松开则取消")).toBeOnTheScreen();

    await phase(backend, { phase: "processing", stage: "transcribing", started_at: Date.now() });
    expect(screen.getByTestId("phone-mic-label")).toHaveTextContent("正在识别");
    expect(screen.queryByTestId("phone-mic-route")).toBeNull();
    expect(screen.queryByText("手指滑出按钮再松开则取消")).toBeNull();
    expect(button).not.toHaveProp("accessibilityHint");

    await phase(backend, DONE);
    expect(screen.getByTestId("phone-mic-route")).toBeOnTheScreen();
    expect(screen.getByText("手指滑出按钮再松开则取消")).toBeOnTheScreen();
    expect(button).toHaveProp("accessibilityHint", "松开后在手机上识别并润色，结果自动复制");
  });

  it("regression: the wave stops drawing while another page covers the card, and goes on after", async () => {
    // A tapped take goes on while the user looks elsewhere; the hidden wave drew all its frames.
    const { backend } = await renderApp();
    let hear: ((frame: LevelFrame) => void) | undefined;
    jest.spyOn(backend, "meter").mockImplementation((_device, onLevel) => {
      hear = onLevel;
      return Promise.resolve(() => undefined);
    });
    await fireEvent.press(await screen.findByTestId("phone-talk-mode-tap"));
    await waitFor(() => {
      expect(backend.peek().settings.phone_talk).toBe("tap");
    });
    hold(backend, "dictation_start", "dictation_stop", "dictation_cancel");
    await fireEvent(
      screen.getByTestId("phone-mic-hold"),
      "responderGrant",
      touch({ x: 200, y: 500 }),
    );
    await phase(backend, LISTENING());
    const level = (rms_dbfs: number) =>
      act(async () => {
        hear?.({
          rms_dbfs,
          peak_dbfs: rms_dbfs,
          clipping: false,
          sample_rate_hz: 16_000,
          channels: 1,
          seq: 0,
        });
        await Promise.resolve();
      });
    const heights = () =>
      screen
        .getByTestId("phone-mic-wave", { includeHiddenElements: true })
        .children.map((bar) =>
          typeof bar === "string"
            ? 0
            : Number(StyleSheet.flatten(bar.props.style as ViewStyle)?.height),
        );
    const tallest = () => Math.max(...heights());
    /** Ten of the wave's own frames: enough for a level to show, were it drawing. */
    const frames = () =>
      act(
        () =>
          new Promise<void>((done) => {
            const until = Date.now() + 320;
            requestAnimationFrame(function frame() {
              if (Date.now() < until) requestAnimationFrame(frame);
              else done();
            });
          }),
      );
    await level(-50);
    await waitFor(() => {
      expect(tallest()).toBeGreaterThan(0);
    });
    const low = tallest();

    await openTab("settings");
    let shown = heights();
    await level(-6);
    await frames();
    expect(heights()).toEqual(shown);
    await openSettingsGroup("general");
    shown = heights();
    await level(-6);
    await frames();
    expect(heights()).toEqual(shown);

    // The levels heard meanwhile are there: the wave stands where it would have.
    await fireEvent.press(await screen.findByTestId("header-back"));
    await openTab("talk");
    await waitFor(() => {
      expect(tallest()).toBeGreaterThan(low * 2);
    });
  });

  it("rests on a page opened after a take ended", async () => {
    const { backend } = await renderApp();
    await screen.findByTestId("phone-mic-hold");
    await phase(backend, DONE);
    expect(ball()).toHaveStyle(drawn("talk"));
  });
});
