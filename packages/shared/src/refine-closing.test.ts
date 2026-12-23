// The built-in clean-up's closing as the pages say it (docs/dictation.md §3.19): the day in words,
// the tag beside the service, and the preview that keeps to what the core does
// (crates/voltip-core/tests/refine_closing.rs).
import { describe, expect, it } from "vitest";
import { createTranslator } from "./i18n";
import { notRefinedText, serviceReasonText } from "./labels";
import {
  MOCK_REFINE_CLOSES_ON,
  MockBackend,
  type MockBackendOptions,
  mockOptionsFromQuery,
} from "./mock-backend";
import { builtinClosingTag, refineClosingDate, refineClosingText } from "./refine-closing";
import { type EngineSettings, type RefineClosing, type UiEvent, applyEvent } from "./schema";

const zh = createTranslator("zh-CN");
const en = createTranslator("en");
const tw = createTranslator("zh-TW");
const announced: RefineClosing = { closes_on: "2027-01-15", due: false };
const due: RefineClosing = { closes_on: "2027-01-15", due: true };

function closingsOf(backend: MockBackend) {
  const closings: unknown[] = [];
  backend.on((e) => {
    if (e.type === "refine_closing") closings.push(e.closing);
  });
  return closings;
}

const setEngines = (backend: MockBackend, patch: Partial<EngineSettings>) =>
  backend.invoke("settings_set_engines", {
    engines: { ...backend.peek().settings.engines, ...patch },
  });

describe("the closing day in words", () => {
  it("is written in full for the dialog and short for a tag, in the language of the interface", () => {
    expect(refineClosingDate(announced, zh, "long")).toBe("2027 年 1 月 15 日");
    expect(refineClosingDate(announced, zh, "short")).toBe("1 月 15 日");
    expect(refineClosingDate(announced, tw, "long")).toBe("2027 年 1 月 15 日");
    expect(refineClosingDate(announced, en, "long")).toBe("January 15, 2027");
    expect(refineClosingDate(announced, en, "short")).toBe("Jan 15");
    // The core's day, whatever this device's time zone makes of it.
    expect(refineClosingDate({ closes_on: "2027-03-31" }, zh, "long")).toBe("2027 年 3 月 31 日");
  });

  it("stands beside the built-in service only, and only while there is something to say", () => {
    expect(builtinClosingTag(announced, "builtin", zh)).toBe("1 月 15 日关闭");
    expect(builtinClosingTag(announced, "builtin", en)).toBe("Closes Jan 15");
    expect(builtinClosingTag(announced, "groq", zh)).toBeUndefined();
    expect(builtinClosingTag(announced, undefined, zh)).toBeUndefined();
    expect(builtinClosingTag(undefined, "builtin", zh)).toBeUndefined();
    // The day has come and the service still answers: when it stops is not known any more.
    expect(builtinClosingTag(due, "builtin", zh)).toBe("即将停止");
    expect(builtinClosingTag(due, "builtin", en)).toBe("Closing soon");
  });

  it("names the day until it has come, and says that recognition goes on either way", () => {
    const before = refineClosingText(announced, zh);
    expect(before.title).toBe("内置 AI 润色将于 2027 年 1 月 15 日关闭");
    expect(before.cardTitle).toBe("内置 AI 润色将于 1 月 15 日关闭");
    expect(before.cardBody).toBe("请在此之前配置自己的 AI 服务，语音识别不受影响。");
    expect(before.lines).toEqual([
      "使用人数增多，内置 AI 润色共用的额度已不够用，将于 2027 年 1 月 15 日关闭。届时自动润色、翻译、提问和语音编辑需要使用你自己的 AI 服务。",
      "语音识别不受影响，继续免费提供，无需配置。",
      "推荐申请 Groq 密钥，免费额度通常足够日常使用。",
    ]);
    const after = refineClosingText(due, zh);
    expect([after.title, after.cardTitle]).toEqual([
      "内置 AI 润色即将停止",
      "内置 AI 润色即将停止",
    ]);
    expect(after.cardBody).toContain("语音识别不受影响");
    for (const i18n of [zh, tw, en]) {
      const text = refineClosingText(due, i18n);
      expect([text.title, text.cardTitle, text.cardBody, ...text.lines].join("")).not.toMatch(
        /2027|1 月|Jan/,
      );
    }
  });

  it("names on the phone only what the phone does with it: a take it recognised, tidied up", () => {
    const [why, ...rest] = refineClosingText(announced, zh, "phone").lines;
    expect(why).toBe(
      "使用人数增多，内置 AI 润色共用的额度已不够用，将于 2027 年 1 月 15 日关闭。届时如需自动整理在手机上识别的文字，请使用自己的 AI 服务。",
    );
    // The rest is the computers'.
    expect(rest).toEqual(refineClosingText(announced, zh).lines.slice(1));
    expect(refineClosingText(announced, zh, "phone")).toMatchObject({
      title: "内置 AI 润色将于 2027 年 1 月 15 日关闭",
      cardTitle: "内置 AI 润色将于 1 月 15 日关闭",
    });
    expect(refineClosingText(announced, en, "phone").lines[0]).toContain("January 15, 2027");
    // The phone translates, answers and edits nothing by voice.
    for (const closing of [announced, due])
      for (const i18n of [zh, tw, en])
        expect(refineClosingText(closing, i18n, "phone").lines.join("")).not.toMatch(
          /翻译|翻譯|提问|提問|语音编辑|語音編輯|translation|questions|voice edit/i,
        );
    expect(refineClosingText(due, zh, "phone").lines[0]).toContain("即将停止");
  });

  it("names the reason of the take that found it closed", () => {
    expect(notRefinedText("closed")).toContain("内置 AI 润色已关闭");
    // The core's sentence, with the service's own words after it.
    expect(serviceReasonText("内置 AI 润色已关闭：refine service closed: 已停止服务")).toBe(
      "内置 AI 润色已关闭：已停止服务",
    );
    expect(serviceReasonText("内置 AI 润色已关闭：refine service closed: ", "en")).toBe(
      "the built-in AI polish has closed",
    );
  });
});

