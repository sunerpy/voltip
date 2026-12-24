import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  OVERLAY_LAYOUTS,
  OVERLAY_SIZES,
  OVERLAY_WAVES,
  type OverlayStyle,
  type ThemeId,
  defaultOverlayStyle,
} from "@voltip/shared";
import { LevelHistory } from "../wave/history";
import {
  LIVE_TEXT_MAX_CHARS,
  PILL_METRICS,
  Pill,
  type PillKind,
  type PillProps,
  clipTail,
} from "./Pill";
import { takeHues, waveColorOf } from "./pill/look";

const looks = (style: Partial<OverlayStyle>): OverlayStyle => ({
  ...defaultOverlayStyle(),
  ...style,
});
const live = { committed: "你好，世界。", current: "今天" };
const card: PillProps = {
  state: "error",
  title: "未写入",
  body: "你好，世界。",
  label: "光标可能不在输入框中",
  actions: [{ label: "粘贴", primary: true, onClick: () => undefined }],
  onDismiss: () => undefined,
};
const buttons = () =>
  screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);

describe("the pill's forms (docs/dictation.md §39.6)", () => {
  it("split: a capsule that keeps its size through a take, and a box over it, or under it at the top of the screen", () => {
    const { rerender } = render(<Pill state="listening" live={live} />);
    const root = screen.getByRole("status");
    const parts = () => [...root.children].map((part) => part.getAttribute("data-testid"));
    expect(root).toHaveAttribute("data-layout", "split");
    expect(parts()).toEqual(["pill-box", "pill-capsule"]);
    const size = () => {
      const { width, height } = screen.getByTestId("pill-capsule").style;
      return `${width} × ${height}`;
    };
    expect(size()).toBe("208px × 44px");
    // Every step of a take, with and without words: nothing in the capsule moves.
    for (const props of [
      { state: "listening", waiting: true },
      { state: "listening" },
      { state: "locked" },
      { state: "processing", preview: "你好" },
      { state: "processing", polishing: true },
    ] satisfies PillProps[]) {
      rerender(<Pill {...props} />);
      expect({ props, size: size() }).toEqual({ props, size: "208px × 44px" });
    }
    rerender(<Pill state="listening" live={live} grows="down" />);
    expect(parts()).toEqual(["pill-capsule", "pill-box"]);
    // Both are the pill; the gap between them is not.
    expect(root.querySelectorAll("[data-pill-surface]")).toHaveLength(2);
    expect(root).not.toHaveAttribute("data-pill-surface");
  });

  it("panel: the words and the waveform on one surface, and a card with its × in the first row", async () => {
    const user = userEvent.setup();
    const dismiss = vi.fn();
    const look = looks({ layout: "panel" });
    const { rerender } = render(<Pill state="listening" live={live} look={look} />);
    const panel = screen.getByTestId("pill-panel");
    expect(panel).toContainElement(screen.getByTestId("pill-live"));
    expect(panel).toContainElement(screen.getByTestId("level-wave"));
    expect(document.querySelectorAll("[data-pill-surface]")).toHaveLength(1);
    rerender(<Pill {...card} look={look} onDismiss={dismiss} />);
    expect(screen.queryByTestId("pill-capsule")).toBeNull();
    expect(screen.getByTestId("pill-head")).toHaveTextContent("未写入");
    expect(screen.getByTestId("pill-card-body")).toHaveTextContent("你好，世界。");
    expect(buttons()).toEqual(["粘贴", "关闭"]);
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    // A result in a line has nothing to put over it: the capsule alone.
    rerender(<Pill state="inserted" label="已写入 9 字" look={look} />);
    expect(screen.queryByTestId("pill-panel")).toBeNull();
    expect(screen.getByTestId("pill-capsule")).toHaveTextContent("已写入 9 字");
  });

  it("minimal: the capsule alone, what the box would say in its tooltip, and a box only for what must be read", () => {
    const look = looks({ layout: "minimal" });
    const take: PillProps = {
      state: "listening",
      look,
      live,
      tag: "编辑",
      readout: "00:07",
      source: "麦克风",
      mode: "云端",
      scene: "写代码",
      progress: "已识别 12 段",
    };
    const { rerender } = render(<Pill {...take} />);
    expect(screen.queryByTestId("pill-box")).toBeNull();
    expect(screen.queryByTestId("pill-live")).toBeNull();
    expect(screen.getByTestId("pill-capsule")).toHaveAttribute(
      "title",
      "编辑 · 00:07 · 已识别 12 段 · 麦克风 · 云端 · 写代码",
    );
    rerender(<Pill {...take} notice="窗口已切换，余下的文字录音结束后复制" />);
    expect(screen.getByTestId("pill-box")).toHaveTextContent(
      /^窗口已切换，余下的文字录音结束后复制$/,
    );
    rerender(<Pill {...take} live={undefined} stopKey={["右 Alt"]} />);
    expect(screen.getByTestId("pill-box")).toContainElement(screen.getByTestId("pill-key-hint"));
    rerender(<Pill state="processing" look={look} label="正在识别…" preview="你好" />);
    expect(screen.queryByTestId("pill-box")).toBeNull();
    expect(screen.getByTestId("pill-flow")).toBeInTheDocument();
    // A card asks for a decision, so it is there in full.
    rerender(<Pill {...card} look={look} />);
    expect(screen.getByTestId("pill-card-body")).toHaveTextContent("你好，世界。");
    expect(buttons()).toEqual(["粘贴", "关闭"]);
  });

  it("every form in every size: the capsule's measures, a box inside the window, and the type of the size whatever the page's is", () => {
    for (const layout of OVERLAY_LAYOUTS) {
      for (const size of OVERLAY_SIZES) {
        const metrics = PILL_METRICS[size];
        const { unmount } = render(
          <Pill state="listening" live={live} look={looks({ layout, size })} />,
        );
        const root = screen.getByRole("status");
        expect(root).toHaveAttribute("data-size", size);
        expect(root.style.getPropertyValue("--type-scale")).toBe(String(metrics.scale));
        expect(screen.getByTestId("pill-capsule").style.height).toBe(`${metrics.height}px`);
        expect(screen.getByTestId("pill-capsule").style.width).toBe(
          layout === "panel" ? "100%" : `${metrics.width}px`,
        );
        // 480 px of window, 8 on either side.
        expect(metrics.box).toBeLessThanOrEqual(464);
        // The window has 64 px for the capsule and its shadow.
        expect(metrics.height).toBeLessThanOrEqual(52);
        unmount();
      }
    }
  });

  it("a notice that belongs to no take stands without a capsule in every form", () => {
    for (const layout of OVERLAY_LAYOUTS) {
      const { unmount } = render(<Pill {...card} alone look={looks({ layout })} />);
      expect(screen.queryByTestId("pill-capsule")).toBeNull();
      expect(screen.getByTestId("pill-head")).toHaveTextContent("未写入");
      expect(buttons()).toEqual(["粘贴", "关闭"]);
      unmount();
    }
  });
});

