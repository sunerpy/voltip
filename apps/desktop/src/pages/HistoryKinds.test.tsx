// Translations and questions in the history and on the home page (docs/dictation.md §39): their
// names, their filters and what their details call the two texts.
import type { HistoryEntry, Settings } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

const QUESTION = "这两种做法有什么区别";
const ANSWER = "第一个便宜，第二个快。";
const HEARD = "会议改到周四十点";
const TRANSLATION = "The meeting moves to Thursday at ten.";

function rows(now: number): HistoryEntry[] {
  const base = {
    refined: true,
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    refine_model: "llama-3.3-70b-versatile",
    duration_ms: 1400,
    asr_ms: 380,
    refine_ms: 900,
    starred: false,
    mode: "whole_take",
  } as const;
  const pasted = { kind: "inserted", via: "paste" } as const;
  return [
    {
      ...base,
      id: "translation",
      at_ms: now - 1000,
      raw_text: HEARD,
      text: TRANSLATION,
      kind: "translate",
      output_language: "en",
      outcome: pasted,
    },
    {
      ...base,
      id: "question",
      at_ms: now - 2000,
      raw_text: QUESTION,
      text: ANSWER,
      kind: "ask",
      outcome: { kind: "answered" },
    },
    {
      ...base,
      id: "replaced",
      at_ms: now - 3000,
      raw_text: "译成英文",
      text: "See you on Thursday.",
      kind: "ask",
      edit: { instruction: "译成英文", selection: "周四见" },
      outcome: pasted,
    },
    {
      ...base,
      id: "copied",
      at_ms: now - 4000,
      raw_text: "缩短一点",
      text: "周四十点开会。",
      kind: "ask",
      edit: { instruction: "缩短一点", selection: "大家好，会议改到周四十点哈" },
      outcome: { kind: "clipboard", reason: "窗口已切换", code: "target_changed" },
    },
    {
      ...base,
      id: "untranslated",
      at_ms: now - 5000,
      raw_text: "沃提普今天开会",
      text: "Voltip 今天开会",
      kind: "translate",
      output_language: "en",
      refined: false,
      refine_model: undefined,
      refine_ms: undefined,
      refine_failure: "failed",
      refine_error: "refine: HTTP 500",
      outcome: { kind: "failed", reason: "translate: HTTP 500" },
    },
    {
      ...base,
      id: "dictation",
      at_ms: now - 6000,
      raw_text: "今晚开会",
      text: "今晚开会。",
      kind: "dictation",
      outcome: pasted,
    },
  ];
}

const backendWith = (settings: Partial<Settings> = {}, history = rows(Date.now())) =>
  new MockBackend({ now: () => Date.now(), history, settings });

function clipboard(): string[] {
  const writes: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        writes.push(text);
        return Promise.resolve();
      },
    },
  });
  return writes;
}

async function openHistory(settings: Partial<Settings> = {}, history = rows(Date.now())) {
  const user = userEvent.setup();
  // After the setup, which puts a clipboard of its own in place.
  const writes = clipboard();
  const { backend } = renderApp({ path: "/history", backend: backendWith(settings, history) });
  const log = await screen.findByRole("list", { name: /听写记录|Dictation/ });
  const row = (id: string) => {
    const found = within(log)
      .getAllByTestId("history-row")
      .find((el) => el.dataset.entryId === id);
    if (found === undefined) throw new Error(`no row ${id}`);
    return found;
  };
  const open = async (id: string) => {
    const [button] = within(row(id)).getAllByRole("button");
    if (button === undefined) throw new Error(`no button in ${id}`);
    await user.click(button);
  };
  return { log, row, open, user, writes, backend };
}

const views = () =>
  within(screen.getByRole("radiogroup", { name: "文本视图" }))
    .getAllByRole("radio")
    .map((r) => r.textContent);

