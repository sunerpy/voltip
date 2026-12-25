import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type DictationPhase,
  type HomeAnswer,
  type OverlayStyle,
  OVERLAY_SIZES,
  defaultOverlayStyle,
  homeAnswerCard,
} from "@voltip/shared";
import { LevelHistory } from "../wave/history";
import {
  LIVE_CAPTION_MAX_CHARS,
  LiveCaption,
  PILL_CAPTIONS,
  PILL_DEFAULT_LABEL,
  PILL_METRICS,
  PILL_STATES,
  Pill,
  clipLiveCaption,
  clipTail,
} from "./Pill";

/** The default look with some of it changed. */
const looks = (style: Partial<OverlayStyle>): OverlayStyle => ({
  ...defaultOverlayStyle(),
  ...style,
});
/** The capsule's box as it is drawn: what must not change while a take runs. */
const capsuleBox = () => {
  const { width, height } = screen.getByTestId("pill-capsule").style;
  return { width, height };
};

describe("Pill", () => {
  it("renders all eight states plus blocked, unfocusable", () => {
    for (const state of PILL_STATES) {
      const { unmount } = render(<Pill state={state} history={new LevelHistory()} />);
      const pill = screen.getByRole("status");
      expect(pill).toHaveAttribute("data-state", state);
      expect(pill).toHaveAttribute("tabindex", "-1");
      expect(PILL_CAPTIONS[state].length).toBeGreaterThan(0);
      unmount();
    }
  });

  it("shows the default label for every state that carries text", () => {
    // armed is the compact three-dot capsule: its label is the accessible name, not drawn text.
    const labelled = PILL_STATES.filter(
      (s) => s !== "listening" && s !== "locked" && s !== "armed",
    );
    for (const state of labelled) {
      const { unmount } = render(<Pill state={state} />);
      expect(screen.getByText(PILL_DEFAULT_LABEL[state])).toBeInTheDocument();
      unmount();
    }
    render(<Pill state="armed" />);
    expect(
      screen.getByRole("img", { name: new RegExp(PILL_DEFAULT_LABEL.armed) }),
    ).toBeInTheDocument();
  });

  it("wires copy / stop actions and optional readouts", async () => {
    const user = userEvent.setup();
    const onCopy = vi.fn();
    const onStop = vi.fn();
    render(<Pill state="error" label="未写入 · 目标窗口没有焦点" onCopy={onCopy} />);
    await user.click(screen.getByRole("button", { name: "复制文本" }));
    expect(onCopy).toHaveBeenCalled();
    render(<Pill state="locked" readout="01:24" onStop={onStop} mode="云端 openai" />);
    await user.click(screen.getByRole("button", { name: "结束录音" }));
    expect(onStop).toHaveBeenCalled();
    expect(screen.getByText("01:24")).toBeInTheDocument();
    expect(screen.getByText("云端 openai")).toBeInTheDocument();
    render(
      <Pill state="inserted" label="已写入 · 42 字" via="VS Code" readout="0.8 s · WM_PASTE" />,
    );
    expect(screen.getByText("→ VS Code")).toBeInTheDocument();
    expect(screen.queryByTestId("pill-note")).toBeNull();
    render(<Pill state="cancel-armed" readout="Esc 已按下 · 00:07" />);
    expect(screen.getByText("Esc 已按下 · 00:07")).toBeInTheDocument();
    render(<Pill state="listening" readout="00:07" keys="Esc" />);
    expect(screen.getByText("00:07")).toBeInTheDocument();
    render(<Pill state="processing" readout="0.9 s" label="润色中" mode="LLM" />);
    expect(screen.getByText("润色中")).toBeInTheDocument();
    render(<Pill state="armed" keys="Ctrl Alt Space" />);
    // Compact resting capsule: the hotkey is announced, not drawn (52 px pill).
    expect(screen.getByRole("img", { name: /Ctrl Alt Space/ })).toBeInTheDocument();
  });
});

describe("Pill cancel button and step time", () => {
  const cancel = { onCancel: () => undefined };

  it("regression: one way to give up a running take, whose name says that Esc does it; nothing else in the pill repeats it", () => {
    // The box had a red Esc 取消 beside the capsule's ×: twice the same, and the loudest thing in it.
    for (const state of ["listening", "locked", "processing"] as const) {
      for (const words of [{}, { live: { committed: "你好。", current: "" }, preview: "你好。" }]) {
        const { unmount } = render(<Pill state={state} {...words} {...cancel} />);
        const button = screen.getByRole("button", { name: "取消（Esc）" });
        expect(screen.getByTestId("pill-capsule")).toContainElement(button);
        expect(button).toHaveAttribute("title", "取消（Esc）");
        expect(screen.getByTestId("pill-box")).not.toHaveTextContent(/Esc|取消/);
        unmount();
      }
    }
    for (const state of ["armed", "inserted", "error", "cancel-armed", "blocked"] as const) {
      const { unmount } = render(<Pill state={state} {...cancel} />);
      expect(screen.queryByRole("button", { name: /取消/ })).toBeNull();
      unmount();
    }
  });

  it("regression: Esc is not named where it cancels nothing, and the button stays", () => {
    // A pure Wayland session gives no application the key: the pill named it all the same.
    for (const state of ["listening", "processing"] as const) {
      const { unmount } = render(<Pill state={state} cancelKey={false} {...cancel} />);
      expect(screen.getByRole("button", { name: "取消" })).toHaveAttribute("title", "取消");
      unmount();
    }
    render(<Pill state="listening" cancelKey={false} stopKey={["右 Alt"]} {...cancel} />);
    expect(screen.getByTestId("pill-key-hint")).toHaveTextContent(/^再按右 Alt结束$/);
  });

  it("regression: a processing pill shows the step time it is given and no fixed 0.0 s", () => {
    const { rerender } = render(<Pill state="processing" />);
    expect(screen.queryByTestId("pill-stage-time")).toBeNull();
    expect(screen.getByRole("status")).not.toHaveTextContent("0.0 s");
    rerender(<Pill state="processing" readout="1.4 s" />);
    expect(screen.getByTestId("pill-stage-time")).toHaveTextContent("1.4 s");
  });
});

