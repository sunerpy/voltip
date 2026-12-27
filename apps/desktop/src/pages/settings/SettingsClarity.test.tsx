import { defaultEngineSettings } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";
import { otherTarget } from "./Modes";

function modeSummary(row: Element) {
  const result = row.querySelector("summary");
  if (!result) throw new Error("Expected a settings disclosure");
  return result;
}

function openSpeak() {
  const backend = new MockBackend({
    settings: {
      solo_key: "right_alt",
      translate_combo: "right_shift",
      translate_selection_combo: "period",
      translate_hotkey: "Ctrl+Alt+Y",
    },
  });
  return renderApp({ path: "/settings/speak", backend });
}

describe("desktop settings at a glance", () => {
  // The two rows marked by the user in the 0.4.0 settings screenshot were separated by
  // the entire list of languages. One said only 翻译 and both put the key name first.
  it("regression: puts both translations and all their active keys together, above the shared target", async () => {
    openSpeak();
    const modes = await screen.findByTestId("modes");
    const speech = within(modes).getByTestId("mode-translate");
    const selection = within(modes).getByTestId("mode-translate-selection");
    expect(speech.nextElementSibling).toBe(selection);
    expect(selection.nextElementSibling).toBe(screen.getByTestId("translate-targets"));
    expect(speech).not.toHaveAttribute("open");
    expect(selection).not.toHaveAttribute("open");
    const first = modeSummary(speech);
    const second = modeSummary(selection);
    expect(first).toHaveTextContent("语音翻译");
    expect(first).toHaveTextContent("写入光标处");
    expect(second).toHaveTextContent("翻译选中文字");
    expect(second).toHaveTextContent("无需说话");
    expect(second).toHaveTextContent("悬浮窗");
    expect(second).toHaveTextContent("替换原文");
    const keys = (node: Element) =>
      Array.from(node.querySelectorAll("kbd"), (key) => key.textContent);
    expect(keys(first)).toEqual(["右 Alt", "右 Shift", "Ctrl", "Alt", "Y"]);
    expect(keys(second)).toEqual(["右 Alt", "句号"]);
    expect(first.querySelector('[data-icon="mic"]')).toBeInTheDocument();
    expect(second.querySelector('[data-icon="text"]')).toBeInTheDocument();
  });

  it("uses the clipboard destination when pasting is turned off", async () => {
    renderApp({
      path: "/settings/speak",
      backend: new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), inject: "clipboard_only" } },
      }),
    });
    const summary = (await screen.findByTestId("mode-translate")).querySelector("summary");
    expect(summary).toHaveTextContent("剪贴板");
    expect(summary).not.toHaveTextContent("光标处");
  });

  it("unfolds the affected action when registration fails, and lets the user close it again", async () => {
    const user = userEvent.setup();
    const { backend } = openSpeak();
    const row = await screen.findByTestId("mode-translate");
    act(() =>
      backend.publish({ type: "hotkey", ...backend.peek().hotkey, translate_error: "按键已占用" }),
    );
    await waitFor(() => expect(row).toHaveAttribute("open"));
    expect(within(row).getByText("按键已占用")).toBeVisible();
    expect(screen.getByTestId("mode-translate-selection")).not.toHaveAttribute("open");
    await user.click(modeSummary(row));
    expect(row).not.toHaveAttribute("open");
    expect(row.querySelector("summary")).toHaveTextContent("未能生效");
  });

  it("opens the right editor from the catalogue and focuses its actual control", async () => {
    renderApp({ path: "/settings/speak?focus=translate_selection_combo" });
    const row = await screen.findByTestId("mode-translate-selection");
    await waitFor(() => expect(row).toHaveAttribute("open"));
    expect(within(row).getByRole("combobox", { name: "翻译选中文字的第二键" })).toHaveFocus();
    expect(screen.getByTestId("mode-translate")).not.toHaveAttribute("open");
  });

  it("shows a translation first, replaces only on the next press, and never starts a take", async () => {
    const { backend } = openSpeak();
    const user = userEvent.setup();
    const entry = await screen.findByRole("button", { name: "用法演示" });
    const previous = backend.log.length;
    await user.click(entry);
    const demo = within(await screen.findByRole("dialog", { name: "两种翻译怎么用" }));
    await user.click(demo.getByRole("button", { name: "模拟录音结束" }));
    expect(demo.getByTestId("example-speech")).toHaveTextContent("See you at three.");
    await user.click(demo.getByRole("button", { name: "按一次，预览译文" }));
    expect(demo.getByTestId("example-selection")).toHaveTextContent("See you at three.");
    expect(demo.getByTestId("example-floating")).toHaveTextContent("我们三点见。");
    await user.click(demo.getByRole("button", { name: "再按一次，替换原文" }));
    expect(demo.queryByTestId("example-floating")).toBeNull();
    expect(demo.getByTestId("example-selection")).not.toHaveTextContent("See you at three.");
    expect(demo.getByTestId("example-selection")).toHaveTextContent("我们三点见。");
    await user.keyboard("{Escape}");
    expect(entry).toHaveFocus();
    expect(backend.log.slice(previous).some((e) => e.type === "dictation")).toBe(false);
  });

  it.each([
    ["speak", "麦克风与录音", "recording"],
    ["general", "悬浮窗", "overlay"],
    ["ai", "场景", "scenes"],
    ["data", "备份", "backup"],
    ["connect", "服务与集成", "integrations"],
  ])("jumps within %s without leaving the page", async (section, title, part) => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/" + section });
    await user.click(await screen.findByRole("button", { name: "跳到分区" }));
    await user.click(screen.getByRole("menuitem", { name: title }));
    expect(
      screen.getByTestId("settings-content").querySelector('[data-part="' + part + '"]'),
    ).toHaveFocus();
  });
  it.each([
    ["general", "theme"],
    ["general", "overlay_wave"],
    ["ai", "scenes"],
    ["ai", "presets"],
  ])(
    "summarises %s/%s before the full list, and opens the list on a deep link",
    async (section, anchor) => {
      const page = renderApp({ path: "/settings/" + section });
      const panel = await screen.findByTestId("settings-content");
      const find = (p: HTMLElement) =>
        p.querySelector('[data-setting="' + anchor + '"]')?.closest("details");
      const details = find(panel);
      expect(details).toBeInTheDocument();
      expect(details).not.toHaveAttribute("open");
      expect(details?.querySelector("summary")).toHaveTextContent(/\S/);
      page.unmount();
      renderApp({ path: "/settings/" + section + "?focus=" + anchor });
      await waitFor(() =>
        expect(find(screen.getByTestId("settings-content"))).toHaveAttribute("open"),
      );
    },
  );
});