describe("the translation of selected text in the history (docs/dictation.md §39.11)", () => {
  const SELECTED = "Ship it once the test is fixed.\nTell the team.";
  const MADE = "修好测试后就发布。\n通知团队。";
  const selection = (now: number): HistoryEntry => ({
    id: "selection",
    at_ms: now - 500,
    raw_text: SELECTED,
    text: MADE,
    refined: true,
    asr_model: "",
    refine_model: "llama-3.3-70b-versatile",
    refine_provider: "groq",
    duration_ms: 0,
    asr_ms: 0,
    refine_ms: 900,
    outcome: { kind: "answered" },
    starred: false,
    mode: "whole_take",
    kind: "translate_selection",
    output_language: "zh",
    timing: {
      pressed_at: now - 1500,
      tail_ms: 0,
      asr_ms: 0,
      refine_ms: 900,
      insert_ms: 0,
      done_ms: 1000,
    },
  });
  const all = () => [selection(Date.now()), ...rows(Date.now())];

  it("is listed with the translations: its name, the text selected, then the translation", async () => {
    const { log, row, user } = await openHistory({}, all());
    expect(within(row("selection")).getByTestId("history-kind")).toHaveTextContent("翻译选中文字");
    expect(row("selection").textContent).toContain(`${SELECTED}→${MADE}`);
    // No speech model, and no gap where one would be.
    expect(row("selection").textContent).toMatch(/翻译选中文字900 ms · 已显示结果$/);
    await user.click(screen.getByRole("radio", { name: "翻译" }));
    await waitFor(() => {
      expect(
        within(log)
          .queryAllByTestId("history-row")
          .map((el) => el.dataset.entryId),
      ).toEqual(["selection", "translation", "untranslated"]);
    });
  });

  it("shows both texts at once, and nothing about a recording or a speech model", async () => {
    const { open, user, writes } = await openHistory({}, all());
    await open("selection");
    expect(screen.getByTestId("history-detail-kind")).toHaveTextContent("翻译选中文字");
    const detail = within(screen.getByTestId("history-translate_selection"));
    expect(detail.getByText("选中的原文")).toBeInTheDocument();
    expect(detail.getByText("译文（中文）")).toBeInTheDocument();
    expect(screen.getByTestId("history-edit-instruction").textContent).toBe(SELECTED);
    expect(screen.getByTestId("entry-text").textContent).toBe(MADE);
    expect(screen.queryByRole("radiogroup", { name: "文本视图" })).toBeNull();
    const facts = screen.getByTestId("history-facts");
    expect(facts).toHaveTextContent("翻译模型");
    expect(facts).toHaveTextContent("已显示结果");
    expect(facts).not.toHaveTextContent(/识别模型|时长/);
    const timeline = within(screen.getByTestId("history-timeline"));
    expect(timeline.getByText("翻译 900 ms")).toBeVisible();
    expect(timeline.queryByText(/识别/)).toBeNull();
    expect(timeline.queryByText(/写入/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(writes).toEqual([MADE]);
    });
    // One without the times of its steps has the translation's alone.
    const { timing: _, ...plain } = selection(Date.now());
    renderApp({ path: "/history", backend: backendWith({}, [plain]) });
    await waitFor(() => {
      expect(screen.getAllByText("翻译 900 ms").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("识别 0 ms")).toBeNull();
    expect(screen.getAllByText("耗时")).toHaveLength(1);
    expect(screen.queryByText(/结束录音/)).toBeNull();
  });

  it("opens on the home page with the same two texts", async () => {
    const user = userEvent.setup();
    renderApp({ backend: backendWith({}, [selection(Date.now())]) });
    const open = await screen.findByTestId("home-row-open");
    expect(screen.getByTestId("home-kind")).toHaveAttribute("data-kind", "translate_selection");
    await user.click(open);
    expect(screen.getByTestId("home-row-raw").textContent).toBe(SELECTED);
    expect(screen.getByTestId("home-row-text").textContent).toBe(MADE);
    expect(screen.getByTestId("home-row-detail")).toHaveTextContent("选中的原文");
    const meta = screen.getByTestId("home-row-meta");
    expect(meta).toHaveTextContent("翻译模型");
    expect(meta).not.toHaveTextContent(/识别|时长/);
    // It is a translation: there is nothing of the user's words to polish.
    expect(screen.queryByTestId("home-row-polish")).toBeNull();
  });
});

describe("translations and questions in the history", () => {
  it("regression: their rows are named and a question reads question then answer; a dictation stays quiet", async () => {
    const { row } = await openHistory();
    const kind = (id: string) => within(row(id)).queryByTestId("history-kind")?.textContent;
    expect(["translation", "question", "replaced", "dictation"].map(kind)).toEqual([
      "翻译",
      "AI 助手",
      "AI 助手",
      undefined,
    ]);
    expect(within(row("translation")).getByTestId("history-kind").querySelector("svg")).not.toBe(
      null,
    );
    expect(row("question")).toHaveTextContent(`${QUESTION}→${ANSWER}`);
  });

  it("regression: the filters list the translations and the questions on their own", async () => {
    const { log, user } = await openHistory();
    const ids = () =>
      within(log)
        .queryAllByTestId("history-row")
        .map((el) => el.dataset.entryId);
    await user.click(screen.getByRole("radio", { name: "翻译" }));
    await waitFor(() => {
      expect(ids()).toEqual(["translation", "untranslated"]);
    });
    await user.click(screen.getByRole("radio", { name: "AI 助手" }));
    await waitFor(() => {
      expect(ids()).toEqual(["question", "replaced", "copied"]);
    });
    // Without one yet the list says what it is for, not to try another time range.
    renderApp({
      path: "/history?filter=ask",
      backend: new MockBackend({ now: () => Date.now(), history: rows(Date.now()).slice(-1) }),
    });
    expect(await screen.findByText("AI 助手暂无结果。")).toBeInTheDocument();
    expect(screen.getByText("交给 AI 助手的问题和结果会出现在这里。")).toBeInTheDocument();
  });

  it("regression: a translation's detail tells what was recognised from the translation and its language", async () => {
    const { open, user, writes } = await openHistory();
    await open("translation");
    expect(screen.getByTestId("history-detail-kind")).toHaveTextContent("翻译");
    // The two texts are in two languages: there is nothing to compare word by word.
    expect(views()).toEqual(["识别的原文", "译文（English）"]);
    expect(screen.getByTestId("entry-text")).toHaveTextContent(TRANSLATION);
    await user.click(screen.getByRole("radio", { name: "识别的原文" }));
    expect(screen.getByTestId("entry-text")).toHaveTextContent(HEARD);
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(writes).toEqual([HEARD]);
    });
    // The comparison chosen on a dictation does not follow to a translation.
    await open("dictation");
    await user.click(screen.getByRole("radio", { name: "对比" }));
    await open("translation");
    expect(screen.getByRole("radio", { name: "译文（English）" })).toBeChecked();
  });

  it("regression: a translation that failed shows only what was recognised and does not say it was used", async () => {
    const { open, user, writes } = await openHistory();
    // Left on the original of another entry: the copy still takes the text on the screen.
    await open("dictation");
    await user.click(screen.getByRole("radio", { name: "原文" }));
    await open("untranslated");
    expect(screen.queryByRole("radiogroup", { name: "文本视图" })).toBeNull();
    expect(screen.getByTestId("history-text-label")).toHaveTextContent("识别的原文");
    expect(screen.getByTestId("entry-text")).toHaveTextContent("Voltip 今天开会");
    const note = screen.getByTestId("history-refine-note");
    expect(note).toHaveTextContent("没有得到译文，未写入任何文字。");
    expect(note).not.toHaveTextContent("本次使用了识别原文");
    expect(screen.queryByTestId("history-refine-retry")).toBeNull();
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(writes).toEqual(["Voltip 今天开会"]);
    });
  });

  it("regression: every translation that failed says so, also one the service was not asked for or answered with nothing", async () => {
    // Those two have no request to explain (`refine_error`): their details only named the text.
    const [, , , , failed] = rows(Date.now());
    if (failed === undefined) throw new Error("no failed translation");
    const { refine_error: _, ...silent } = failed;
    const { open } = await openHistory(
      {},
      (["empty", "too_long"] as const).map((refine_failure, i) => ({
        ...silent,
        id: refine_failure,
        at_ms: failed.at_ms - i,
        refine_failure,
        outcome: { kind: "failed", reason: "translate: 没有得到译文" },
      })),
    );
    for (const id of ["empty", "too_long"]) {
      await open(id);
      expect(screen.getByTestId("history-refine-note")).toHaveTextContent(
        /^没有得到译文，未写入任何文字。$/,
      );
      expect(screen.queryByTestId("history-refine-retry")).toBeNull();
    }
  });

  it("regression: a row shows an answer's words without the marks that format them", async () => {
    // The row read 「→ **可以**，见 [文档](https://…)」 while the detail drew the bold and the link.
    const answer = rows(Date.now()).find((entry) => entry.id === "question");
    if (answer === undefined) throw new Error("no question");
    await openHistory({}, [
      { ...answer, text: "**可以**，见 [文档](https://example.com/a)。\n\n- 第一步\n- 第二步" },
    ]);
    const row = await screen.findByTestId("history-ask-row");
    expect(row).toHaveTextContent(`${QUESTION}→可以，见 文档。 第一步 第二步`);
  });

  it("regression: a question's detail shows the question and the answer, and says when the answer replaced the selection", async () => {
    const { open, user, writes } = await openHistory();
    await open("question");
    expect(screen.getByTestId("history-detail-kind")).toHaveTextContent("AI 助手");
    const detail = screen.getByTestId("history-ask");
    expect(within(detail).getByText("问题")).toBeInTheDocument();
    expect(within(detail).getByText("回答")).toBeInTheDocument();
    expect(screen.getByTestId("history-edit-instruction")).toHaveTextContent(QUESTION);
    expect(screen.getByTestId("entry-text")).toHaveTextContent(ANSWER);
    expect(screen.queryByTestId("history-ask-replaced")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "文本视图" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(writes).toEqual([ANSWER]);
    });

    await open("replaced");
    expect(screen.getByTestId("history-ask-replaced")).toHaveTextContent("已替换选中的文字");
    expect(screen.getByText("原选中文字 · 3 字")).toBeInTheDocument();
    // Copied because the window changed: the selection is as it was.
    await open("copied");
    expect(screen.getByTestId("history-ask")).toBeInTheDocument();
    expect(screen.queryByTestId("history-ask-replaced")).toBeNull();
  });

  // A question's facts read 「润色模型」 and 「润色 900 ms」: nothing was polished.
  it("regression: the facts and the timing name what the AI model did with the entry", async () => {
    const all = rows(Date.now()).map((entry) => ({ ...entry, refine_provider: "groq" as const }));
    const timed = all.map((entry) =>
      entry.id === "replaced"
        ? {
            ...entry,
            timing: {
              pressed_at: entry.at_ms - 1300,
              tail_ms: 0,
              asr_ms: 380,
              refine_ms: 900,
              insert_ms: 20,
              done_ms: 1300,
            },
          }
        : entry,
    );
    const { open } = await openHistory({}, timed);
    const facts = () => screen.getByTestId("history-facts");
    await open("question");
    expect(facts()).toHaveTextContent("回答模型");
    expect(facts()).toHaveTextContent("回答服务商");
    expect(screen.getByText("回答 900 ms")).toBeInTheDocument();
    expect(facts()).not.toHaveTextContent("润色");
    expect(screen.queryByText(/^润色 [\d—]/)).toBeNull();
    await open("replaced");
    expect(within(screen.getByTestId("history-timeline")).getByText("回答 900 ms")).toBeVisible();
    await open("translation");
    expect(facts()).toHaveTextContent("翻译模型");
    expect(facts()).toHaveTextContent("翻译服务商");
    expect(screen.getByText("翻译 900 ms")).toBeInTheDocument();
    await open("untranslated");
    expect(facts()).toHaveTextContent("翻译模型未翻译 · 请求失败");
    expect(screen.getByText("翻译 — · 请求失败")).toBeInTheDocument();
    await open("dictation");
    expect(facts()).toHaveTextContent("润色模型");
    expect(screen.getByText("润色 900 ms")).toBeInTheDocument();
  });

  // A question's timeline ended with 「写入 0 ms」 and its button read 「再次粘贴」: the answer was
  // shown, no window received it.
  it("regression: an answer that was only shown has no writing step and was not pasted before", async () => {
    const all = rows(Date.now()).map((entry) => ({
      ...entry,
      timing: {
        pressed_at: entry.at_ms - 1300,
        tail_ms: 0,
        asr_ms: 380,
        refine_ms: 900,
        insert_ms: entry.outcome.kind === "answered" ? 0 : 20,
        done_ms: 1300,
      },
    }));
    const { open } = await openHistory({}, all);
    const foot = () => within(screen.getByTestId("history-detail-actions"));
    await open("question");
    expect(screen.getByTestId("history-timeline")).toHaveTextContent("回答 900 ms");
    expect(screen.getByTestId("history-timeline")).not.toHaveTextContent("写入");
    expect(foot().getByRole("button", { name: "粘贴到上一个窗口" })).toBeInTheDocument();
    expect(foot().queryByRole("button", { name: "再次粘贴" })).toBeNull();
    // An answer that took the selection's place was written, and can be written again.
    await open("replaced");
    expect(screen.getByTestId("history-timeline")).toHaveTextContent("写入 20 ms");
    expect(foot().getByRole("button", { name: "再次粘贴" })).toBeInTheDocument();
  });

  it("an answer is read with its formatting and its links open in the browser; 复制 takes it as it was written", async () => {
    const text =
      "**8080 端口被占用了**\n- 查出占用的程序：`lsof -i :8080`\n- 见 [文档](https://example.com/a)";
    const [, question, replaced] = rows(Date.now());
    if (question === undefined || replaced === undefined) throw new Error("rows");
    const { open, user, writes, backend } = await openHistory({}, [
      { ...question, text },
      { ...replaced, text },
    ]);
    await open("question");
    const answer = screen.getByTestId("entry-text");
    expect(answer.textContent).not.toMatch(/\*\*|`|\]\(/);
    expect(within(answer).getByText("8080 端口被占用了")).toHaveClass("font-semibold");
    expect(within(answer).getAllByRole("listitem")).toHaveLength(2);
    expect(within(answer).getByText("lsof -i :8080").tagName).toBe("CODE");
    await user.click(within(answer).getByRole("link", { name: "文档" }));
    expect(backend.openedLinks).toEqual(["https://example.com/a"]);
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(writes).toEqual([text]);
    });
    // What took a selection's place shows as it went in.
    await open("replaced");
    expect(screen.getByTestId("entry-text").textContent).toBe(text);
  });

  it("the names and the labels are there in English", async () => {
    const { row, open } = await openHistory({ locale: "en" });
    expect(within(row("translation")).getByTestId("history-kind")).toHaveTextContent("Translation");
    expect(screen.getByRole("radio", { name: "Assistant" })).toBeInTheDocument();
    await open("translation");
    expect(screen.getByRole("radio", { name: "Translation (English)" })).toBeInTheDocument();
    await open("replaced");
    expect(screen.getByTestId("history-ask-replaced")).toHaveTextContent(
      "Replaced the selected text",
    );
  });

  it("regression: the recent results on the home page name them too", async () => {
    renderApp({ backend: backendWith() });
    const recent = await screen.findByTestId("home-recent");
    // As many rows as fit, the newest first.
    await waitFor(() => {
      expect(
        within(recent)
          .getAllByTestId("home-kind")
          .slice(0, 4)
          .map((kind) => within(kind).getByRole("img").getAttribute("aria-label")),
      ).toEqual(["翻译", "AI 助手", "AI 助手", "AI 助手"]);
    });
  });
});