describe("what the pill says of a take", () => {
  it("shows up to four lines of the words in full, one line, or none", () => {
    const long = "一二三四五六七八九十".repeat(6);
    const { rerender } = render(
      <Pill state="listening" live={{ committed: long, current: "好" }} />,
    );
    // Sixty characters are cut on one line only.
    expect(screen.getByTestId("pill-live")).toHaveTextContent(`${long}好`);
    expect(screen.getByTestId("pill-live").firstElementChild).toHaveStyle({ maxHeight: "96px" });
    rerender(
      <Pill
        state="listening"
        live={{ committed: long, current: "好" }}
        look={looks({ text: "line" })}
      />,
    );
    expect(screen.getByTestId("pill-live").firstElementChild).toHaveStyle({ maxHeight: "24px" });
    expect(screen.getByTestId("pill-live")).toHaveTextContent(/^…/);
    rerender(
      <Pill
        state="listening"
        live={{ committed: long, current: "好" }}
        look={looks({ text: "off" })}
      />,
    );
    expect(screen.queryByTestId("pill-live")).toBeNull();
    // What the take is and its clock are still said.
    expect(screen.getByTestId("pill-head")).toHaveTextContent("本地");
    rerender(<Pill state="processing" preview={long} look={looks({ text: "off" })} />);
    expect(screen.queryByTestId("pill-preview")).toBeNull();
  });

  // The box kept the uncorrected words, dimmed, to the end of the processing and went with them: the
  // text that was written was never seen on the pill.
  it("regression: the recognised text stands in the normal colour, and stays in the box with what became of the take", () => {
    for (const layout of ["split", "panel"] as const) {
      const look = looks({ layout });
      const { rerender, unmount } = render(
        <Pill state="processing" label="正在识别…" preview="你好 世界" look={look} />,
      );
      expect(screen.getByTestId("pill-preview")).toHaveClass("text-pill-muted");
      rerender(<Pill state="processing" label="正在润色…" result="你好，世界" look={look} />);
      expect(screen.queryByTestId("pill-preview")).toBeNull();
      expect(screen.getByTestId("pill-result")).toHaveTextContent(/^你好，世界$/);
      expect(screen.getByTestId("pill-result")).not.toHaveClass("text-pill-muted");
      expect(screen.getByTestId("pill-head")).toHaveTextContent(/^正在润色….*识别结果$/);
      const text = screen.getByTestId("pill-result");
      const width = screen.getByTestId(layout === "panel" ? "pill-panel" : "pill-box").style.width;
      rerender(
        <Pill state="processing" label="正在写入…" result="你好，世界。" final look={look} />,
      );
      expect(screen.getByTestId("pill-head")).toHaveTextContent(/^正在写入….*最终文字$/);
      rerender(<Pill state="inserted" label="已写入 6 字" result="你好，世界。" look={look} />);
      // The same place and the same width: only the words change.
      expect(screen.getByTestId("pill-result")).toBe(text);
      expect(text).toHaveTextContent(/^你好，世界。$/);
      expect(text).not.toHaveClass("text-pill-muted");
      expect(screen.getByTestId(layout === "panel" ? "pill-panel" : "pill-box").style.width).toBe(
        width,
      );
      // The capsule says what became of it; the box says whose text this is.
      expect(screen.getByTestId("pill-box")).toHaveTextContent(/^最终文字你好，世界。$/);
      expect(screen.getByTestId("pill-capsule")).toHaveTextContent(/^已写入 6 字$/);
      unmount();
    }
  });

  // The recognised text took the preview's place in the same spot and size, a shade darker: where
  // the two read almost alike nobody saw it change.
  it("regression: the box says when its text is the take's own, and the text lights up as it comes", () => {
    const look = looks({ layout: "split" });
    const { rerender } = render(
      <Pill
        state="listening"
        live={{ committed: "你好，", current: "世界", provisional: true }}
        look={look}
      />,
    );
    // None of a preview is the take's text, also not the sentences that are closed.
    expect(screen.getByTestId("pill-live-committed")).toHaveClass("text-pill-muted");
    expect(screen.getByTestId("pill-live-current")).toHaveClass("text-pill-muted");
    expect(screen.getByTestId("pill-live-tag")).toHaveTextContent(/^预览$/);
    rerender(<Pill state="processing" label="正在识别…" preview="你好，世界" look={look} />);
    expect(screen.queryByTestId("pill-result-tag")).toBeNull();
    const words = () => screen.getByText("你好，世界");
    const preview = words();
    expect(preview.className).not.toContain("vt-settled");
    rerender(<Pill state="processing" label="正在润色…" result="你好，世界" look={look} />);
    expect(screen.getByTestId("pill-result-tag")).toHaveTextContent(/^识别结果$/);
    const recognised = words();
    expect(recognised).not.toBe(preview);
    expect(recognised.className).toContain("motion-safe:[animation:vt-settled_");
    // The same text again is not lit up once more.
    rerender(<Pill state="processing" label="正在写入…" result="你好，世界" final look={look} />);
    expect(words()).toBe(recognised);
    expect(screen.getByTestId("pill-result-tag")).toHaveTextContent(/^最终文字$/);
  });

  // The tag of a translation is taller than the words beside it: without it the line lost 4 px as
  // the text went in, and the box of a pill at the top of the screen moved its text up.
  it("regression: the line over the text keeps the height the take's tag gave it", () => {
    const look = looks({ layout: "split" });
    const { rerender } = render(
      <Pill state="processing" tag="翻译" label="正在写入…" result="Hello." final look={look} />,
    );
    expect(screen.getByTestId("pill-tag")).toHaveClass("py-0.5");
    rerender(<Pill state="inserted" tag="翻译" label="已写入 6 字" result="Hello." look={look} />);
    expect(screen.getByTestId("pill-head")).toHaveClass("py-0.5");
    rerender(<Pill state="inserted" label="已写入 6 字" result="Hello." look={look} />);
    expect(screen.getByTestId("pill-head")).not.toHaveClass("py-0.5");
  });

  it("a text that went in has no box where the pill shows no words, and none over a card", () => {
    const done: PillProps = { state: "inserted", label: "已写入 6 字", result: "你好，世界。" };
    const { rerender } = render(<Pill {...done} look={looks({ layout: "minimal" })} />);
    const bare = () => {
      expect(screen.queryByTestId("pill-box")).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent(/^已写入 6 字$/);
    };
    bare();
    rerender(<Pill {...done} look={looks({ text: "off" })} />);
    bare();
    rerender(<Pill {...done} result={undefined} />);
    bare();
    rerender(<Pill {...card} result="你好，世界。" />);
    expect(screen.queryByTestId("pill-result")).toBeNull();
    expect(screen.getByTestId("pill-card-body")).toHaveTextContent("你好，世界。");
    // Neither is anything that failed or was cancelled.
    for (const state of ["error", "cancel-armed"] as const) {
      rerender(<Pill state={state} result="你好，世界。" />);
      expect(screen.queryByTestId("pill-box")).toBeNull();
    }
  });

  it("a long text that went in keeps its end, on the lines the words had", () => {
    const long = "一二三四五六七八九十".repeat(40);
    const { rerender } = render(<Pill state="inserted" result={long} />);
    const words = () => screen.getByTestId("pill-result");
    expect(words()).toHaveTextContent(clipTail(long, LIVE_TEXT_MAX_CHARS));
    expect(words().firstElementChild).toHaveStyle({ maxHeight: "96px" });
    rerender(<Pill state="inserted" result={long} look={looks({ text: "line" })} />);
    expect(words()).toHaveTextContent(clipTail(long));
    expect(words().firstElementChild).toHaveStyle({ maxHeight: "24px" });
  });

  it("a screen reader hears the text with the step that wrote it, and then only what became of it", () => {
    const { rerender } = render(
      <Pill state="processing" label="正在写入…" result="你好，世界。" />,
    );
    expect(screen.getByText("你好，世界。")).toBeInTheDocument();
    expect(screen.getByTestId("pill-result")).not.toHaveAttribute("aria-hidden");
    rerender(<Pill state="inserted" label="已写入 6 字" result="你好，世界。" />);
    expect(screen.getByTestId("pill-result")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("已写入 6 字").closest("[aria-hidden=true]")).toBeNull();
  });

  it("fades the oldest line once the words take more room than there is", () => {
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    let height = 48;
    const offset = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(() => height);
    try {
      render(<Pill state="listening" live={live} />);
      const words = screen.getByTestId("pill-live").firstElementChild;
      const measure = () => {
        act(() => {
          for (const callback of observers) callback([], {} as ResizeObserver);
        });
      };
      measure();
      expect(words?.className).not.toContain("mask-image");
      height = 120;
      measure();
      expect(words?.className).toContain("mask-image");
    } finally {
      offset.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("names where the text goes, and lets a translation's language change with a press", async () => {
    const user = userEvent.setup();
    const next = vi.fn();
    const { rerender } = render(
      <Pill
        state="listening"
        kind="translate"
        tag="翻译"
        target="写入 Word"
        language={{ label: "译为 English", hint: "点击改为日语", onNext: next }}
      />,
    );
    expect(screen.getByTestId("pill-head")).toHaveTextContent(/翻译.*译为 English.*写入 Word/);
    await user.click(screen.getByRole("button", { name: "译为 English" }));
    expect(next).toHaveBeenCalledTimes(1);
    // One language only: it is said, and there is nothing to press.
    rerender(<Pill state="listening" kind="translate" language={{ label: "译为 English" }} />);
    expect(screen.getByTestId("pill-language").tagName).toBe("SPAN");
    rerender(<Pill state="processing" kind="translate" language={{ label: "译为 English" }} />);
    expect(screen.queryByTestId("pill-language")).toBeNull();
  });

  it("the key hint shows the keys as caps until there are words", () => {
    const { rerender } = render(<Pill state="listening" stopKey={["Ctrl", "Alt", "Space"]} />);
    const hint = screen.getByTestId("pill-key-hint");
    expect([...hint.querySelectorAll("kbd")].map((cap) => cap.textContent)).toEqual([
      "Ctrl",
      "Alt",
      "Space",
      "Esc",
    ]);
    expect(hint).toHaveTextContent(/再按.*结束.*取消/);
    rerender(<Pill state="listening" stopKey={["右 Alt"]} live={live} />);
    expect(screen.queryByTestId("pill-key-hint")).toBeNull();
    rerender(<Pill state="processing" stopKey={["右 Alt"]} />);
    expect(screen.queryByTestId("pill-key-hint")).toBeNull();
  });

  it("the capsule ends or gives up a take, and only when it is told how", async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    const cancel = vi.fn();
    const { rerender } = render(<Pill state="listening" onStop={stop} onCancel={cancel} />);
    const capsule = within(screen.getByTestId("pill-capsule"));
    await user.click(capsule.getByRole("button", { name: "结束录音" }));
    await user.click(capsule.getByRole("button", { name: "取消（Esc）" }));
    expect([stop.mock.calls.length, cancel.mock.calls.length]).toEqual([1, 1]);
    // Recording is over: there is nothing left to end, only to give up.
    rerender(<Pill state="processing" onStop={stop} onCancel={cancel} />);
    expect(buttons()).toEqual(["取消（Esc）"]);
    await user.click(screen.getByRole("button", { name: "取消（Esc）" }));
    expect(cancel).toHaveBeenCalledTimes(2);
    rerender(<Pill state="listening" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("an answer has its question over it, and its 粘贴 in the question's colour", () => {
    render(
      <Pill
        state="inserted"
        kind="ask"
        tag="AI 助手"
        title="已回答"
        question="几点了？"
        label={"现在三点。\n是下午。"}
        target="可修改或询问选中的文字"
        actions={[{ label: "粘贴", primary: true, tone: "ask", onClick: () => undefined }]}
        onDismiss={() => undefined}
      />,
    );
    const box = screen.getByTestId("pill-box");
    expect(box).toHaveTextContent(/^AI 助手几点了？现在三点。 是下午。可修改或询问选中的文字粘贴$/);
    // The box scrolls once the window has no more room for it.
    const answer = screen.getByTestId("pill-card-text");
    expect(answer).toHaveAttribute("data-pill-scroll");
    expect(answer.className).toContain("--pill-body");
    expect(screen.getByTestId("pill-capsule")).toHaveTextContent("已回答");
    expect(
      screen.getByRole("button", { name: "粘贴" }).style.getPropertyValue("--accent-soft"),
    ).toBe("var(--fn-ask-soft)");
  });

  it("regression: an answer shows its formatting, not the signs for it; its links go to the caller", async () => {
    // Answers came as 「**8080 端口被占用了**」 and 「- 查出占用的程序：`lsof -i :8080`」.
    const user = userEvent.setup();
    const link = vi.fn();
    for (const layout of ["split", "panel"] as const) {
      const { unmount } = render(
        <Pill
          state="inserted"
          kind="ask"
          title="已回答"
          question="端口被占用怎么办？"
          label={
            "**8080 端口被占用了**\n\n- 查出占用的程序：`lsof -i :8080`\n- 见[文档](https://e.com/a)"
          }
          look={looks({ layout })}
          onDismiss={() => undefined}
          onLink={link}
        />,
      );
      const answer = screen.getByTestId("pill-card-text");
      expect(answer.textContent).not.toMatch(/[*`[]|- /);
      expect(answer.querySelector("strong")).toHaveTextContent("8080 端口被占用了");
      expect(within(answer).getAllByRole("listitem")).toHaveLength(2);
      expect(within(answer).getByText("lsof -i :8080").tagName).toBe("CODE");
      await user.click(within(answer).getByRole("link", { name: "文档" }));
      unmount();
    }
    expect(link.mock.calls).toEqual([["https://e.com/a"], ["https://e.com/a"]]);
  });

  it("regression: why a text was not polished is read in full beside what went in, on a second line if it must be", () => {
    // 「Inserted 128 chars」 and 「Not polished · no AI service set up」 were both cut at every size.
    render(<Pill state="inserted" label="已写入 128 字" note="未润色 · 今日 AI 润色额度已用完" />);
    const capsule = screen.getByTestId("pill-capsule");
    expect(capsule).toHaveTextContent("已写入 128 字未润色 · 今日 AI 润色额度已用完");
    const said = screen.getByTestId("pill-noted");
    expect(said).toHaveClass("flex-wrap", "whitespace-normal");
    for (const part of [said, ...said.querySelectorAll("*")])
      expect(part.getAttribute("class") ?? "").not.toContain("truncate");
    // As high as every capsule, or higher; its ends stay round.
    expect(capsule.style.height).toBe("");
    expect([capsule.style.minHeight, capsule.style.borderRadius]).toEqual(["44px", "22px"]);
    // The lines that run out to its sides leave their room to the words.
    expect(capsule.querySelector(".bg-linear-to-l, .bg-linear-to-r")).toBeNull();
  });

  it("regression: a warning while recording, and what an answer's last row says, go to another line and are never cut", () => {
    const notice = "Window changed · the rest will be copied";
    const { rerender } = render(<Pill state="listening" live={live} notice={notice} />);
    const wraps = (testId: string) => {
      const tag = screen.getByTestId(testId);
      expect(tag.lastElementChild).toHaveClass("whitespace-normal");
      expect(tag.lastElementChild).not.toHaveClass("truncate");
    };
    expect(screen.getByTestId("pill-live-notice")).toHaveTextContent(notice);
    wraps("pill-live-notice");
    rerender(
      <Pill
        state="inserted"
        question="?"
        label="x"
        target="Edit the selection or ask about it"
        note="Cut off at the length limit"
        actions={[{ label: "Paste", onClick: () => undefined }]}
        onDismiss={() => undefined}
      />,
    );
    wraps("pill-note");
    expect(screen.getByTestId("pill-note").parentElement).toHaveClass("flex-wrap");
    expect(screen.getByTestId("pill-note").parentElement).toContainElement(
      screen.getByTitle("Edit the selection or ask about it"),
    );
  });

  it("regression: a box that cannot be drawn leaves the capsule, which still ends the take or closes the card", async () => {
    // One error in the box emptied the whole window.
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const user = userEvent.setup();
    const onError = vi.fn();
    const done = vi.fn();
    // Something that is there and cannot be drawn.
    const broken = { length: 1 } as unknown as string;
    for (const layout of OVERLAY_LAYOUTS) {
      const { rerender, unmount } = render(
        <Pill
          state="listening"
          look={looks({ layout })}
          notice={layout === "minimal" ? broken : undefined}
          live={{ committed: broken, current: broken }}
          onCancel={done}
          onError={onError}
        />,
      );
      expect(screen.queryByTestId("pill-box")).toBeNull();
      await user.click(screen.getByRole("button", { name: "取消（Esc）" }));
      // The card of a panel has its × in the box: the capsule comes back for it.
      rerender(
        <Pill
          state="error"
          look={looks({ layout })}
          title="未写入"
          body={broken}
          onDismiss={done}
          onError={onError}
        />,
      );
      expect(screen.getByTestId("pill-capsule")).toHaveTextContent("未写入");
      await user.click(screen.getByRole("button", { name: "关闭" }));
      // What comes after it is drawn as ever.
      rerender(<Pill state="processing" look={looks({ layout: "split" })} onError={onError} />);
      expect(screen.getByTestId("pill-box")).toBeInTheDocument();
      unmount();
    }
    expect(done).toHaveBeenCalledTimes(OVERLAY_LAYOUTS.length * 2);
    expect(onError).toHaveBeenCalledTimes(OVERLAY_LAYOUTS.length * 2);
    reported.mockRestore();
  });

  it("粘贴 has the theme's accent in every other card, whatever became of the take", () => {
    render(<Pill {...card} kind="translate" />);
    expect(screen.getByRole("status")).toHaveAttribute("data-tone", "warn");
    const paste = screen.getByRole("button", { name: "粘贴" });
    expect(paste).toHaveAttribute("data-variant", "soft");
    for (const name of ["--accent", "--accent-soft", "--accent-text"])
      expect(paste.style.getPropertyValue(name)).toBe("");
  });
});

describe("the pill's colours", () => {
  const hue = (style: Partial<OverlayStyle>, kind: PillKind, theme: ThemeId = "light") =>
    takeHues(looks(style), kind, theme)["--pill-hue"];

  it("follow what the take is for: dictation, a translation, or a question and a voice edit", () => {
    const wave = { wave: "mode" } as const;
    const talking = ["dictation", "home", "phone"] as const;
    expect(talking.map((kind) => hue(wave, kind))).toEqual(talking.map(() => "var(--fn-talk)"));
    expect(hue(wave, "translate")).toBe("var(--fn-translate)");
    const asking = ["ask", "edit"] as const;
    expect(asking.map((kind) => hue(wave, kind))).toEqual(asking.map(() => "var(--fn-ask)"));
  });

  it("a voice edit's waveform is drawn as a question's, beside its own pencil", () => {
    render(<Pill state="listening" kind="edit" tag="编辑" />);
    expect(screen.getByTestId("level-wave")).toHaveAttribute("data-mode", "ask");
    const icon = screen.getByRole("img", { name: "编辑" });
    expect(icon.querySelector("svg")).toHaveAttribute("data-icon", "edit");
  });

  it("or are the chosen one for every kind, but not under a waveform that has its own", () => {
    const pink = { wave: "mode", color: "pink" } as const;
    expect(hue(pink, "dictation")).toMatch(/^#[0-9a-f]{6}$/);
    expect(hue(pink, "ask")).toBe(hue(pink, "dictation"));
    expect(hue({ wave: "mode", color: "#3377aa" }, "ask")).toMatch(/^#[0-9a-f]{6}$/);
    expect(hue({ wave: "sunset", color: "pink" }, "ask")).toBe("var(--fn-ask)");
  });

  it("a colour of a later version is the kind's own", () => {
    expect(waveColorOf("teal")).toBe("mode");
    expect(waveColorOf("green")).toBe("green");
    expect(waveColorOf("#AABBCC")).toBe("#AABBCC");
  });

  it("the capsule draws the waveform in the chosen style, for the take's kind, only while there is a voice", () => {
    const { rerender } = render(
      <Pill
        state="listening"
        kind="ask"
        look={looks({ wave: "echo" })}
        history={new LevelHistory()}
      />,
    );
    const wave = screen.getByTestId("level-wave");
    expect(wave).toHaveAttribute("data-wave", "echo");
    expect(wave).toHaveAttribute("data-mode", "ask");
    expect(wave).toHaveAttribute("data-active");
    rerender(<Pill state="listening" kind="phone" />);
    expect(screen.getByTestId("level-wave")).not.toHaveAttribute("data-active");
    expect(screen.getByTestId("level-wave")).toHaveAttribute("data-mode", "talk");
    rerender(<Pill state="processing" />);
    expect(screen.queryByTestId("level-wave")).toBeNull();
  });

  it("polishing, what went in, what did not and what was given up each have their own", () => {
    const tone = (props: PillProps) => {
      const { unmount } = render(<Pill {...props} />);
      const found = screen.getByRole("status").getAttribute("data-tone");
      unmount();
      return found;
    };
    expect(tone({ state: "listening" })).toBe("take");
    expect(tone({ state: "processing" })).toBe("take");
    expect(tone({ state: "processing", polishing: true })).toBe("polish");
    expect(tone({ state: "inserted" })).toBe("ok");
    expect(tone({ state: "error" })).toBe("warn");
    expect(tone({ state: "cancel-armed" })).toBe("danger");
    expect(tone({ state: "blocked" })).toBe("danger");
  });
});

describe("the pill on ink", () => {
  const surfaces = () =>
    [...document.querySelectorAll("[data-pill-surface]")].map((el) => [...el.classList]);

  it("capsule, box and panel are on ink together, with every waveform", () => {
    for (const layout of OVERLAY_LAYOUTS)
      for (const wave of OVERLAY_WAVES) {
        const look = looks({ layout, wave, surface: "ink" });
        const { unmount } = render(
          <Pill state="listening" live={live} look={look} theme="glass_dark" />,
        );
        expect(screen.getByRole("status")).toHaveClass("pill-ink-tokens");
        expect(screen.getByRole("status")).not.toHaveClass("pill-tokens");
        const found = surfaces();
        expect(found.length, `the surfaces of ${layout}`).toBe(layout === "split" ? 2 : 1);
        for (const classes of found) {
          expect(classes.some((c) => c === "pill-ink" || c === "pill-ink-box")).toBe(true);
          expect(classes).not.toContain("pill-glass");
        }
        // The colours of the prism run along the edge under that waveform only.
        expect(
          found.some((classes) => classes.includes("pill-ink-prism")),
          `${layout} ${wave}`,
        ).toBe(wave === "prism");
        unmount();
      }
  });

  it("a card on ink, and the theme's own ground otherwise", () => {
    const { rerender } = render(
      <Pill {...card} look={looks({ surface: "ink" })} theme="glass_dark" />,
    );
    expect(screen.getByTestId("pill-box")).toHaveClass("pill-ink-box");
    for (const surface of ["auto", "light", "dark"] as const) {
      rerender(<Pill {...card} look={looks({ surface, wave: "prism" })} />);
      expect(screen.getByRole("status")).toHaveClass("pill-tokens");
      for (const classes of surfaces()) {
        expect(classes).toContain("pill-glass");
        expect(classes.filter((c) => c.startsWith("pill-ink"))).toEqual([]);
      }
    }
  });
});