// The original collapsed rows in 通用与外观 both read 更多选项 / 均为默认设置.
// The same value is useful only if the headings distinguish what is hidden.
it.each([
  ["general", "interface", "强调色"],
  ["general", "display", "减少动效"],
  ["speak", "text", "实时预览"],
  ["speak", "recording", "「可以说话」提示音"],
  ["connect", "phones", "中继与配对"],
  ["data", "recordings", "存储空间与清理"],
])(
  "regression: the closed %s/%s row identifies %s before it is opened",
  async (section, id, name) => {
    renderApp({ path: "/settings/" + section });
    const row = await screen.findByTestId(id + "-advanced");
    // A missing preview model opens its alert until the user closes it.
    if (id === "text" && row.hasAttribute("open")) await userEvent.setup().click(modeSummary(row));
    expect(row).not.toHaveAttribute("open");
    expect(row.querySelector("summary")).toHaveTextContent(name);
  },
);

// The menu originally listed the recording section even when RecordingsSection returned null.
it("regression: jumps only to parts available on this computer", async () => {
  const user = userEvent.setup();
  const { backend } = renderApp({ path: "/settings/data" });
  await screen.findByTestId("part-recordings");
  act(() =>
    backend.publish({ type: "audio_cache", ...backend.peek().audio_cache, available: false }),
  );
  expect(screen.queryByTestId("part-recordings")).toBeNull();
  await user.click(screen.getByRole("button", { name: "跳到分区" }));
  expect(screen.getByRole("menuitem", { name: "历史" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "录音" })).toBeNull();
});