describe("the event", () => {
  it("sets and clears `UiState.refine_closing`", () => {
    const state = new MockBackend().peek();
    const shown: UiEvent = { type: "refine_closing", closing: { ...due, reminder: "card" } };
    const with1 = applyEvent(state, shown);
    expect(with1.refine_closing).toEqual({ closes_on: "2027-01-15", due: true, reminder: "card" });
    const without = applyEvent(with1, { type: "refine_closing", closing: null });
    expect("refine_closing" in without).toBe(false);
  });
});

describe("the preview's closing", () => {
  it("says nothing unless it is asked for", () => {
    expect(new MockBackend().peek().refine_closing).toBeUndefined();
    // A build without the clean-up has nothing to close.
    const without = new MockBackend({ builtinRefine: false, refineClosing: "announced" });
    expect(without.peek().refine_closing).toBeUndefined();
  });

  it("reminds whoever uses the built-in clean-up, the dialog first and the card from then on", async () => {
    const backend = new MockBackend({
      refineClosing: "announced",
      providerKeys: [{ provider: "groq", kind: "llm" }],
    });
    const { engines, refine_closing, refine_retired } = backend.peek();
    expect(refine_closing).toEqual({
      closes_on: MOCK_REFINE_CLOSES_ON,
      due: false,
      reminder: "dialog",
    });
    // The clean-up works as before.
    expect([engines.refine_ready, engines.refine_issue, refine_retired]).toEqual([
      true,
      undefined,
      undefined,
    ]);
    const closings = closingsOf(backend);
    await backend.invoke("refine_reminder", { reminder: "reminded" });
    await backend.invoke("refine_reminder", { reminder: "reminded" });
    await setEngines(backend, { llm_provider: "groq" });
    await setEngines(backend, { llm_provider: "builtin" });
    await backend.invoke("refine_reminder", { reminder: "dismissed" });
    // It only moves forward.
    await backend.invoke("refine_reminder", { reminder: "reminded" });
    const plain = { closes_on: MOCK_REFINE_CLOSES_ON, due: false };
    const card = { ...plain, reminder: "card" };
    expect(closings).toEqual([card, plain, card, plain]);
    expect(backend.peek().settings.refine_reminder).toBe("dismissed");
  });

  it("changes nothing when there is no closing to be reminded of", async () => {
    const backend = new MockBackend();
    await backend.invoke("refine_reminder", { reminder: "dismissed" });
    expect(backend.peek().settings.refine_reminder).toBeUndefined();
  });

  it("goes from announced to due to closed while the preview runs, and back", async () => {
    const backend = new MockBackend({ refineClosing: "announced" });
    await backend.invoke("refine_reminder", { reminder: "dismissed" });
    const closings = closingsOf(backend);
    backend.setRefineClosing("due");
    backend.setBuiltinRefine(false);
    // The notice that it stopped comes once more, whatever was closed before.
    expect(backend.peek().refine_retired).toEqual({ scenes: 0 });
    backend.setBuiltinRefine(true);
    expect(backend.peek().refine_retired).toBeUndefined();
    backend.setRefineClosing(null);
    const later = { closes_on: MOCK_REFINE_CLOSES_ON, due: true };
    expect(closings).toEqual([later, null, later, null]);
  });

  it("does not tell of the end of what was never used, once the day has come", () => {
    const off = (refineClosing: "announced" | "due") =>
      new MockBackend({
        refineClosing,
        ...mockOptionsFromQuery(new URLSearchParams("polish=off")),
      }).peek().refine_closing?.reminder;
    expect([off("announced"), off("due")]).toEqual(["dialog", undefined]);
  });

  it("does not remind a phone that has the clean-up off, unless a scene turns it on", () => {
    const off = (query: string) =>
      new MockBackend({
        role: "phone",
        ...mockOptionsFromQuery(new URLSearchParams(`refine=announced&polish=off${query}`)),
      }).peek().refine_closing;
    expect(off("")).toEqual({ closes_on: MOCK_REFINE_CLOSES_ON, due: false });
    expect(off("&scenes=polish")?.reminder).toBe("dialog");
  });

  it("keeps the reminder when the answer cannot be saved, and says why", async () => {
    const backend = new MockBackend({ refineClosing: "announced", settingsFailure: "disk full" });
    const errors: string[] = [];
    backend.on((e) => {
      if (e.type === "error") errors.push(e.message);
    });
    await backend.invoke("refine_reminder", { reminder: "reminded" });
    expect(errors).toEqual(["disk full"]);
    expect(backend.peek().refine_closing?.reminder).toBe("dialog");
  });
});

describe("a dev page's address", () => {
  const state = (query: string, more: MockBackendOptions = {}) =>
    new MockBackend({ ...more, ...mockOptionsFromQuery(new URLSearchParams(query)) }).peek();

  it("asks for each situation", () => {
    expect(state("refine=announced").refine_closing).toMatchObject({
      due: false,
      reminder: "dialog",
    });
    expect(state("refine=due").refine_closing).toMatchObject({ due: true, reminder: "dialog" });
    const closed = state("refine=closed");
    expect([closed.refine_closing, closed.refine_retired]).toEqual([undefined, { scenes: 0 }]);
  });

  it("asks for a reminder that was seen already, with the other settings it names", () => {
    const seen = state("refine=announced&reminder=reminded&keys=groq&polish=off");
    expect(seen.refine_closing?.reminder).toBe("card");
    expect(seen.settings.engines.refine_enabled).toBe(false);
    expect(state("refine=due&reminder=dismissed").refine_closing?.reminder).toBeUndefined();
    expect(state("refine=announced&reminder=later").refine_closing?.reminder).toBe("dialog");
  });
});
