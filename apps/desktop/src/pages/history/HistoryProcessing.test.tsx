import type { HistoryEntry } from "@voltip/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

function take(id: string, extra: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id,
    at_ms: Date.now() - Number(id) * 60_000,
    raw_text: "明天看星河项目",
    text: "明天看星禾项目。",
    kind: "dictation",
    mode: "whole_take",
    asr_model: "local/speech",
    refine_model: "remote/clean",
    duration_ms: 14_800,
    asr_ms: 486,
    refine_ms: 542,
    refined: true,
    starred: true,
    app: { id: "mail", name: "Mail" },
    outcome: { kind: "inserted", via: "paste" },
    ...extra,
  };
}

// The approved history example compares 486 ms to 542 ms. Recording, startup
// and writing belong to the full timeline, never to the processing percentages.
it("regression: processing shares, models and total stay paired with the chosen entry", async () => {
  const user = userEvent.setup();
  const history = [take("1"), take("2", { asr_ms: 1402, refine_ms: 384, text: "下一条。" })];
  renderApp({ path: "/history", mock: { history } });
  await screen.findByTestId("entry-text");
  const summary = () => screen.getByRole("button", { name: /处理详情/ });
  const breakdown = () => screen.getByTestId("history-processing");
  expect(summary()).toHaveAttribute("aria-expanded", "true");
  expect(summary()).toHaveTextContent("1,028 ms");
  const first = breakdown().querySelector('[data-stage="talk"]');
  const second = breakdown().querySelector('[data-stage="polish"]');
  expect(first).toHaveTextContent(/语音识别.*speech.*47\.3%.*486 ms/);
  expect(second).toHaveTextContent(/AI 润色.*clean.*52\.7%.*542 ms/);
  const bar = within(breakdown()).getByRole("img", { name: "耗时拆解" });
  expect([...bar.children].map((part) => part.getAttribute("data-cost"))).toEqual([
    "talk",
    "polish",
  ]);
  expect(bar.children[0]).toHaveStyle({ flexGrow: "486" });
  expect(bar.children[1]).toHaveStyle({ flexGrow: "542" });
  await user.click(summary());
  expect(summary()).toHaveAttribute("aria-expanded", "false");
  expect(summary()).toHaveTextContent("1,028 ms");
  expect(within(breakdown()).queryByRole("img")).toBeNull();
  await user.click(within(screen.getByRole("list", { name: "听写记录" })).getByText("下一条。"));
  expect(summary()).toHaveTextContent("1,786 ms");
  await user.click(summary());
  expect(breakdown()).toHaveTextContent("78.5%");
  expect(breakdown()).toHaveTextContent("21.5%");
  expect(breakdown()).not.toHaveTextContent("47.3%");
});

it("regression: the recording timeline survives separately from processing and a single translation fills the bar", async () => {
  const user = userEvent.setup();
  const history = [
    take("1", {
      timing: {
        pressed_at: Date.now() - 90_000,
        device_open_ms: 55,
        first_audio_ms: 97,
        released_ms: 14_800,
        tail_ms: 145,
        asr_ms: 486,
        refine_ms: 542,
        insert_ms: 12,
        done_ms: 15_985,
      },
    }),
    take("2", {
      kind: "translate_selection",
      raw_text: "hello",
      text: "你好",
      duration_ms: 0,
      asr_ms: 0,
      asr_model: "",
      refine_ms: 360,
      outcome: { kind: "answered" },
    }),
  ];
  renderApp({ path: "/history", mock: { history } });
  const timeline = await screen.findByTestId("history-timeline");
  expect(timeline).toHaveTextContent("总计 15,985 ms");
  expect(screen.getByRole("button", { name: /处理详情/ })).toHaveTextContent("1,028 ms");
  await user.click(within(screen.getByRole("list", { name: "听写记录" })).getByText("你好"));
  const detail = screen.getByTestId("history-processing");
  expect(detail.querySelector('[data-stage="translate"]')).toHaveTextContent(/100\.0%.*360 ms/);
  expect(detail.querySelector('[data-stage="talk"]')).toBeNull();
  expect(detail.querySelectorAll("[data-cost]")).toHaveLength(1);
});

it("regression: comparison shows both complete texts, without a quadratic diff on long takes", async () => {
  const user = userEvent.setup();
  const raw = "报告全文\n".repeat(300);
  const text = raw.replace("全文", "正文");
  renderApp({
    path: "/history",
    mock: { history: [take("1"), take("2", { raw_text: raw, text })] },
  });
  await user.click(await screen.findByRole("radio", { name: "对比" }));
  const compare = () => screen.getByTestId("entry-text");
  expect(compare().querySelector('[data-transcript="raw"] p')?.textContent).toBe("明天看星河项目");
  expect(compare().querySelector('[data-transcript="polished"] p')?.textContent).toBe(
    "明天看星禾项目。",
  );
  expect(compare().querySelector("del")).toHaveTextContent("河");
  expect(compare().querySelector("ins")).toHaveTextContent("禾");
  await user.click(within(screen.getByRole("list", { name: "听写记录" })).getByText(/报告正文/));
  expect(compare().querySelector('[data-transcript="raw"] p')?.textContent).toBe(raw);
  expect(compare().querySelector('[data-transcript="polished"] p')?.textContent).toBe(text);
  expect(compare().querySelector("del,ins")).toBeNull();
});

// In the approved two-pane history the selected row follows Up / Down. Enter
// moves into the document and Escape gives keyboard focus back to that row.
it("regression: keys follow the selected entry and a new document starts at the top", async () => {
  const user = userEvent.setup();
  const history = Array.from({ length: 11 }, (_, index) =>
    take(String(index + 1), { text: "记录" + String(index + 1) }),
  );
  renderApp({ path: "/history", mock: { history } });
  const doc = await screen.findByTestId("history-document");
  const log = screen.getByRole("list", { name: "听写记录" });
  const active = () => within(log).getByRole("button", { pressed: true });
  active().focus();
  doc.scrollTop = 50;
  await user.keyboard("{ArrowDown}");
  expect(active()).toHaveFocus();
  expect(doc).toHaveTextContent("记录2");
  expect(doc.scrollTop).toBe(0);
  await user.keyboard("{Enter}");
  expect(doc).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(active()).toHaveFocus();
  await user.keyboard("{End}");
  expect(await within(log).findByText("记录11")).toBeInTheDocument();
  expect(active()).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(await within(log).findByText("记录10")).toBeInTheDocument();
  expect(active()).toHaveFocus();
  await user.keyboard("{Home}");
  expect(doc).toHaveTextContent("记录1");
});

it("regression: a raw-only search shows the matching spelling and highlights it on the result row", async () => {
  const user = userEvent.setup();
  renderApp({
    path: "/history",
    mock: { history: [take("1"), take("2", { text: "别的内容", raw_text: "别的内容" })] },
  });
  await screen.findByTestId("entry-text");
  await user.type(screen.getByRole("textbox", { name: "搜索历史" }), "星河");
  const log = screen.getByRole("list", { name: "听写记录" });
  expect(await within(log).findByText("星河", { selector: "mark" })).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "原文" }));
  const text = screen.getByTestId("entry-text");
  // The spelling crosses the boundary of a clickable correction. Keep the
  // correction and its own UTF-16 leaf, with the full match still marked.
  expect([...text.querySelectorAll("mark")].map((n) => n.textContent).join("")).toBe("星河");
  expect(text.querySelector("[data-mark] mark")).toHaveTextContent("河");
  expect([...text.querySelectorAll("[data-at]")].map((n) => n.textContent).join("")).toBe(
    "明天看星河项目",
  );
});