it("jumps straight to translation and the assistant without opening their editors", async () => {
  const user = userEvent.setup();
  openSpeak();
  for (const title of ["翻译", "AI 助手"]) {
    await user.click(await screen.findByRole("button", { name: "跳到分区" }));
    await user.click(screen.getByRole("menuitem", { name: title }));
    expect(within(screen.getByTestId("modes")).getByRole("region", { name: title })).toHaveFocus();
    expect(screen.getByTestId("mode-translate")).not.toHaveAttribute("open");
  }
});

// A recorder still listening inside a collapsed row would capture the next normal shortcut.
it("regression: closing the editor also ends a pending shortcut capture", async () => {
  const user = userEvent.setup();
  const { backend } = openSpeak();
  const row = await screen.findByTestId("mode-translate-selection");
  await user.click(modeSummary(row));
  await user.click(within(row).getByRole("button", { name: "录制 · 翻译选中文字" }));
  await waitFor(() => expect(backend.peek().hotkey.capturing).toBe(true));
  await user.click(modeSummary(row));
  await waitFor(() => expect(backend.peek().hotkey.capturing).toBe(false));
  expect(backend.peek().settings.translate_selection_combo).toBe("period");
});

// Mirror the direction users see in §39.11. No recognition, selection or provider call is
// necessary for the description. Regional variants of the same language do not count.
it.each([
  { targets: ["en", "zh", "ja"], current: "zh", locale: "zh-cn", expected: "ja" },
  { targets: ["en", "zh", "ja"], current: "ja", locale: "zh-cn", expected: "en" },
  { targets: ["zh-CN", "zh-TW", "fr"], current: "zh-CN", locale: "zh-tw", expected: "fr" },
  { targets: ["zh"], current: "zh", locale: "zh-cn", expected: "en" },
  { targets: ["fr"], current: "fr", locale: "en", expected: "en" },
  { targets: ["en"], current: "en", locale: "en", expected: "zh" },
  { targets: ["fr"], current: "fr", locale: "system", expected: "zh" },
] as const)(
  "shows the other language for $current in $locale ($targets)",
  ({ targets, current, locale, expected }) => {
    expect(
      otherTarget({ translate_targets: [...targets], translate_target: current, locale }),
    ).toBe(expected);
  },
);

it("reveals the language list on a link and keeps both descriptions current as the list changes", async () => {
  const user = userEvent.setup();
  renderApp({ path: "/settings-window/speak?focus=translate_targets" });
  const ui = within(await screen.findByTestId("translate-targets"));
  await waitFor(() => expect(ui.getByRole("combobox", { name: "翻译目标语言" })).toHaveFocus());
  expect(ui.getByRole("list")).toBeVisible();
  expect(ui.getByText(/已是英语时，改译成中文/)).toBeVisible();
  await user.selectOptions(ui.getByRole("combobox", { name: "翻译目标语言" }), "zh");
  await user.selectOptions(ui.getByRole("combobox", { name: "添加目标语言" }), "ja");
  await waitFor(() => expect(ui.getByText(/已是中文时，改译成日语/)).toBeVisible());
  expect(modeSummary(screen.getByTestId("mode-translate"))).toHaveTextContent("译成中文");
  await user.click(ui.getByRole("button", { name: "收起" }));
  expect(ui.queryByRole("list")).toBeNull();
  expect(ui.getByRole("combobox", { name: "翻译目标语言" })).toHaveValue("zh");
});

it("keeps the mode usable with a saved custom language outside Intl's language tags", async () => {
  const backend = new MockBackend({
    settings: { translate_target: "my_translation", translate_targets: ["my_translation", "zh"] },
  });
  renderApp({ path: "/settings/speak", backend });
  expect(modeSummary(await screen.findByTestId("mode-translate"))).toHaveTextContent(
    "my_translation",
  );
});

it("shows the two shortcut names even if one of them has failed", async () => {
  const { backend } = openSpeak();
  const speech = await screen.findByTestId("mode-translate");
  act(() =>
    backend.publish({ type: "hotkey", ...backend.peek().hotkey, translate_error: "按键已占用" }),
  );
  const summary = modeSummary(speech);
  expect(summary).toHaveTextContent("右 Alt+右 Shift");
  expect(summary).toHaveTextContent("Ctrl+Alt+Y");
  expect(summary).toHaveTextContent("未能生效");
  expect(summary).toHaveTextContent("已生效");
});