describe("Pill live preview (docs/dictation.md §11)", () => {
  it("the preview tag names whose words the caption shows (docs/dictation.md §11.10), plain 预览 when it is not said", () => {
    const { rerender } = render(
      <Pill state="listening" live={{ committed: "", current: "你好", tag: "预览 · 豆包语音" }} />,
    );
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览 · 豆包语音$/);
    expect(screen.getByTestId("pill-live")).toHaveTextContent(/^你好$/);
    // Beside where the audio goes, over the words.
    expect(screen.getByTestId("pill-head")).toHaveTextContent(/本地·预览 · 豆包语音/);
    expect(screen.getByTestId("pill-box")).toHaveTextContent(/预览 · 豆包语音.*你好/);
    rerender(
      <Pill state="listening" live={{ committed: "", current: "你好", tag: "预览 · 本地模型" }} />,
    );
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览 · 本地模型$/);
    rerender(<Pill state="listening" live={{ committed: "", current: "你好" }} />);
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览$/);
    // The service that recognises writes them: it is named already.
    rerender(
      <Pill state="listening" mode="内置服务" live={{ committed: "", current: "你好", tag: "" }} />,
    );
    expect(screen.queryByTestId("pill-live-tag")).toBeNull();
    expect(screen.getByTestId("pill-head")).toHaveTextContent(/^内置服务00:00$/);
  });

  // The row read 「麦克风 · 云端 · 预览·内置服务」: the tag's own dot stood in the narrow spaces of its text.
  it("regression: the dot inside the preview's tag has the room of the other dots of its row", () => {
    render(
      <Pill state="listening" live={{ committed: "", current: "你好", tag: "预览 · 本地模型" }} />,
    );
    const tag = screen.getByTestId("pill-live-tag");
    const dot = within(tag).getByText("·");
    expect(dot).not.toBe(tag);
    expect(dot).toHaveClass("mx-[0.2em]");
    expect(tag.textContent).toBe("预览 · 本地模型");
  });

  it("regression: a caption clipped to its tail keeps the preview tag that names its source (docs/dictation.md §11.10)", () => {
    const long = "把这段逻辑抽成一个 helper，然后在 session assembly 里复用，再补一个回归测试";
    expect(Array.from(long).length).toBeGreaterThan(LIVE_CAPTION_MAX_CHARS);
    expect(clipLiveCaption({ committed: long, current: "", tag: "预览 · 豆包语音" })).toMatchObject(
      {
        clipped: true,
        tag: "预览 · 豆包语音",
      },
    );
    render(
      <Pill
        state="listening"
        look={looks({ text: "line" })}
        live={{ committed: long, current: "好", tag: "预览 · 本地模型" }}
      />,
    );
    expect(screen.getByTestId("pill-live")).toHaveAttribute("data-clipped", "true");
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览 · 本地模型$/);
  });

  it("regression: listening draws a two-tone live caption in the box above the waveform with a 预览 tag; the capsule under it stays as it is", () => {
    const { rerender } = render(
      <Pill
        state="listening"
        readout="00:03"
        live={{ committed: "把 fetchUser 改成 async，", current: "然后加上错误" }}
      />,
    );
    const pill = screen.getByRole("status");
    const box = screen.getByTestId("pill-box");
    const capsule = screen.getByTestId("pill-capsule");
    expect(box.nextElementSibling).toBe(capsule);
    expect(within(capsule).getByTestId("level-wave")).toBeInTheDocument();
    const resting = capsuleBox();
    const line = screen.getByTestId("pill-live");
    expect(box).toContainElement(line);
    expect(screen.getByTestId("pill-live-committed")).toHaveTextContent(
      "把 fetchUser 改成 async，",
    );
    expect(screen.getByTestId("pill-live-committed")).not.toHaveClass("text-pill-muted");
    expect(screen.getByTestId("pill-live-current")).toHaveTextContent("然后加上错误");
    expect(screen.getByTestId("pill-live-current")).toHaveClass("text-pill-muted");
    // CJK boundary: no space between the committed sentence and the current one.
    expect(line).toHaveTextContent(/把 fetchUser 改成 async，然后加上错误$/);
    expect(box).toHaveTextContent(/预览.*然后加上错误/);
    expect(line).not.toHaveAttribute("data-clipped");
    // The clock and where the audio goes are still there.
    expect(pill).toHaveTextContent("00:03");
    expect(pill).toHaveTextContent("本地");
    // Latin boundary: one space between committed and current.
    rerender(<Pill state="listening" live={{ committed: "Hello.", current: "How are" }} />);
    expect(screen.getByTestId("pill-live")).toHaveTextContent(/^Hello\. How are/);
    // Only the current sentence so far: nothing committed yet.
    rerender(<Pill state="listening" live={{ committed: "", current: "把这段" }} />);
    expect(screen.getByTestId("pill-live-committed")).toBeEmptyDOMElement();
    expect(screen.getByTestId("pill-live-current")).toHaveTextContent("把这段");
    // Without a preview the capsule is the same one, and the box says no words.
    rerender(<Pill state="listening" readout="00:03" />);
    expect(capsuleBox()).toEqual(resting);
    expect(screen.queryByTestId("pill-live")).toBeNull();
  });

  it("regression: while listening a notice with a warning lamp says what happens to the rest of the text, above the waveform, also before any words (docs/dictation.md §12, §14.3)", () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: after a window switch, or when the
    // live session of a streaming take stopped, the pill went on as if nothing had happened.
    const { rerender } = render(
      <Pill
        state="listening"
        readout="00:05"
        live={{ committed: "你好，世界。", current: "今天" }}
        notice="窗口已切换，余下的文字录音结束后复制"
      />,
    );
    const pill = screen.getByRole("status");
    const resting = capsuleBox();
    expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-live-notice"));
    expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
      "窗口已切换，余下的文字录音结束后复制",
    );
    // The words stay, the notice takes the preview tag's place (in English the two leave no room
    // for the words), and the waveform row is unchanged.
    expect(screen.getByTestId("pill-live")).toHaveTextContent(/^你好，世界。今天$/);
    expect(screen.queryByTestId("pill-live-tag")).toBeNull();
    expect(pill).toHaveTextContent("00:05");
    // No words yet: the notice alone above the waveform.
    rerender(
      <Pill state="listening" readout="00:01" notice="实时识别中断，录音结束后补齐其余文字" />,
    );
    expect(capsuleBox()).toEqual(resting);
    expect(screen.queryByTestId("pill-live")).toBeNull();
    expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-live-notice"));
    expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(
      "实时识别中断，录音结束后补齐其余文字",
    );
    // Without one the pill is as before: the words with their tag; other states draw none.
    rerender(<Pill state="listening" live={{ committed: "你好，世界。", current: "今天" }} />);
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent("预览");
    rerender(<Pill state="listening" readout="00:01" />);
    expect(capsuleBox()).toEqual(resting);
    expect(screen.queryByTestId("pill-live-notice")).toBeNull();
    rerender(<Pill state="processing" notice="实时识别中断，录音结束后补齐其余文字" />);
    expect(screen.queryByTestId("pill-live-notice")).toBeNull();
  });

  it("regression: on one line a long live caption keeps its tail — a leading ellipsis, at most 40 characters, the current sentence always visible", () => {
    const committed = "一二三四五六七八九十".repeat(4); // 40 chars
    render(
      <Pill
        state="listening"
        look={looks({ text: "line" })}
        live={{ committed, current: "正在说的这句" }}
      />,
    );
    const line = screen.getByTestId("pill-live");
    expect(line).toHaveAttribute("data-clipped", "true");
    const shown = screen.getByTestId("pill-live-committed").textContent ?? "";
    expect(shown.startsWith("…")).toBe(true);
    expect(Array.from(shown.slice(1)).length + Array.from("正在说的这句").length).toBe(
      LIVE_CAPTION_MAX_CHARS,
    );
    expect(screen.getByTestId("pill-live-current")).toHaveTextContent("正在说的这句");
    // Pure helpers: committed is cut first; a current sentence longer than the budget is cut too.
    expect(clipLiveCaption({ committed: "abc", current: "de" }, 5)).toEqual({
      committed: "abc",
      current: "de",
      clipped: false,
    });
    expect(clipLiveCaption({ committed: "abcdef", current: "gh" }, 5)).toEqual({
      committed: "…def",
      current: "gh",
      clipped: true,
    });
    expect(clipLiveCaption({ committed: "ab", current: "cdefgh" }, 4)).toEqual({
      committed: "",
      current: "…efgh",
      clipped: true,
    });
    // Exactly the committed text is cut: the ellipsis still marks the cut.
    expect(clipLiveCaption({ committed: "abc", current: "defgh" }, 5)).toEqual({
      committed: "",
      current: "…defgh",
      clipped: true,
    });
    expect(clipTail("把 fetchUser 改成 async，然后加上错误处理。", 6)).toBe("…上错误处理。");
    expect(clipTail("short")).toBe("short");
  });

  it("regression: a locked take shows the lock mark in place of the lamp and keeps the caption; pasted sentences are drawn fainter and are the first to be clipped (docs/dictation.md §12–§13)", () => {
    const { rerender } = render(<Pill state="listening" readout="00:09" locked />);
    const lock = screen.getByTestId("pill-lock");
    expect(lock).toHaveAttribute("aria-label", "已锁定 · 再按一次结束");
    expect(lock.querySelector('[data-icon="lock"]')).not.toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("00:09");
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "listening");
    rerender(<Pill state="listening" readout="00:09" />);
    expect(screen.queryByTestId("pill-lock")).toBeNull();
    // live_inject: the pasted sentence is fainter than the committed one, which is fainter than
    // nothing; the current sentence keeps its muted tone; CJK boundaries get no space.
    rerender(
      <Pill
        state="listening"
        locked
        live={{ injected: "把这段逻辑抽成一个 helper，", committed: "然后复用。", current: "最后" }}
      />,
    );
    expect(screen.getByTestId("pill-lock")).toBeInTheDocument();
    const injected = screen.getByTestId("pill-live-injected");
    expect(injected).toHaveTextContent("把这段逻辑抽成一个 helper，");
    expect(injected).toHaveClass("text-pill-muted", "opacity-60");
    expect(injected).toHaveAttribute("title", "已输入到当前窗口");
    expect(screen.getByTestId("pill-live-committed")).toHaveTextContent("然后复用。");
    expect(screen.getByTestId("pill-live-committed")).not.toHaveClass("text-pill-muted");
    expect(screen.getByTestId("pill-live")).toHaveTextContent(
      /^把这段逻辑抽成一个 helper，然后复用。最后$/,
    );
    // Nothing pasted yet: no injected span at all.
    rerender(<Pill state="listening" live={{ injected: "", committed: "a.", current: "b" }} />);
    expect(screen.queryByTestId("pill-live-injected")).toBeNull();
    expect(screen.getByTestId("pill-live")).toHaveTextContent(/^a\. b/);
    // Clipping drops the pasted text first, then the committed text; the ellipsis marks the first
    // surviving part; the `injected` key is only reported when it was given.
    expect(clipLiveCaption({ injected: "abc", committed: "def", current: "gh" }, 6)).toEqual({
      injected: "…c",
      committed: "def",
      current: "gh",
      clipped: true,
    });
    expect(clipLiveCaption({ injected: "abc", committed: "def", current: "gh" }, 4)).toEqual({
      injected: "",
      committed: "…ef",
      current: "gh",
      clipped: true,
    });
    expect(clipLiveCaption({ injected: "abc", committed: "de", current: "fgh" }, 2)).toEqual({
      injected: "",
      committed: "",
      current: "…gh",
      clipped: true,
    });
    expect(clipLiveCaption({ injected: "ab", committed: "c", current: "d" }, 9)).toEqual({
      injected: "ab",
      committed: "c",
      current: "d",
      clipped: false,
    });
    expect(clipLiveCaption({ committed: "abcdef", current: "gh" }, 5)).not.toHaveProperty(
      "injected",
    );
  });

  it("regression: waiting for the microphone parks the timer at 00:00 with a hint; processing shows the preview under the stage", () => {
    const { rerender } = render(<Pill state="listening" readout="00:07" waiting />);
    expect(screen.getByRole("status")).toHaveTextContent("00:00");
    expect(screen.getByRole("status")).not.toHaveTextContent("00:07");
    expect(screen.getByTestId("pill-waiting")).toHaveTextContent("正在打开麦克风");
    rerender(<Pill state="listening" readout="00:07" />);
    expect(screen.queryByTestId("pill-waiting")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("00:07");
    rerender(
      <Pill state="processing" label="正在识别…" preview="把 fetchUser 改成 async，然后加上错误" />,
    );
    expect(screen.getByTestId("pill-preview")).toHaveTextContent(
      "把 fetchUser 改成 async，然后加上错误",
    );
    expect(screen.getByTestId("pill-preview")).toHaveClass("text-pill-muted");
    expect(screen.getByText("正在识别…")).toBeInTheDocument();
    // An empty preview leaves the stage alone; the final result never shows a preview.
    rerender(<Pill state="processing" label="正在识别…" preview="" />);
    expect(screen.getByText("正在识别…")).toBeInTheDocument();
    expect(screen.queryByTestId("pill-preview")).toBeNull();
    rerender(<Pill state="inserted" label="已写入 3 字" preview="ignored" />);
    expect(screen.queryByTestId("pill-preview")).toBeNull();
  });

  it("regression: the matched scene is a tag right after the mode tag while listening, locked and processing, and nowhere else (docs/dictation.md section 18.6)", () => {
    const { rerender } = render(<Pill state="listening" mode="云端" scene="聊天" />);
    const tag = screen.getByTestId("pill-scene");
    expect(tag).toHaveTextContent("聊天");
    expect(tag).toHaveAttribute("title", "场景：聊天");
    // Right after the mode tag, a dot between them.
    const about = () => screen.getByTestId("pill-about").textContent;
    expect(about()).toBe("云端·聊天");
    rerender(<Pill state="locked" mode="云端" scene="聊天" />);
    expect(about()).toBe("云端·聊天");
    rerender(<Pill state="processing" mode="LLM" scene="聊天" />);
    expect(about()).toBe("LLM·聊天");
    for (const state of ["inserted", "error", "armed"] as const) {
      rerender(<Pill state={state} scene="聊天" />);
      expect(screen.queryByTestId("pill-scene")).toBeNull();
    }
    // No scene, or an empty name: no tag.
    rerender(<Pill state="listening" mode="云端" />);
    expect(screen.queryByTestId("pill-scene")).toBeNull();
    rerender(<Pill state="listening" mode="云端" scene="" />);
    expect(screen.queryByTestId("pill-scene")).toBeNull();
  });

  it("regression: the dot before 预览 is there when 预览 joins the row during a take", () => {
    // Seen in the real app on Linux: in 5 of 7 first takes after a start the header read
    // "Mic · Built-inPreview" (or "ChatPreview") to the end. The dot was a pseudo-element of every tag
    // but the last, and WebKitGTK did not style the tag again that stopped being the last.
    const row = { state: "listening", source: "Mic", mode: "Built-in", scene: "Chat" } as const;
    const { rerender } = render(<Pill {...row} />);
    const about = screen.getByTestId("pill-about");
    expect(about.textContent).toBe("Mic·Built-in·Chat");
    rerender(<Pill {...row} live={{ committed: "", current: "Could we", tag: "Preview" }} />);
    expect(about.textContent).toBe("Mic·Built-in·Chat·Preview");
    expect(screen.getByTestId("pill-scene").textContent).toBe("Chat");
    // A dot stands between two tags only, and no rule of the style sheet draws one.
    rerender(<Pill {...row} source={undefined} scene={undefined} />);
    expect(about.textContent).toBe("Built-in");
    expect(about.innerHTML).not.toContain("after:");
  });

  it("regression: a take names what it records before the mode tag and a long take counts its segments after the timer while it records, nowhere else (docs/dictation.md section 22)", () => {
    const { rerender } = render(
      <Pill
        state="listening"
        mode="云端"
        source="麦克风 + 系统音频"
        progress="已识别 12 段"
        readout="1:02:03"
        scene="会议"
      />,
    );
    const source = screen.getByTestId("pill-source");
    expect(source).toHaveTextContent("麦克风 + 系统音频");
    expect(screen.getByTestId("pill-about").textContent).toBe("麦克风 + 系统音频·云端·会议");
    const count = screen.getByTestId("pill-progress");
    expect(count).toHaveTextContent("已识别 12 段");
    expect(screen.getByText("1:02:03").nextElementSibling).toBe(count);
    rerender(
      <Pill state="locked" mode="云端" source="麦克风 + 系统音频" progress="已识别 12 段" />,
    );
    expect(screen.getByTestId("pill-source")).toHaveTextContent("麦克风 + 系统音频");
    expect(screen.getByTestId("pill-progress")).toHaveTextContent("已识别 12 段");
    for (const state of ["processing", "inserted", "error", "armed", "blocked"] as const) {
      rerender(<Pill state={state} source="麦克风 + 系统音频" progress="已识别 12 段" />);
      expect(screen.getByRole("status")).toHaveAttribute("data-state", state);
      expect(screen.queryByTestId("pill-source")).toBeNull();
      expect(screen.queryByTestId("pill-progress")).toBeNull();
    }
    rerender(<Pill state="listening" source="" progress="" />);
    expect(screen.queryByTestId("pill-source")).toBeNull();
    expect(screen.queryByTestId("pill-progress")).toBeNull();
  });

  it("regression: a voice edit leads the box with its kind tag in every state of a take and the resting and blocked capsules never show it (section 19)", () => {
    const { rerender } = render(<Pill state="listening" mode="云端" tag="编辑" />);
    const tag = screen.getByTestId("pill-tag");
    expect(tag).toHaveTextContent("编辑");
    expect(screen.getByTestId("pill-head").firstElementChild).toBe(tag);
    // The capsule's icon carries the same name.
    expect(screen.getByRole("img", { name: "编辑" })).toBeInTheDocument();
    // With the live caption under it the tag still leads.
    rerender(<Pill state="listening" tag="编辑" live={{ committed: "", current: "改得更正式" }} />);
    expect(screen.getByTestId("pill-head").firstElementChild).toBe(screen.getByTestId("pill-tag"));
    for (const state of ["locked", "processing", "inserted", "error", "cancel-armed"] as const) {
      rerender(<Pill state={state} tag="编辑" />);
      expect(screen.getByTestId("pill-tag")).toHaveTextContent("编辑");
    }
    for (const state of ["armed", "blocked"] as const) {
      rerender(<Pill state={state} tag="编辑" />);
      expect(screen.queryByTestId("pill-tag")).toBeNull();
    }
    // A dictation carries no tag.
    rerender(<Pill state="listening" />);
    expect(screen.queryByTestId("pill-tag")).toBeNull();
    rerender(<Pill state="listening" tag="" />);
    expect(screen.queryByTestId("pill-tag")).toBeNull();
  });
});

describe("LiveCaption", () => {
  it("shows preview / final / failed tiers, ellipsis when empty and queue depth", () => {
    const { rerender } = render(
      <LiveCaption committed="" tail="" tier="preview" elapsed="00:00" engine="zipformer · 本地" />,
    );
    expect(screen.getByText("……")).toBeInTheDocument();
    expect(screen.getByText("预览")).toBeInTheDocument();
    rerender(
      <LiveCaption
        committed="把 fetchUser 改成 async"
        tail="然后加三次 retry"
        tier="final"
        elapsed="00:12"
        engine="e"
        queueDepth={1}
      />,
    );
    expect(screen.getByText("最终")).toHaveClass("bg-accent-soft");
    expect(screen.getByText("然后加三次 retry")).toHaveClass("text-fg-subtle");
    expect(screen.getByText("1 条排队中")).toBeInTheDocument();
    rerender(<LiveCaption committed="x" tail="" tier="failed" elapsed="00:01" engine="e" />);
    expect(screen.getByText("出错了")).toBeInTheDocument();
    expect(screen.getByText("x")).toHaveClass("text-fg-subtle");
  });
});

describe("Pill width", () => {
  it("regression: the widest pill stays inside the 480 px overlay window; what can be cut gives way", () => {
    // Browser measurement 2026-09-29: a long scene name, the waiting hint and the Esc hint made the
    // listening pill 533 px wide, and the 480 px overlay window cut it off.
    for (const size of OVERLAY_SIZES) {
      for (const state of ["listening", "locked", "processing"] as const) {
        const { container, unmount } = render(
          <Pill
            state={state}
            look={looks({ size })}
            waiting={state === "listening"}
            scene="代码评审与重构场景名称很长"
            mode="云端"
            source="麦克风 + 系统音频"
            target="写入 一个名字很长的应用程序"
            progress="已识别 120 段"
            readout="1:02:03"
          />,
        );
        const pill = container.querySelector('[role="status"]');
        // And inside a window that a larger text size of the system makes narrower than that.
        expect(pill?.className, `${state} pill`).toContain("max-w-[min(464px,100%)]");
        const box = screen.getByTestId("pill-box");
        expect(Number.parseFloat(box.style.maxWidth), `${state} box`).toBeLessThanOrEqual(464);
        expect(Number.parseFloat(screen.getByTestId("pill-capsule").style.width)).toBe(
          PILL_METRICS[size].width,
        );
        for (const part of [
          screen.getByTestId("pill-scene"),
          state === "processing" ? undefined : screen.getByTitle("写入 一个名字很长的应用程序"),
        ]) {
          if (part === undefined) continue;
          for (const cls of ["max-w-", "truncate"]) {
            expect(part.className, `${state} ${part.textContent}`).toContain(cls);
          }
        }
        unmount();
      }
    }
  });
});

describe("Pill result card (docs/dictation.md §28)", () => {
  it("draws the card's buttons in order after its sentence, then 关闭; the sentence is read in full", async () => {
    const user = userEvent.setup();
    const paste = vi.fn();
    const copy = vi.fn();
    const dismiss = vi.fn();
    for (const state of ["inserted", "error"] as const) {
      const { container, unmount } = render(
        <Pill
          state={state}
          label="未写入"
          history={new LevelHistory()}
          readout="剪贴板"
          via="VS Code"
          actions={[
            { label: "粘贴", onClick: paste, primary: true },
            { label: "复制", onClick: copy },
          ]}
          onDismiss={dismiss}
        />,
      );
      const buttons = screen
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent);
      expect(buttons).toEqual(["粘贴", "复制", "关闭"]);
      await user.click(screen.getByRole("button", { name: "粘贴" }));
      await user.click(screen.getByRole("button", { name: "复制" }));
      await user.click(screen.getByRole("button", { name: "关闭" }));
      // A card has none of the inserted pill's flourishes; its sentence wraps instead of being cut.
      expect(container.querySelector('[data-testid="level-wave"]')).toBeNull();
      expect(screen.queryByText("→ VS Code")).toBeNull();
      expect(screen.queryByText("剪贴板")).toBeNull();
      expect(screen.getByTestId("pill-card-text").className).not.toContain("truncate");
      expect(screen.getByTestId("pill-card-text")).toHaveAttribute("title", "未写入");
      unmount();
    }
    expect([paste.mock.calls.length, copy.mock.calls.length, dismiss.mock.calls.length]).toEqual([
      2, 2, 2,
    ]);
  });

  it("says what the last button did in place of the note, and a pill without a card is unchanged", () => {
    const { rerender } = render(
      <Pill
        state="error"
        label="识别失败"
        note="录音已保留"
        feedback="已复制"
        actions={[{ label: "复制", onClick: () => undefined }]}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByTestId("pill-feedback")).toHaveTextContent("已复制");
    expect(screen.queryByTestId("pill-note")).toBeNull();
    rerender(<Pill state="error" label="识别失败" note="录音已保留" />);
    expect(screen.queryByTestId("pill-feedback")).toBeNull();
    expect(screen.getByTestId("pill-note")).toHaveTextContent("录音已保留");
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
    rerender(<Pill state="inserted" label="已写入 9 字" readout="粘贴" />);
    expect(screen.getByText("粘贴")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Pill answer card (docs/dictation.md §36)", () => {
  const target = (name: string) => ({ name, kind: "entity" });
  const answered = (
    answer: Partial<HomeAnswer>,
    text = "打开客厅灯",
    raw = text,
  ): Extract<DictationPhase, { phase: "answered" }> => ({
    phase: "answered",
    text,
    raw_text: raw,
    duration_ms: 1400,
    asr_ms: 300,
    answer: {
      kind: { type: "action_done" },
      success: [],
      failed: [],
      continue_conversation: false,
      ...answer,
    },
  });
  /** The card as the pill window draws it: the shared words, the error style by their rule. */
  const renderCard = (phase: Extract<DictationPhase, { phase: "answered" }>) => {
    const card = homeAnswerCard(phase);
    return render(
      <Pill
        state={card.outcome === "failed" ? "error" : "inserted"}
        tag="家居"
        answer={card}
        onDismiss={() => undefined}
      />,
    );
  };

  it("regression: the command above on one line, the sentence and the targets below in full, the whole in the tooltip, inside the 480 px window", async () => {
    const user = userEvent.setup();
    const dismiss = vi.fn();
    const { container } = render(
      <Pill
        state="inserted"
        tag="家居"
        history={new LevelHistory()}
        via="VS Code"
        readout="粘贴"
        answer={{
          command: "打开客厅灯",
          speech: "已打开客厅的灯",
          targets: "成功：客厅、吸顶灯、灯带",
          title: "打开客厅灯\n已打开客厅的灯\n成功：客厅、吸顶灯、灯带",
        }}
        onDismiss={dismiss}
      />,
    );
    const pill = screen.getByRole("status");
    expect(pill.className).toContain("max-w-[min(464px,100%)]");
    expect(pill).toHaveAttribute("data-tone", "take");
    // The kind tag leads the box, the two rows follow; the capsule has the check and ×.
    expect(screen.getByTestId("pill-box").firstElementChild).toContainElement(
      screen.getByTestId("pill-tag"),
    );
    expect(screen.getByTestId("pill-tag")).toHaveTextContent("家居");
    expect(container.querySelector('[data-icon="check"]')).not.toBeNull();
    const command = screen.getByTestId("pill-answer-command");
    expect(command).toHaveTextContent("打开客厅灯");
    for (const cls of ["min-w-0", "truncate", "text-pill-muted"])
      expect(command.className).toContain(cls);
    const line = screen.getByTestId("pill-answer-line");
    expect(line).toHaveTextContent("已打开客厅的灯 · 成功：客厅、吸顶灯、灯带");
    // A long sentence wraps, and scrolls once the window has no more room.
    for (const cls of ["min-w-0", "overflow-y-auto"]) expect(line.className).toContain(cls);
    expect(screen.getByTestId("pill-answer-targets").className).toContain("text-pill-muted");
    expect(screen.getByTestId("pill-answer")).toHaveAttribute(
      "title",
      "打开客厅灯\n已打开客厅的灯\n成功：客厅、吸顶灯、灯带",
    );
    expect(screen.getByTestId("pill-answer").className).toContain("min-w-0");
    // None of the inserted pill's flourishes; nothing else answers.
    expect(container.querySelector('[data-testid="level-wave"]')).toBeNull();
    expect(screen.queryByText("→ VS Code")).toBeNull();
    expect(screen.queryByText("粘贴")).toBeNull();
    expect(screen.queryByTestId("pill-card-text")).toBeNull();
    expect(screen.queryByTestId("pill-answer-reply")).toBeNull();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("every kind of answer: all done, none done, some done, no sentence, no targets, a corrected command, more than three names", () => {
    // What was not done has a row of its own: the rows are told apart by a line break here.
    const cases: [Extract<DictationPhase, { phase: "answered" }>, string, string, string][] = [
      [
        answered({ speech: "已打开", success: ["客厅", "吸顶灯", "灯带"].map(target) }),
        "inserted",
        "已打开 · 成功：客厅、吸顶灯、灯带",
        "打开客厅灯\n已打开\n成功：客厅、吸顶灯、灯带",
      ],
      [
        answered({ speech: "没有打开", failed: [target("卧室灯")] }),
        "error",
        "没有打开\n未成功：卧室灯",
        "打开客厅灯\n没有打开\n未成功：卧室灯",
      ],
      [
        answered({ speech: "已打开部分灯", success: [target("客厅灯")], failed: [target("书房")] }),
        "inserted",
        "已打开部分灯 · 成功：客厅灯\n未成功：书房",
        "打开客厅灯\n已打开部分灯\n成功：客厅灯\n未成功：书房",
      ],
      [
        answered({ success: [target("灯")] }),
        "inserted",
        "已完成 · 成功：灯",
        "打开客厅灯\n已完成\n成功：灯",
      ],
      [
        answered({ kind: { type: "error", code: "no_intent_match" } }),
        "error",
        "Home Assistant 没有处理这句话（no_intent_match）",
        "打开客厅灯\nHome Assistant 没有处理这句话（no_intent_match）",
      ],
      [
        answered({ kind: { type: "query_answer" }, speech: "客厅现在 23 度" }),
        "inserted",
        "客厅现在 23 度",
        "打开客厅灯\n客厅现在 23 度",
      ],
      [
        answered({ speech: "已打开" }, "打开客厅灯", "打开客厅等"),
        "inserted",
        "已打开",
        "识别：打开客厅等 → 纠正后：打开客厅灯\n已打开",
      ],
      [
        answered({ speech: "已关闭", success: ["A", "B", "C", "D", "E"].map(target) }),
        "inserted",
        "已关闭 · 成功：A、B、C 等 5 个",
        "打开客厅灯\n已关闭\n成功：A、B、C、D、E",
      ],
    ];
    for (const [phase, state, line, title] of cases) {
      const { unmount } = renderCard(phase);
      const line2 = screen.queryByTestId("pill-answer-failed")?.textContent;
      const all = screen.getByTestId("pill-answer-line").textContent;
      // Side by side, so a wrong case names its second row.
      expect([
        line2 === undefined ? all : `${all.slice(0, -line2.length)}\n${line2}`,
        screen.getByRole("status").getAttribute("data-state"),
        screen.getByTestId("pill-answer-command").textContent,
        screen.getByTestId("pill-answer").getAttribute("title"),
      ]).toEqual([line, state, phase.text, title]);
      unmount();
    }
  });

  it("an answer Home Assistant did not carry out reads as an error; a question it asked back says how to answer", () => {
    const { container, unmount } = renderCard(
      answered({ kind: { type: "error", code: "no_valid_targets" }, speech: "没有找到书房灯" }),
    );
    expect(screen.getByRole("status")).toHaveAttribute("data-tone", "warn");
    expect(container.querySelector('[data-icon="alert"]')).not.toBeNull();
    expect(screen.queryByTestId("pill-error-text")).toBeNull();
    unmount();
    renderCard(
      answered({
        kind: { type: "query_answer" },
        speech: "要调到多少度？",
        continue_conversation: true,
      }),
    );
    expect(screen.getByTestId("pill-answer-reply")).toHaveTextContent("再按家居键回答");
    expect(screen.getByTestId("pill-answer").getAttribute("title")?.split("\n").at(-1)).toBe(
      "再按家居键回答",
    );
  });

  it("regression: a command done only in part, or one Home Assistant asks back about, has no check mark and says which it is", () => {
    // Both were a green check and 已完成.
    const some = render(
      <Pill
        state="inserted"
        tag="家居"
        title="部分完成"
        answer={homeAnswerCard(
          answered({
            speech: "已打开部分灯",
            success: [target("客厅灯")],
            failed: [target("卧室灯"), target("书房")],
          }),
        )}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveAttribute("data-tone", "warn");
    expect(screen.getByTestId("pill-capsule")).toHaveTextContent("部分完成");
    expect(some.container.querySelector('[data-icon="alert"]')).not.toBeNull();
    expect(some.container.querySelector('[data-icon="check"]')).toBeNull();
    expect(screen.getByTestId("pill-answer-failed")).toHaveTextContent(/^未成功：卧室灯、书房$/);
    expect(screen.getByTestId("pill-answer-failed")).toHaveClass("block", "text-fn-warn-text");
    some.unmount();

    for (const layout of ["split", "panel"] as const) {
      const asks = render(
        <Pill
          state="inserted"
          look={looks({ layout })}
          tag="家居"
          title="等待回答"
          answer={homeAnswerCard(
            answered({
              kind: { type: "query_answer" },
              speech: "要调到多少度？",
              continue_conversation: true,
            }),
            "zh-CN",
            "Ctrl+Alt+H",
          )}
          onDismiss={() => undefined}
        />,
      );
      expect(screen.getByRole("status")).toHaveAttribute("data-tone", "ask");
      expect(asks.container.querySelector('[data-icon="ask"]')).not.toBeNull();
      expect(asks.container.querySelector('[data-icon="check"]')).toBeNull();
      expect(screen.getByTestId("pill-answer-reply")).toHaveTextContent("再按 Ctrl+Alt+H 回答");
      asks.unmount();
    }
  });

  it("only a finished take shows an answer, and a card without × has none", () => {
    const answer = { command: "打开客厅灯", speech: "已打开", title: "打开客厅灯\n已打开" };
    const { rerender } = render(<Pill state="processing" answer={answer} />);
    expect(screen.queryByTestId("pill-answer")).toBeNull();
    expect(screen.getByTestId("pill-flow")).toBeInTheDocument();
    rerender(<Pill state="inserted" answer={answer} />);
    expect(screen.getByTestId("pill-answer")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByTestId("pill-answer-targets")).toBeNull();
    rerender(<Pill state="inserted" answer={{ ...answer, targets: "", reply: "" }} />);
    expect(screen.queryByTestId("pill-answer-targets")).toBeNull();
    expect(screen.queryByTestId("pill-answer-reply")).toBeNull();
  });
});

describe("the inserted pill's note (docs/dictation.md §3.6)", () => {
  it("regression: a failure with the service's words is cut in the pill and whole in its tooltip (docs/dictation.md section 3.12)", () => {
    const text =
      "失败 · 识别服务出错：密钥被拒绝：Incorrect API key provided: sk-***. You can find your API key at https://platform.openai.com/account/api-keys. (invalid_api_key)";
    render(<Pill state="error" label={text} />);
    const shown = screen.getByTestId("pill-error-text");
    expect(shown).toHaveTextContent(text);
    expect(shown).toHaveAttribute("title", text);
    expect(shown.className).toContain("truncate");
  });

  it("says why the text went in without polish, and only once the text is in", () => {
    const { rerender } = render(
      <Pill state="inserted" label="已写入 9 字" note="未润色 · 服务繁忙" />,
    );
    expect(screen.getByTestId("pill-note")).toHaveTextContent("未润色 · 服务繁忙");
    expect(screen.getByRole("status")).toHaveTextContent("已写入 9 字未润色 · 服务繁忙");
    rerender(<Pill state="processing" label="正在润色…" note="未润色 · 服务繁忙" />);
    expect(screen.queryByTestId("pill-note")).toBeNull();
    rerender(<Pill state="inserted" label="已写入 9 字" note="" />);
    expect(screen.queryByTestId("pill-note")).toBeNull();
  });
});
