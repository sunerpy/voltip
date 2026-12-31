import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_HOTKEY,
  MAX_ACTIVATION_MS,
  createTranslator,
  defaultEngineSettings,
  defaultOverlayStyle,
  SOLO_LOSSES,
  type SoloCombo,
  formatDateTime,
  soloKeyLabel,
  zhT,
} from "@voltip/shared";
import {
  MOCK_HOTKEY_BACKEND,
  MockBackend,
  MOCK_CURRENT_VERSION,
  desktopIdentity,
} from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";
import {
  EXTRA_RECORDING_RANGE,
  HOLD_THRESHOLD_RANGE,
  clampActivationMs,
  soloKeyNotes,
} from "./Hotkey";

/** Exercise the visible path: the saved keys are in the summary, the actual controls in its editor. */
async function openMode(user: ReturnType<typeof userEvent.setup>, id: string) {
  const row = await screen.findByTestId(`mode-${id}`);
  const summary = row.querySelector("summary");
  if (!summary) throw new Error("Expected a mode summary");
  if (!row.hasAttribute("open")) await user.click(summary);
  expect(row).toHaveAttribute("open");
  return summary;
}

describe("Settings · 外观", () => {
  it("regression: picking a tile calls settings_set_theme and repaints <html>; following the system offers the pairs", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/appearance" });
    const group = await screen.findByRole("radiogroup", { name: "主题" });
    // A new install starts on 明亮, the first of the ten tiles, each beside its counterpart.
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.getAttribute("aria-label")),
    ).toEqual(["明亮", "暗黑", "澄空", "夜空", "晨曦", "暮霞", "青岚", "深海", "暖纸", "石墨"]);
    expect(within(group).getByRole("radio", { name: "明亮" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(within(group).getByRole("radio", { name: "暖纸" }));
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("warm");
    });
    expect(document.documentElement.dataset.theme).toBe("warm");
    expect(await screen.findByText("主题已切换：暖纸")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^撤销$/ }));
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("light");
    });
    const follow = screen.getByRole("switch", { name: "跟随系统" });
    await user.click(follow);
    await waitFor(() => {
      expect(backend.peek().settings.follow_system_theme).toBe(true);
    });
    expect(screen.getByText(/跟随系统 · 明亮/)).toBeInTheDocument();
    expect(screen.getByText("prefers-color-scheme: light")).toBeInTheDocument();
    // The choice is now which pair to switch between.
    const pairs = screen.getByRole("radiogroup", { name: "跟随系统时使用的主题" });
    expect(screen.queryByRole("radiogroup", { name: "主题" })).toBeNull();
    await user.click(within(pairs).getByRole("radio", { name: "晨曦与暮霞" }));
    await waitFor(() => {
      expect(backend.peek().settings.system_theme_pair).toBe("dawn");
    });
    expect(document.documentElement.dataset.theme).toBe("dawn");
    expect(screen.getByText(/系统为浅色时用「晨曦」，深色时用「暮霞」/)).toBeInTheDocument();
    // 石墨 has no counterpart: choosing it ends following, and 撤销 goes back to it.
    await user.click(within(pairs).getByRole("radio", { name: "石墨" }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        theme: "graphite",
        follow_system_theme: false,
      });
    });
    await user.click(screen.getByRole("button", { name: /^撤销$/ }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({ theme: "light", follow_system_theme: true });
    });
  });

  it("regression: 恢复默认 brings back 明亮 and 暗黑 as the pair the system switches between", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      settings: { theme: "dawn", follow_system_theme: true, system_theme_pair: "dawn" },
    });
    renderApp({ path: "/settings/appearance", backend });
    await user.click(await screen.findByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        theme: "light",
        follow_system_theme: false,
        system_theme_pair: "light",
      });
    });
  });

  it("玻璃通透度 is a local slider painted on <html>, for the glass themes only", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("voltip.appearance");
    renderApp({ path: "/settings/appearance" });
    const slider = await screen.findByRole("slider", { name: "玻璃通透度" });
    expect(slider).toHaveValue("50");
    expect(slider).toHaveAttribute("aria-valuetext", "50%");
    expect(screen.getByText("50%")).toBeInTheDocument();
    const factor = () => Number(document.documentElement.style.getPropertyValue("--glass-k"));
    expect(factor()).toBe(1);
    fireEvent.change(slider, { target: { value: "100" } });
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(factor()).toBeCloseTo(0.5 / 0.7, 3);
    expect(JSON.parse(window.localStorage.getItem("voltip.appearance") ?? "{}")).toMatchObject({
      glassTransparency: 100,
    });
    // An opaque theme has no glass to see through.
    await user.click(screen.getByRole("radio", { name: "明亮" }));
    await waitFor(() => {
      expect(slider).toBeDisabled();
    });
    await user.click(screen.getByRole("radio", { name: "深海" }));
    await waitFor(() => {
      expect(slider).toBeEnabled();
    });
    window.localStorage.removeItem("voltip.appearance");
  });

  it("the accent colour is a local choice painted on <html>; each swatch shows its own colour", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("voltip.appearance");
    renderApp({ path: "/settings/appearance" });
    const group = await screen.findByRole("radiogroup", { name: "强调色" });
    const swatches = within(group).getAllByRole("radio");
    expect(swatches.map((s) => s.getAttribute("aria-label"))).toEqual([
      "跟随主题",
      "蓝色",
      "绿色",
      "黄色",
      "粉色",
      "橙色",
      "紫色",
      "墨色",
    ]);
    const follow = within(group).getByRole("radio", { name: "跟随主题" });
    expect(follow).toHaveAttribute("aria-checked", "true");
    // Two colours, or it would look the same as the colour the theme happens to have; the name of
    // the choice is beside the row.
    expect(follow.querySelector("[data-split]")).not.toBeNull();
    // Not the ink beside the accent: in 明亮 and 暗黑 the two are one colour, and the swatch was that of
    // 墨色.
    expect(follow.querySelector("[data-split] > span")).toHaveClass("bg-accent-soft");
    expect(group.querySelectorAll("[data-split]")).toHaveLength(1);
    expect(screen.getByTestId("accent-name")).toHaveTextContent("跟随主题");
    // Each swatch names its accent and the painted theme, so the tokens give it its colour.
    for (const swatch of swatches) {
      expect(swatch).toHaveAttribute("data-theme", document.documentElement.dataset.theme);
      expect(swatch.dataset.accent).toBeDefined();
    }
    await user.click(within(group).getByRole("radio", { name: "绿色" }));
    expect(document.documentElement.dataset.accent).toBe("green");
    expect(within(group).getByRole("radio", { name: "绿色" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(JSON.parse(window.localStorage.getItem("voltip.appearance") ?? "{}")).toMatchObject({
      accent: "green",
    });
    expect(screen.getByTestId("accent-name")).toHaveTextContent("绿色");
    await user.click(follow);
    expect(document.documentElement.dataset.accent).toBe("default");
  });

  it("density, font size, overlay position and reduce motion write local appearance", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/appearance" });
    await screen.findByRole("radiogroup", { name: "主题" });
    await user.click(screen.getByRole("radio", { name: "紧凑" }));
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(screen.getByTestId("font-size")).toHaveTextContent("14 px");
    await user.click(screen.getByRole("button", { name: "增大字号" }));
    expect(screen.getByTestId("font-size")).toHaveTextContent("15 px");
    for (let i = 0; i < 5; i += 1)
      await user.click(screen.getByRole("button", { name: "减小字号" }));
    expect(screen.getByTestId("font-size")).toHaveTextContent("12 px");
    expect(screen.getByRole("button", { name: "减小字号" })).toBeDisabled();
    for (let i = 0; i < 7; i += 1)
      await user.click(screen.getByRole("button", { name: "增大字号" }));
    expect(screen.getByRole("button", { name: "增大字号" })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "顶部" }));
    expect(screen.getByRole("radio", { name: "顶部" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("switch", { name: "减少动效" }));
    expect(document.documentElement.dataset.reduceMotion).toBe("true");
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(screen.getByTestId("font-size")).toHaveTextContent("14 px");
  });

  // The switch stood at 开 and could not be used where the system asks for less motion, and there the
  // microphone still brightens and dims: nothing could make the page stand still.
  it("regression: 减少动效 stops what the system's own setting leaves", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    try {
      const user = userEvent.setup();
      renderApp({ path: "/settings/appearance" });
      const reduce = await screen.findByRole("switch", { name: "减少动效" });
      expect(document.documentElement.dataset.reduceMotion).toBe("system");
      expect(reduce).toBeEnabled();
      expect(reduce).not.toBeChecked();
      expect(document.querySelector('[data-setting="reduce_motion"]')).toHaveTextContent(
        "系统已开启",
      );
      await user.click(reduce);
      expect(document.documentElement.dataset.reduceMotion).toBe("true");
      expect(reduce).toBeChecked();
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, "matchMedia");
      else Object.defineProperty(window, "matchMedia", original);
    }
  });

  it("标题栏快捷切换 takes the recording source and the speech model off the title bar, and brings them back", async () => {
    window.localStorage.removeItem("voltip.appearance");
    const user = userEvent.setup();
    renderApp({ path: "/settings/appearance" });
    const row = await screen.findByRole("switch", { name: "标题栏快捷切换" });
    expect(row).toBeChecked();
    expect(screen.getByTestId("quick-switches")).toBeInTheDocument();
    await user.click(row);
    expect(row).not.toBeChecked();
    expect(screen.queryByTestId("quick-switches")).toBeNull();
    expect(screen.getByTestId("polish-chip")).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("voltip.appearance") ?? "{}")).toMatchObject({
      titleBarSwitches: false,
    });
    await user.click(row);
    expect(screen.getByTestId("quick-switches")).toBeInTheDocument();
    window.localStorage.removeItem("voltip.appearance");
  });

  // The button sat in the strip under 减少动效, cleared the theme and the pill's look without a word,
  // and left the accent as it was.
  it("regression: 恢复外观默认设置 is a row at the end of the page, includes the accent, says so, and 撤销 brings everything back", async () => {
    const user = userEvent.setup();
    const local = {
      accent: "pink",
      density: "compact",
      fontSizePx: 16,
      glassTransparency: 80,
      reduceMotion: true,
      titleBarSwitches: false,
    };
    window.localStorage.setItem("voltip.appearance", JSON.stringify(local));
    const style = {
      ...defaultOverlayStyle(),
      layout: "minimal" as const,
      wave: "sunset" as const,
    };
    const backend = new MockBackend({
      identity: desktopIdentity(),
      settings: {
        theme: "dusk",
        follow_system_theme: false,
        system_theme_pair: "dawn",
        overlay: "top",
        overlay_style: style,
      },
    });
    act(() => {
      backend.simulatePillDropped({ monitor: "DP-1", x: 2500, y: 1200 });
    });
    renderApp({ path: "/settings/appearance", backend });
    const row = await screen.findByTestId("restore-appearance");
    const pane = screen.getByTestId("general-pane");
    expect(pane.lastElementChild).toContainElement(row);
    expect(row).toHaveTextContent("恢复外观默认设置");
    expect(row).toHaveTextContent(
      "主题、强调色、字号、密度、标题栏、玻璃通透度、动效和悬浮窗都会恢复默认。",
    );
    expect(document.documentElement.dataset.accent).toBe("pink");

    await user.click(within(row).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        theme: "light",
        follow_system_theme: false,
        system_theme_pair: "light",
        overlay: "bottom",
      });
    });
    expect(backend.peek().settings.overlay_position).toBeUndefined();
    expect(backend.peek().settings.overlay_style ?? defaultOverlayStyle()).toEqual(
      defaultOverlayStyle(),
    );
    expect(document.documentElement.dataset.accent).toBe("default");
    expect(JSON.parse(window.localStorage.getItem("voltip.appearance") ?? "{}")).toMatchObject({
      accent: "default",
      density: "default",
      fontSizePx: 14,
      glassTransparency: 50,
      reduceMotion: false,
      titleBarSwitches: true,
    });

    expect(await screen.findByText("已恢复外观默认设置")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        theme: "dusk",
        follow_system_theme: false,
        system_theme_pair: "dawn",
        overlay: "top",
        overlay_position: { monitor: "DP-1", x: 2500, y: 1200 },
        overlay_style: style,
      });
    });
    expect(JSON.parse(window.localStorage.getItem("voltip.appearance") ?? "{}")).toEqual(local);
    window.localStorage.removeItem("voltip.appearance");
  });

  // The strip under 减少动效 repeated the key combination, which is not the key in use when one key
  // starts a take, and a latency nobody could place.
  it("regression: the appearance page shows neither the hotkey nor the last take's latency", async () => {
    const backend = new MockBackend();
    renderApp({ path: "/settings/appearance", backend });
    const pane = await screen.findByTestId("general-pane");
    const hotkey = backend.peek().settings.hotkey;
    expect(within(pane).queryByLabelText(hotkey.split("+").join(" "))).toBeNull();
    expect(pane).not.toHaveTextContent("延迟");
    expect(pane).not.toHaveTextContent("暂无听写记录");
  });

  it("regression: the pill's placement is a core setting the shell reads, the same on every platform", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ identity: { ...desktopIdentity(), platform: "linux" } });
    renderApp({ path: "/settings/appearance", backend });
    const group = await screen.findByRole("radiogroup", { name: "位置" });
    expect(within(group).getByRole("radio", { name: "底部" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The Linux note claimed an off default no code implemented.
    expect(screen.queryByText(/默认关闭/)).toBeNull();
    await user.click(within(group).getByRole("radio", { name: "关闭" }));
    expect(backend.peek().settings.overlay).toBe("off");
    expect(within(group).getByRole("radio", { name: "关闭" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(window.localStorage.getItem("voltip.appearance") ?? "").not.toContain("overlay");
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(backend.peek().settings.overlay).toBe("bottom");
    });
  });

  /** docs/dictation.md §38 (user report 2026-11-19, the pill fixed at the bottom centre): a pill
   *  the user dragged reads 自定义, selected; 顶部, 底部, 关闭 (user decision 2026-12-01) and 恢复默认
   *  all put it back where the placement says. */
  it("a dragged pill reads 自定义; choosing a placement or 恢复默认 puts it back", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ identity: desktopIdentity() });
    renderApp({ path: "/settings/appearance", backend });
    const group = await screen.findByRole("radiogroup", { name: "位置" });
    expect(within(group).queryByRole("radio", { name: "自定义" })).toBeNull();
    expect(await screen.findByText(/按住悬浮窗可以拖到别处，位置会被记住/)).toBeInTheDocument();

    // 关闭 last: with the pill off there is no pill to drag.
    for (const put of ["底部", "顶部", "恢复默认", "关闭"]) {
      act(() => {
        backend.simulatePillDropped({ monitor: "\\\\.\\DISPLAY1", x: 2500, y: 1200 });
      });
      const custom = await within(group).findByRole("radio", { name: "自定义" });
      expect(custom).toHaveAttribute("aria-checked", "true");
      expect(
        within(group)
          .getAllByRole("radio")
          .filter((radio) => radio.getAttribute("aria-checked") === "true"),
      ).toEqual([custom]);
      await user.click(
        put === "恢复默认"
          ? screen.getByRole("button", { name: "恢复默认" })
          : within(group).getByRole("radio", { name: put }),
      );
      await waitFor(() => {
        expect(within(group).queryByRole("radio", { name: "自定义" })).toBeNull();
      });
      expect({ put, position: backend.peek().settings.overlay_position }).toEqual({
        put,
        position: undefined,
      });
    }
    expect(backend.peek().settings.overlay).toBe("off");
    // Picking 自定义 itself changes nothing.
    await user.click(within(group).getByRole("radio", { name: "底部" }));
    act(() => {
      backend.simulatePillDropped({ x: 1, y: 2 });
    });
    await user.click(await within(group).findByRole("radio", { name: "自定义" }));
    expect(backend.peek().settings.overlay_position).toEqual({ x: 1, y: 2 });
  });

  it("docs/dictation.md section 39.6: the pill's look is saved whole; a colour of the user's own stays in the list, 恢复默认 brings the default look back", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/appearance",
      backend: new MockBackend({
        settings: { overlay_style: { ...defaultOverlayStyle(), color: "#0a84ff" } },
      }),
    });
    const layout = await screen.findByRole("radiogroup", { name: "样式" });
    expect(within(layout).getByRole("radio", { name: "分离式" })).toBeChecked();
    expect(
      within(screen.getByRole("radiogroup", { name: "颜色" })).getByRole("radio", {
        name: "自定义 · #0a84ff",
      }),
    ).toBeChecked();
    await user.click(
      within(screen.getByRole("radiogroup", { name: "文字" })).getByRole("radio", {
        name: "不显示",
      }),
    );
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style).toMatchObject({
        layout: "split",
        text: "off",
      });
    });
    await user.click(within(layout).getByRole("radio", { name: "只有波形" }));
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style).toEqual({
        ...defaultOverlayStyle(),
        layout: "minimal",
        color: "#0a84ff",
        text: "off",
      });
    });
    // The capsule alone shows no text, so there is no choice about it.
    expect(screen.queryByRole("radiogroup", { name: "文字" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style ?? defaultOverlayStyle()).toEqual(
        defaultOverlayStyle(),
      );
    });
  });

  // 「About and updates」 broke into two lines beside the version.
  it("regression: the last row of the English menu fits beside the version", async () => {
    renderApp({ path: "/settings/appearance", mock: { settings: { locale: "en" } } });
    const row = await screen.findByTestId("settings-version");
    expect(row).toHaveTextContent(/^About\d/);
    expect(row).toHaveAccessibleName(/^About and updates · /);
  });

  it("where the pill cannot be dragged (macOS, a pure Wayland session) the help does not offer it", async () => {
    renderApp({
      path: "/settings/appearance",
      backend: new MockBackend({ identity: desktopIdentity(), overlayMovable: false }),
    });
    await screen.findByRole("radiogroup", { name: "位置" });
    expect(
      await screen.findByText(
        /^关闭后只在主窗口和托盘显示状态，AI 助手的回答和失败提示仍会出现。$/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/拖到别处/)).toBeNull();
  });

  it("shows real AI 与模型 / 通用与外观 / 隐私与数据 / 关于与更新 panes without sample footnotes", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/appearance",
      backend: new MockBackend({ identity: { ...desktopIdentity(), platform: "linux" } }),
    });
    await screen.findByRole("radiogroup", { name: "主题" });
    expect(screen.queryByTestId("sample-data-notice")).toBeNull();
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /隐私与数据/ }));
    expect(screen.getByRole("heading", { name: "隐私与数据", level: 2 })).toBeInTheDocument();
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    expect(screen.getByTestId("data-pane")).toBeInTheDocument();
    // 通用与外观 and 关于与更新 are real: the language and the look, the version facts and the updates.
    await user.click(screen.getByRole("tab", { name: /通用与外观/ }));
    expect(screen.getByRole("heading", { name: "通用与外观", level: 2 })).toBeInTheDocument();
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "界面语言" })).toBeInTheDocument();
    await user.click(screen.getByTestId("settings-version"));
    expect(screen.getByRole("heading", { name: "关于与更新", level: 2 })).toBeInTheDocument();
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    // User decision 2026-10-01: AGPL-3.0-or-later after 0.0.20 (Apache-2.0 before).
    expect(screen.getByText("AGPL-3.0-or-later")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("settings-content")).getByText(MOCK_CURRENT_VERSION),
    ).toBeInTheDocument();
    expect(screen.getByTestId("model-sources")).toHaveTextContent(
      "handy-computer/Qwen3-ASR-0.6B-gguf",
    );
    // docs/dictation.md §29.12 (user decision D21): the live preview model comes from sherpa-onnx's
    // release on GitHub; its Hugging Face repository is gone.
    expect(screen.getByTestId("model-sources")).toHaveTextContent("github.com/k2-fsa/sherpa-onnx");
    expect(screen.getByTestId("model-sources")).not.toHaveTextContent("x-asr");
    expect(
      screen.getByText(
        "模型文件从这些仓库下载（Hugging Face，或 GitHub 上的发布包），各自遵循其发布页上的许可证。",
      ),
    ).toBeInTheDocument();
    // AGPL left this guard on 2026-10-01: it is the licence now (see above).
    expect(screen.queryByText(/私有|All rights reserved/)).toBeNull();
    expect(screen.getByTestId("update-status")).toHaveTextContent("尚未检查更新");
    // The repository opens through the shell (the webview names the page); 反馈 is the same
    // dialog the sidebar opens, in this dialog's place, never the issue tracker (user feedback and
    // decision 2026-09-28).
    await user.click(screen.getByRole("button", { name: "源代码" }));
    expect(backend.linksOpened).toEqual(["source"]);
    // The log's folder, and a word when there is none to open.
    await user.click(screen.getByTestId("about-logs"));
    expect(backend.logsOpened).toBe(1);
    vi.spyOn(backend, "logsOpen").mockRejectedValueOnce(new Error("no log is kept"));
    await user.click(screen.getByTestId("about-logs"));
    expect(await screen.findByText("无法打开运行日志")).toBeInTheDocument();
    await user.click(screen.getByTestId("about-feedback"));
    expect(await screen.findByRole("dialog", { name: "反馈" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(backend.linksOpened).toEqual(["source"]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "反馈" })).toBeNull();
    await user.click(screen.getByTestId("sidebar-settings"));
    // 语音模型 and 润色与问答模型 are pages since 2026-09-28: no group of the dialog is one of them, and
    // AI 与模型 only leads there.
    expect(screen.queryByRole("tab", { name: /语音模型|润色与问答模型/ })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "AI 与模型" }));
    // No provider card: the only cards here are the scenes, in a part of their own.
    expect(within(screen.getByTestId("part-services")).queryByRole("article")).toBeNull();
    await user.keyboard("{Escape}");
    // The 语音模型 page is the recognition half of the former engines pane: the provider cards
    // read the core's engines, the local model manager sits underneath; the LLM half is 润色与问答模型.
    await user.click(screen.getByRole("button", { name: /^AI 与模型$/ }));
    const pane = await screen.findByTestId("page-speech");
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "语音模型", selected: true })).toBeInTheDocument();
    expect(screen.queryByTestId("sample-footnote")).toBeNull();
    expect(within(pane).getByRole("article", { name: "内置服务" })).toBeInTheDocument();
    expect(within(pane).getByRole("article", { name: "本机" })).toBeInTheDocument();
    expect(within(pane).getAllByText("Qwen/Qwen3-ASR-1.7B").length).toBeGreaterThan(0);
    expect(within(pane).getByTestId("providers-asr")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "润色与问答模型" }));
    const ai = await screen.findByTestId("page-ai");
    expect(screen.getByRole("tab", { name: "润色与问答模型", selected: true })).toBeInTheDocument();
    expect(within(ai).getByTestId("providers-llm")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/第二阶段|示例数据|计划中/);
  });
});

describe("Settings · 对话框", () => {
  /** User report 2026-11-19 (Paseo agent smart-cougar): 「設定視窗無法自由移動，當桌面同時開啟多個程式
   *  就會減低操作便利性。」 On 2026-12-01 the dialog's title row and header became drag regions of
   *  the main window, and the user then asked (2026-12-02): 「让设置框可以拖拽移动，不能再与主窗口一起
   *  移动。」 Where the shell can, settings now open in a window of their own that drags by itself
   *  (SettingsWindow.test.tsx); where it cannot (macOS, the browser preview), the dialog drags
   *  nothing, so the main window never moves with it. */
  it("regression: the dialog no longer drags the main window (user request 2026-12-02)", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(dialog).toHaveAttribute("data-frame", "dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.querySelector("header")).not.toBeNull();
    expect(dialog.querySelector("[data-tauri-drag-region]")).toBeNull();
    expect(dialog.closest("[data-tauri-drag-region]")).toBeNull();
    expect(screen.getByTestId("settings-scrim")).not.toHaveAttribute("data-tauri-drag-region");
  });

  /** The same report: a press that starts in the dialog may end with the pointer over the scrim (a
   *  text selection, a drag that went nowhere). Only a press and a release both on the scrim close it. */
  it("regression: a press that starts in the dialog and is released over the scrim does not close it", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const scrim = screen.getByTestId("settings-scrim");

    const header = dialog.querySelector("header");
    expect(header).not.toBeNull();
    await user.pointer([
      { keys: "[MouseLeft>]", target: header ?? dialog },
      { target: scrim },
      { keys: "[/MouseLeft]" },
    ]);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    await user.pointer([
      { keys: "[MouseLeft>]", target: within(dialog).getByTestId("settings-content") },
      { target: scrim },
      { keys: "[/MouseLeft]" },
    ]);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();

    // Review of 2026-12-01: the other way round, a press on the scrim released in the panel, the
    // browser sends the click to the scrim too; it does not close either.
    await user.pointer([
      { keys: "[MouseLeft>]", target: scrim },
      { target: within(dialog).getByTestId("settings-content") },
      { keys: "[/MouseLeft]" },
    ]);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();

    // A press and a release on the scrim still close it.
    await user.click(scrim);
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });

  it("regression: settings open as a modal dialog over the previous page and close back to it", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.queryByTestId("page-background")).toBeNull();
    const area = screen.getByRole("main");
    const home = screen.getByTestId("page-home");
    expect(home.parentElement).toBe(area);

    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    // The home page stays mounted beneath, inert and hidden from assistive tech.
    const beneath = screen.getByTestId("page-background");
    expect(beneath).not.toBeEmptyDOMElement();
    expect(beneath).toHaveAttribute("aria-hidden", "true");
    expect(beneath).toHaveAttribute("inert");
    // No extra box: the same page is still a direct child of its original scroll area.
    expect(beneath).toBe(area);
    expect(screen.getByTestId("page-home")).toBe(home);
    expect(home.parentElement).toBe(area);
    expect(screen.getByRole("main")).toContainElement(dialog);
    expect(within(dialog).getByRole("tab", { name: /外观/, selected: true })).toHaveFocus();
    expect(
      within(dialog).getByRole("heading", { name: "通用与外观", level: 2 }),
    ).toBeInTheDocument();
    // The header has the page name, a jump within it, the way out and no settings values.
    expect(within(dialog).getByRole("banner")).toHaveTextContent(/^通用与外观跳到分区$/);
    expect(within(dialog).getByRole("button", { name: "关闭" })).toHaveAttribute(
      "title",
      "关闭（Esc）",
    );

    // ↑/↓ move between groups through the route; the content follows.
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(dialog).getByRole("tab", { name: "连接", selected: true })).toHaveFocus();
    expect(within(dialog).getByRole("heading", { name: "连接", level: 2 })).toBeInTheDocument();
    // Past the last group comes the first, and back.
    await user.keyboard("{ArrowDown}");
    expect(within(dialog).getByRole("tab", { name: "说话", selected: true })).toBeInTheDocument();
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(within(dialog).getByRole("tab", { name: /外观/, selected: true })).toBeInTheDocument();
    await user.keyboard("{Home}");
    expect(within(dialog).getByRole("tab", { name: "说话" })).toHaveFocus();
    await user.keyboard("{End}{ArrowUp}{ArrowUp}");
    expect(within(dialog).getByRole("tab", { name: /外观/, selected: true })).toHaveFocus();

    // Clicking inside keeps it open; Esc closes back to the page beneath.
    await user.click(within(dialog).getByRole("heading", { name: "通用与外观", level: 2 }));
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.queryByTestId("page-background")).toBeNull();
    expect(screen.getByRole("main")).toBe(area);
    expect(screen.getByTestId("page-home")).toBe(home);
    expect(area).not.toHaveAttribute("inert");
    expect(area).not.toHaveAttribute("aria-hidden");
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();

    // From another page the dialog remembers that page: the sidebar opens it, 关闭 returns.
    await user.click(screen.getByRole("button", { name: /^手机 · / }));
    await user.click(screen.getByRole("button", { name: /^设置$/ }));
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();

    // The scrim closes too.
    await user.keyboard("{Control>},{/Control}");
    await user.click(screen.getByTestId("settings-scrim"));
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();
  });

  it("regression: a deep link to /settings/hotkey renders home beneath the dialog", async () => {
    renderApp({ path: "/settings/hotkey" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "说话", selected: true })).toBeInTheDocument();
    expect(within(dialog).getByTestId("hotkey-recorder")).toBeInTheDocument();
    // The method readout is the shell's own report (the mock's here), in plain words.
    expect(within(dialog).getByTestId("hotkey-backend")).toHaveTextContent(MOCK_HOTKEY_BACKEND);
    expect(screen.getByTestId("page-background")).not.toBeEmptyDOMElement();
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
  });

  it("regression: the settings dialog is fluid (no fixed 640 px column)", async () => {
    renderApp({ path: "/settings/appearance" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    // Sizes live in the settings stylesheet now. The window still takes the whole webview.
    expect(dialog).toHaveClass("settings-panel");
    expect(dialog).toHaveAttribute("data-frame", "dialog");
    const settingsCss = readFileSync(resolve(import.meta.dirname, "settings.css"), "utf8");
    const frame = settingsCss.match(/\.settings-panel\[data-frame="dialog"\]\s*\{([^}]+)\}/)?.[1];
    expect(frame).toContain("width: min(1190px, calc(100vw - clamp(40px, 9vw, 154px)))");
    expect(frame).toContain("height: min(798px, calc(100dvh - clamp(32px, 6.5vh, 76px)))");
    const nav = within(dialog).getByRole("tablist", { name: "设置分组" }).closest("nav");
    // Wide enough for the longest English name at the default text size; larger text wraps it instead
    // of cutting it.
    expect(nav).toHaveClass("settings-nav");
    expect(settingsCss).toMatch(/\.settings-nav\s*\{[^}]*width: clamp\(226px, 21vw, 266px\)/);
    for (const tab of within(dialog).getAllByRole("tab")) {
      expect(tab.outerHTML).not.toContain("truncate");
    }
    const content = within(dialog).getByTestId("settings-content");
    expect(content).toHaveClass("settings-content", "min-h-0", "flex-1", "overflow-auto", "p-6");
    expect(settingsCss).toMatch(
      /\.settings-content\s*\{[^}]*padding-inline-start: var\(--page-start\)/,
    );
    const fixed = [content, ...content.querySelectorAll("*")].filter((el) =>
      /w-\[640px\]|w-\[200px\]/.test(el.className),
    );
    expect(fixed).toHaveLength(0);
    // The content takes the dialog's width: no 720 px column inside it.
    expect(content.firstElementChild?.className ?? "").not.toMatch(/max-w-\[/);
  });

  // User report 2026-09-29: switching groups sometimes left the panel white until another group
  // was opened and this one again. The scroll area was one element for every group, so a group
  // opened at the offset the previous one was read to: partly scrolled (快捷键 read to its end
  // opened 外观 with its heading cut off), and on WebKit's scrolling an empty panel.
  it("regression: every group opens at its top in a scroll area of its own", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/hotkey" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const hotkey = within(dialog).getByTestId("settings-content");
    hotkey.scrollTop = 420;
    for (const [tab, heading] of [
      ["连接", "连接"],
      ["通用与外观", "通用与外观"],
      ["说话", "说话"],
    ] as const) {
      await user.click(within(dialog).getByRole("tab", { name: tab }));
      expect(within(dialog).getByRole("heading", { name: heading, level: 2 })).toBeInTheDocument();
      const panel = within(dialog).getByTestId("settings-content");
      expect(panel.scrollTop).toBe(0);
      expect(panel).toHaveAttribute("aria-labelledby", `vt-settings-tab-${panel.dataset.section}`);
      panel.scrollTop = 420;
    }
    // Esc still closes from any group.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });

  it("regression: Esc while recording cancels the recording without closing the dialog", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const recorder = await screen.findByTestId("hotkey-recorder");
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(recorder).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Escape}");
    expect(recorder).toHaveAttribute("data-recording", "false");
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    // A chord recorded while listening never reaches the shell's Ctrl H shortcut.
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    await user.keyboard("{Control>}h{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings.hotkey).toBe("Ctrl+H");
    });
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "历史记录", level: 1 })).toBeNull();
    // Esc after recording closes the dialog as usual.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });
});

describe("Settings · 录音方式的示例", () => {
  // With 右 Alt set as the lone key the home page said 「按一下 右 Alt」 and this page 「按一下 Ctrl Alt
  // Space 开始」.
  it("regression: names the lone key first, and the chord as the other way", async () => {
    const chord = renderApp({
      path: "/settings/speak",
      backend: new MockBackend({ settings: { activation: "toggle", hotkey: "Ctrl+Alt+Space" } }),
    });
    expect(await screen.findByTestId("activation-hint")).toHaveTextContent(
      /^按一下 Ctrl Alt Space 开始，再按一下结束$/,
    );
    chord.unmount();
    renderApp({
      path: "/settings/speak",
      backend: new MockBackend({
        settings: { activation: "toggle", hotkey: "Ctrl+Alt+Space", solo_key: "right_alt" },
      }),
    });
    expect(await screen.findByTestId("activation-hint")).toHaveTextContent(
      /^按一下 右 Alt 开始，再按一下结束也可以按 Ctrl Alt Space$/,
    );
  });
});

describe("Settings · 窗口的样子", () => {
  // The settings were flat colour blocks: group names without an icon on a tinted column behind a
  // divider, and a version number as the only sign of 关于与更新.
  it("regression: the groups are a floating panel with an icon each, over the app's canvas", async () => {
    renderApp({ path: "/settings/general" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(dialog).toHaveClass("app-canvas");
    const nav = within(dialog).getByRole("tablist", { name: "设置分组" }).closest("nav");
    expect(nav).toHaveClass("rounded-panel", "bg-panel", "border-panel-edge", "shadow-panel");
    const icons = within(dialog)
      .getAllByRole("tab")
      .map((tab) => tab.querySelector("svg")?.getAttribute("data-icon"));
    expect(icons).toEqual(["mic", "cpu", "palette", "shield", "link"]);
    expect(within(dialog).getByRole("tab", { selected: true }).querySelector("svg")).toHaveClass(
      "text-accent-text",
    );
    expect(within(dialog).getByRole("banner").className).not.toMatch(/border-b/);
  });

  // Opened with the mouse, the group open had a 2 px focus ring that looked like a text field, cut
  // off at the top of the list.
  it("regression: the focus given on opening shows no ring, unless the keyboard opened it or moved it", async () => {
    const user = userEvent.setup();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const given = (name: string) =>
      focus.mock.calls.flatMap(([options], i) => {
        const on = focus.mock.contexts[i];
        return on instanceof HTMLElement && on.id === name ? [options] : [];
      });
    renderApp();
    await user.click(await screen.findByRole("button", { name: /^设置$/ }));
    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "通用与外观" })).toHaveFocus();
    expect(given("vt-settings-tab-general")).toEqual([{ focusVisible: false }]);
    await user.keyboard("{ArrowDown}");
    expect(given("vt-settings-tab-data")).toEqual([{ focusVisible: true }]);
    // Room for the ring inside the scrolling list.
    expect(within(dialog).getByRole("tablist", { name: "设置分组" })).toHaveClass("p-1");
    await user.keyboard("{Escape}");
    focus.mockClear();
    await user.keyboard("{Control>},{/Control}");
    expect(given("vt-settings-tab-general")).toEqual([{ focusVisible: true }]);
    focus.mockRestore();
  });
});

describe("Settings · 版本行", () => {
  const line = () => screen.getByTestId("settings-version");

  it("under the groups shows the version, says when a newer one waits, and opens 关于与更新", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/general" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    await waitFor(() => {
      expect(line()).toHaveTextContent(new RegExp(`^关于与更新${MOCK_CURRENT_VERSION}$`));
    });
    expect(line().querySelector("svg")).toHaveAttribute("data-icon", "info");
    expect(screen.queryByTestId("settings-version-news")).toBeNull();
    expect(line()).not.toHaveAttribute("aria-current");
    act(() => {
      backend.publish({
        type: "update",
        state: "available",
        version: "9.9.9",
        current: MOCK_CURRENT_VERSION,
      });
    });
    expect(line()).toHaveAccessibleName(`关于与更新 · 有新版本 · ${MOCK_CURRENT_VERSION}`);
    expect(screen.getByTestId("settings-version-news")).toHaveAttribute("title", "有新版本");
    act(() => {
      backend.publish({ type: "update", state: "ready", version: "9.9.9" });
    });
    expect(within(line()).getByRole("img")).toHaveAccessibleName(
      zhT.t("settings.versionLine.ready"),
    );
    expect(within(line()).getByText(MOCK_CURRENT_VERSION)).toHaveClass("text-fg-muted");

    await user.click(line());
    expect(line()).toHaveFocus();
    expect(line()).toHaveAttribute("aria-current", "page");
    // On the surface of the current page the muted text falls under 4.5:1.
    expect(within(line()).getByText(MOCK_CURRENT_VERSION)).toHaveClass("text-fg");
    expect(within(dialog).getByRole("heading", { name: "关于与更新", level: 2 })).toBeVisible();
    // It is no group: none is lit, and the keys go on from the groups above it.
    expect(within(dialog).queryByRole("tab", { selected: true })).toBeNull();
    await user.click(within(dialog).getByRole("tab", { name: "连接" }));
    expect(line()).not.toHaveAttribute("aria-current");
  });
});

describe("Settings · 听写", () => {
  it("the insert setting writes settings_patch_engines { inject } with the rest of the block unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "说话", selected: true })).toBeInTheDocument();
    const pane = within(dialog).getByTestId("speak-pane");
    expect(within(pane).getByRole("radio", { name: "粘贴到光标处" })).toBeChecked();
    await user.click(within(pane).getByRole("radio", { name: "仅复制到剪贴板" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        inject: "clipboard_only",
      });
    });
    expect(within(pane).getByRole("radio", { name: "仅复制到剪贴板" })).toBeChecked();
    // 写入方式 comes last on the page: after how a take starts, what it records and its language.
    expect(
      [...pane.querySelectorAll<HTMLElement>("[data-part]")].map((part) => part.dataset.part),
    ).toEqual(["keys", "recording", "text", "insert"]);
  });
});

describe("Settings · 听写 · 剪贴板与窗口切换 (docs/dictation.md section 14.3)", () => {
  it("the clipboard and switched-window settings write settings_patch_engines with the rest unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    expect(within(pane).getByRole("radio", { name: "恢复原内容" })).toBeChecked();
    expect(within(pane).getByRole("radio", { name: "只复制" })).toBeChecked();
    expect(within(pane).getByText(/之后放回原来的内容，或保留识别结果/)).toBeInTheDocument();
    await user.click(within(pane).getByRole("radio", { name: "保留识别结果" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        clipboard_after: "keep",
      });
    });
    await user.click(within(pane).getByRole("radio", { name: "粘贴到当前窗口" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        clipboard_after: "keep",
        switched_window: "paste_here",
      });
    });
    expect(within(pane).getByRole("radio", { name: "保留识别结果" })).toBeChecked();
    expect(within(pane).getByRole("radio", { name: "粘贴到当前窗口" })).toBeChecked();
  });
});

describe("Settings · 听写 · 写入确认与结果卡片 (docs/dictation.md section 28)", () => {
  it("检查文字是否写入 and 识别结果卡片常驻 are on by default, say what they do, and write settings_patch_engines with the rest unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    const check = within(pane).getByRole("switch", { name: "检查文字是否写入" });
    const stay = within(pane).getByRole("switch", { name: "识别结果卡片常驻" });
    expect(check).toHaveAttribute("aria-checked", "true");
    expect(stay).toHaveAttribute("aria-checked", "true");
    expect(
      within(pane).getByText("只在本机比较输入框前后的变化，不保存、不上传"),
    ).toBeInTheDocument();
    expect(within(pane).getByText(/结果卡片保留到你关闭或下一次听写/)).toBeInTheDocument();
    await user.click(check);
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        insert_check: false,
      });
    });
    await user.click(stay);
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        insert_check: false,
        result_cards_stay: false,
      });
    });
    expect(within(pane).getByRole("switch", { name: "检查文字是否写入" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(within(pane).getByRole("switch", { name: "识别结果卡片常驻" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("Settings · 听写 · 写入后保留提示 (docs/dictation.md section 2)", () => {
  it("is off by default: the pill closes at once, and no time is offered", async () => {
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    const keep = within(pane).getByRole("switch", { name: "写入后保留提示" });
    expect(keep).toHaveAttribute("aria-checked", "false");
    expect(within(pane).getByText(/其他提示的时长不变/)).toBeInTheDocument();
    expect(within(pane).queryByRole("spinbutton", { name: "保留时长" })).toBeNull();
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(0);
  });

  it("switched on keeps the pill 1 s, takes 0.3–2 s in steps of 0.1 s, and switched off closes it at once again, the rest unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    const engines = () => backend.peek().settings.engines;
    await user.click(within(pane).getByRole("switch", { name: "写入后保留提示" }));
    await waitFor(() => {
      expect(engines()).toEqual({ ...defaultEngineSettings(), done_dwell_ms: 1000 });
    });
    const dwell = await within(pane).findByRole("spinbutton", { name: "保留时长" });
    expect(dwell).toHaveValue("1");
    expect(dwell).toHaveAttribute("data-testid", "dictation-done-dwell");
    expect(within(pane).getByText(/0\.3–2 秒/)).toBeInTheDocument();
    await user.click(within(pane).getByRole("button", { name: "增加 0.1 秒" }));
    await waitFor(() => {
      expect(engines().done_dwell_ms).toBe(1100);
    });
    await user.click(within(pane).getByRole("button", { name: "减少 0.1 秒" }));
    await user.click(within(pane).getByRole("button", { name: "减少 0.1 秒" }));
    await waitFor(() => {
      expect(engines().done_dwell_ms).toBe(900);
    });
    await user.clear(dwell);
    await user.type(dwell, "1.7{Enter}");
    await waitFor(() => {
      expect(engines().done_dwell_ms).toBe(1700);
    });
    // A typed time is held to the range.
    await user.clear(dwell);
    await user.type(dwell, "10{Enter}");
    await waitFor(() => {
      expect(engines().done_dwell_ms).toBe(2000);
    });
    expect(dwell).toHaveValue("2");
    await user.clear(dwell);
    await user.type(dwell, "0.1{Enter}");
    await waitFor(() => {
      expect(engines().done_dwell_ms).toBe(300);
    });
    expect(engines()).toEqual({ ...defaultEngineSettings(), done_dwell_ms: 300 });
    await user.click(within(pane).getByRole("switch", { name: "写入后保留提示" }));
    await waitFor(() => {
      expect(engines()).toEqual(defaultEngineSettings());
    });
    expect(within(pane).queryByRole("spinbutton", { name: "保留时长" })).toBeNull();
  });

  it("regression (PR #272 review): a saved dwell outside the range shows the time the notice stays", async () => {
    // A settings file edited by hand, or saved by an earlier version (up to 10 s), loads as it is,
    // and the core holds the number to 0.3–2 s. The page shows that time and leaves the number.
    const backend = new MockBackend({
      settings: { engines: { ...defaultEngineSettings(), done_dwell_ms: 20_000 } },
    });
    renderApp({ path: "/settings/dictation", backend });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    expect(within(pane).getByRole("switch", { name: "写入后保留提示" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const dwell = within(pane).getByRole("spinbutton", { name: "保留时长" });
    expect(dwell).toHaveValue("2");
    // At the top of the range + is marked unavailable and does nothing; it stays focusable
    // (NumberField).
    expect(within(pane).getByRole("button", { name: "增加 0.1 秒" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(20_000);
  });

  it("a saved number below 0.3 s shows 0.3 s, as the core keeps the pill", async () => {
    const backend = new MockBackend({
      settings: { engines: { ...defaultEngineSettings(), done_dwell_ms: 120 } },
    });
    renderApp({ path: "/settings/dictation", backend });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    expect(within(pane).getByRole("spinbutton", { name: "保留时长" })).toHaveValue("0.3");
  });
});

describe("Settings · 听写 · 自动跟踪输入框里的修改 (docs/dictation.md section 35.10)", () => {
  it("is off by default, marked 实验, says what it reads, and writes settings_patch_engines with the rest unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    const follow = within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" });
    expect(follow).toHaveAttribute("aria-checked", "false");
    expect(follow).toBeEnabled();
    const row = within(pane).getByTestId("follow-edits-row");
    expect(within(row).getByText("实验")).toBeInTheDocument();
    expect(row).toHaveTextContent("前后各至多 200 字");
    expect(within(row).queryByTestId("follow-edits-needs")).toBeNull();
    await user.click(follow);
    await waitFor(() => {
      expect(backend.peek().settings.engines).toEqual({
        ...defaultEngineSettings(),
        follow_edits: true,
      });
    });
    expect(within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("is greyed out with the reason while 检查文字是否写入 is off", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/dictation" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    await user.click(within(pane).getByRole("switch", { name: "检查文字是否写入" }));
    await waitFor(() => {
      expect(within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" })).toBeDisabled();
    });
    expect(within(pane).getByTestId("follow-edits-needs")).toHaveTextContent("检查文字是否写入");
    expect(backend.peek().settings.engines.follow_edits).toBe(false);
  });

  it("regression: switched on, it can still be switched off while 检查文字是否写入 is off", async () => {
    // Review of the branch (2026-11-27): greyed out while on, it could not be switched off, and
    // came back by itself once the check was on again.
    const user = userEvent.setup();
    const backend = new MockBackend({
      settings: { engines: { ...defaultEngineSettings(), follow_edits: true } },
    });
    renderApp({ path: "/settings/dictation", backend });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    await user.click(within(pane).getByRole("switch", { name: "检查文字是否写入" }));
    await waitFor(() => {
      expect(within(pane).getByTestId("follow-edits-needs")).toHaveTextContent("检查文字是否写入");
    });
    const follow = within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" });
    expect(follow).toBeEnabled();
    await user.click(follow);
    await waitFor(() => {
      expect(backend.peek().settings.engines.follow_edits).toBe(false);
    });
    expect(within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" })).toBeDisabled();
  });

  it("is greyed out with the reason while the history is off", async () => {
    const backend = new MockBackend({ settings: { history: { enabled: false, keep: 2000 } } });
    renderApp({ path: "/settings/dictation", backend });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const pane = within(dialog).getByTestId("speak-pane");
    expect(within(pane).getByRole("switch", { name: "自动跟踪输入框里的修改" })).toBeDisabled();
    expect(within(pane).getByTestId("follow-edits-needs")).toHaveTextContent("历史记录");
  });
});

describe("Settings · 录音 · 最长录音时长 (docs/dictation.md section 22)", () => {
  it("lists 1 minute to 2 hours, shows the saved length and writes settings_set_recording with the rest unchanged", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/recording" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    const menu = within(within(dialog).getByTestId("speak-pane")).getByRole("combobox", {
      name: "最长录音时长",
    });
    expect(
      within(menu)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["1 分钟", "2 分钟", "5 分钟", "10 分钟", "30 分钟", "1 小时", "2 小时"]);
    expect(menu).toHaveValue("10");
    await user.selectOptions(menu, "60");
    await waitFor(() => {
      expect(backend.peek().settings.recording).toEqual({
        source: "microphone",
        output_device: null,
        max_minutes: 60,
        echo_cancel: true,
        ready_sound: "off",
      });
    });
    expect(menu).toHaveValue("60");
  });
});

describe("Settings · 热键", () => {
  it("has the lone key first, then the shortcut, then how they record; no heading repeats another", async () => {
    renderApp({ path: "/settings/speak" });
    const part = await screen.findByTestId("part-keys");
    const rows = [...part.querySelectorAll<HTMLElement>("[data-setting]")].map(
      (row) => row.dataset.setting,
    );
    expect(rows.slice(0, 3)).toEqual(["solo_key", "hotkey", "activation"]);
    const headings = within(part)
      .getAllByRole("heading")
      .map((h) => h.textContent);
    expect(headings.slice(0, 4)).toEqual(["按键", "录音方式", "翻译", "AI 助手"]);
    expect(within(part).getByTestId("solo-key")).toHaveTextContent("与听写快捷键同时有效");
  });

  it("has the shortcut of a voice edit with the assistant's keys, and not among the other shortcuts", async () => {
    renderApp({ path: "/settings/speak" });
    const modes = await screen.findByTestId("modes");
    const rows = [...modes.querySelectorAll<HTMLElement>("[data-setting]")].map(
      (row) => row.dataset.setting,
    );
    expect(rows).toEqual([
      "translate_combo",
      "translate_hotkey",
      "translate_selection_combo",
      "translate_selection_hotkey",
      "translate_targets",
      "ask_combo",
      "ask_hotkey",
      "edit_hotkey",
      "recommended_keys",
    ]);
    const ask = within(modes).getByTestId("mode-ask").querySelector("summary");
    expect(ask).toHaveTextContent("语音提问");
    expect(ask).toHaveTextContent("回答显示在悬浮窗中");
    // How the two differ is in their help.
    expect(modes).toHaveTextContent("回答显示在悬浮窗中；要求修改选中的文字时，直接替换原文。");
    expect(modes).toHaveTextContent(
      "只修改选中的文字，不回答问题；AI 助手已包含此功能，可以不设置。",
    );
    const others = screen.getByTestId("keys-advanced");
    expect(within(others).queryByTestId("edit-hotkey-recorder")).toBeNull();
    expect(others.querySelector("[data-setting='edit_hotkey']")).toBeNull();
  });

  it("regression: recording a chord saves it through settings_set_hotkey and shows the shell's registration; single keys are refused; Esc cancels; defaults restore", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const recorder = await screen.findByTestId("hotkey-recorder");
    expect(recorder).toHaveAttribute("data-recording", "false");
    expect(screen.queryByTestId("sample-data-notice")).toBeNull();
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
    // The activation cards are real (docs/dictation.md §13): hold is the default, all three enabled.
    const modes = screen.getByRole("listbox", { name: "录音方式" });
    expect(within(modes).getByRole("option", { name: "按住说话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(modes).getAllByRole("option")).toHaveLength(3);
    expect(within(modes).queryByText(/尚未接入/)).toBeNull();
    expect(screen.getByTestId("hotkey-status")).toHaveTextContent("已生效");
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(recorder).toHaveAttribute("data-recording", "true");
    // While the recorder is open the shell has suspended the OS registration.
    await waitFor(() => {
      expect(backend.peek().hotkey.capturing).toBe(true);
    });
    // Modifier only → refused on release; the recorder closes and must be reopened.
    await user.keyboard("{Control>}{/Control}");
    expect(await screen.findByText(/只按了修饰键/)).toBeInTheDocument();
    expect(recorder).toHaveAttribute("data-recording", "false");
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    await user.keyboard("x");
    expect(await screen.findByText(/不允许单个按键作为快捷键/)).toBeInTheDocument();
    expect(backend.peek().settings.hotkey).toBe(DEFAULT_HOTKEY);
    // Physical keys and the peak set: Shift released first still records Ctrl+Shift+D.
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    await user.keyboard("{Control>}{Shift>}{d>}");
    expect(within(recorder).getByText("Shift")).toBeInTheDocument();
    await user.keyboard("{/Shift}{/d}{/Control}");
    expect(recorder).toHaveAttribute("data-recording", "false");
    await waitFor(() => {
      expect(backend.peek().hotkey.capturing).toBe(false);
    });
    // The chord went to the core (`settings.hotkey`) and the shell re-registered it.
    await waitFor(() => {
      expect(backend.peek().settings.hotkey).toBe("Ctrl+Shift+D");
    });
    expect(backend.peek().hotkey.registered).toBe("Ctrl+Shift+D");
    expect(screen.getByTestId("hotkey-status")).toHaveTextContent("已生效");
    expect(within(recorder).getByText("Ctrl")).toBeInTheDocument();
    expect(within(recorder).getByText("D")).toBeInTheDocument();
    expect(screen.queryByText(/已被另一个 X11 客户端占用/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    await user.keyboard("{Escape}");
    expect(recorder).toHaveAttribute("data-recording", "false");
    expect(backend.peek().settings.hotkey).toBe("Ctrl+Shift+D");
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(backend.peek().settings.hotkey).toBe(DEFAULT_HOTKEY);
    });
    expect(within(recorder).getByText("Space")).toBeInTheDocument();
    // The hint under the cards spells the saved chord.
    expect(screen.getByTestId("activation-hint")).toHaveTextContent(
      "按住 Ctrl Alt Space 说一句，松开即写入",
    );
  });

  it("regression: the activation cards write settings_set_activation with all three values; the threshold field appears only for 按住或按一下, the tail field always, both snap to the 50 ms grid and clamp to the core's cap; the hint and the home page's guide follow the mode", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    await screen.findByTestId("hotkey-recorder");
    const modes = screen.getByRole("listbox", { name: "录音方式" });
    expect(screen.queryByTestId("hold-threshold")).toBeNull();
    const extra = screen.getByTestId("extra-recording");
    expect(extra).toHaveValue(0);
    expect(screen.getByText("立即停止")).toBeInTheDocument();
    // hold → toggle: one command, the other two values untouched.
    await user.click(within(modes).getByRole("option", { name: "按一下开始，再按一下结束" }));
    await waitFor(() => {
      expect(backend.peek().settings.activation).toBe("toggle");
    });
    expect(backend.peek().settings.hold_threshold_ms).toBe(300);
    expect(backend.peek().settings.extra_recording_ms).toBe(0);
    expect(within(modes).getByRole("option", { name: "按一下开始，再按一下结束" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("activation-hint")).toHaveTextContent(
      "按一下 Ctrl Alt Space 开始，再按一下结束",
    );
    expect(screen.queryByTestId("hold-threshold")).toBeNull();
    // Re-selecting the current mode sends nothing.
    const writes = () => backend.log.filter((e) => e.type === "settings").length;
    const before = writes();
    await user.click(within(modes).getByRole("option", { name: "按一下开始，再按一下结束" }));
    expect(writes()).toBe(before);
    // hold_or_toggle shows the threshold; Enter commits a snapped value.
    await user.click(within(modes).getByRole("option", { name: "按住或按一下" }));
    await waitFor(() => {
      expect(backend.peek().settings.activation).toBe("hold_or_toggle");
    });
    const threshold = screen.getByTestId("hold-threshold");
    expect(threshold).toHaveValue(300);
    expect(threshold).toHaveAttribute("min", "50");
    expect(threshold).toHaveAttribute("max", String(MAX_ACTIVATION_MS));
    expect(threshold).toHaveAttribute("step", "50");
    await user.clear(threshold);
    await user.type(threshold, "470{Enter}");
    await waitFor(() => {
      expect(backend.peek().settings.hold_threshold_ms).toBe(450);
    });
    expect(threshold).toHaveValue(450);
    expect(backend.peek().settings.activation).toBe("hold_or_toggle");
    // Above the cap the UI clamps before the core ever sees it: no error event.
    await user.clear(threshold);
    await user.type(threshold, "99999");
    await user.tab();
    await waitFor(() => {
      expect(backend.peek().settings.hold_threshold_ms).toBe(MAX_ACTIVATION_MS);
    });
    expect(backend.log.filter((e) => e.type === "error")).toHaveLength(0);
    // The tail field: blur commits, 0 reads 立即停止, a value hides it.
    await user.clear(extra);
    await user.type(extra, "180");
    await user.tab();
    await waitFor(() => {
      expect(backend.peek().settings.extra_recording_ms).toBe(200);
    });
    expect(screen.queryByText("立即停止")).toBeNull();
    // Garbage keeps the value; nothing is written.
    const settingsWrites = writes();
    await user.clear(extra);
    await user.type(extra, "-");
    await user.tab();
    expect(extra).toHaveValue(200);
    expect(writes()).toBe(settingsWrites);
    expect(screen.getByTestId("activation-hint")).toHaveTextContent(
      "按住 Ctrl Alt Space 说话，短按锁定",
    );
    // The home page's title and the line under it follow the mode (the dialog floats over home).
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("heading", { level: 2, name: /^按住.+Space ?说话$/ }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("home-phase")).toHaveTextContent(
      "松开即结束；短按可锁定录音，再按一下结束。文字会写到光标所在的位置。",
    );
    // Pure helper: snap, clamp, fall back.
    expect(clampActivationMs("470", HOLD_THRESHOLD_RANGE, 300)).toBe(450);
    expect(clampActivationMs("10", HOLD_THRESHOLD_RANGE, 300)).toBe(50);
    expect(clampActivationMs("0", EXTRA_RECORDING_RANGE, 100)).toBe(0);
    expect(clampActivationMs("99999", EXTRA_RECORDING_RANGE, 100)).toBe(MAX_ACTIVATION_MS);
    expect(clampActivationMs("abc", EXTRA_RECORDING_RANGE, 100)).toBe(100);
    expect(clampActivationMs("", EXTRA_RECORDING_RANGE, 100)).toBe(100);
    expect(clampActivationMs("125", EXTRA_RECORDING_RANGE, 0)).toBe(150);
  });

  it("regression: a Windows identity never shows the linux_x11 fixture as its backend; the readout is the shell's own report", async () => {
    renderApp({ path: "/settings/hotkey" });
    await screen.findByTestId("hotkey-recorder");
    const readout = screen.getByTestId("hotkey-backend");
    expect(readout).toHaveTextContent("Windows");
    expect(readout).toHaveTextContent(MOCK_HOTKEY_BACKEND);
    expect(readout).not.toHaveTextContent("linux_x11");
    expect(readout).not.toHaveTextContent("X11");
    expect(screen.queryByText("X11 · XGrabKey")).toBeNull();
    // Regression (public release, 2026-09-27): no fixture capability matrix — only what the shell
    // reports about the backend in use.
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.body.textContent).not.toMatch(/windows_ll_hook|macos_event_tap|单独按住修饰键/);
  });

  it("regression: the hotkey pane says what the hotkey can do in this session where it does not reach every window, and on pure Wayland gives the shortcut command instead", async () => {
    const user = userEvent.setup();
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
      configurable: true,
    });
    const { backend } = renderApp({ path: "/settings/hotkey" });
    await screen.findByTestId("hotkey-recorder");
    // Windows, macOS and X11: the shortcuts work everywhere. The section told Windows users to bind
    // a command 「在系统或合成器的快捷键设置里」 all the same.
    expect(screen.queryByTestId("hotkey-capabilities")).toBeNull();
    const working = backend.peek().hotkey.capabilities;
    if (working === undefined) throw new Error("no capabilities");
    // XWayland: only while an X11 window has the focus.
    act(() => {
      backend.publish({
        type: "hotkey",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Linux · XWayland",
        capabilities: { ...working, everywhere: false },
      });
    });
    const caps = await screen.findByTestId("hotkey-capabilities");
    expect(within(caps).getByTestId("capability-global")).toHaveTextContent("可用");
    expect(within(caps).getByTestId("capability-hold")).toHaveTextContent("支持");
    act(() => {
      backend.publish({
        type: "hotkey",
        error: "Ctrl+Alt+Space 未能生效：纯 Wayland 会话不允许应用设置全局快捷键",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Linux · Wayland",
        capabilities: {
          global: false,
          everywhere: false,
          hold: false,
          toggle_command: "/usr/bin/voltip-desktop --toggle",
          edit_toggle_command: "/usr/bin/voltip-desktop --edit-toggle",
          home_toggle_command: "/usr/bin/voltip-desktop --home-toggle",
          translate_toggle_command: "/usr/bin/voltip-desktop --translate-toggle",
          ask_toggle_command: "/usr/bin/voltip-desktop --ask-toggle",
          translate_selection_command: "/usr/bin/voltip-desktop --translate-selection",
          solo_keys: [],
          solo_combos: [],
          altgr: false,
        },
      });
    });
    await waitFor(() => {
      expect(within(caps).getByTestId("capability-global")).toHaveTextContent(
        "当前会话不允许应用设置全局快捷键",
      );
    });
    // No input hook on pure Wayland: the single-key row says so, names what works there (no key
    // combination does either) and offers nothing.
    const solo = screen.getByTestId("solo-key");
    expect(solo).toHaveTextContent("纯 Wayland 会话不支持单键触发");
    expect(solo).toHaveTextContent("请在系统设置中为 Voltip 的命令绑定快捷键");
    expect(within(solo).getByRole("combobox", { name: "单键触发的按键" })).toBeDisabled();
    expect(within(caps).getByTestId("capability-hold")).toHaveTextContent("不支持");
    expect(within(caps).getByTestId("capability-command")).toHaveTextContent(
      "/usr/bin/voltip-desktop --toggle",
    );
    await user.click(within(caps).getByRole("button", { name: "复制听写命令" }));
    await user.click(within(caps).getByRole("button", { name: "复制语音编辑命令" }));
    // docs/dictation.md §36: the home key's command, for a compositor shortcut too.
    await user.click(within(caps).getByRole("button", { name: "复制家居命令" }));
    // §39.4: with no second key and no chord here, the commands are how a translation or a
    // question starts.
    await user.click(within(caps).getByRole("button", { name: "复制翻译命令" }));
    await user.click(within(caps).getByRole("button", { name: "复制 AI 助手命令" }));
    expect(copied).toEqual([
      "/usr/bin/voltip-desktop --toggle",
      "/usr/bin/voltip-desktop --edit-toggle",
      "/usr/bin/voltip-desktop --home-toggle",
      "/usr/bin/voltip-desktop --translate-toggle",
      "/usr/bin/voltip-desktop --ask-toggle",
    ]);
    // Still no fixture matrix: rows about this session only.
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("names each lone key for its platform and says what to know before using it", () => {
    const { t } = zhT;
    expect(soloKeyLabel("right_meta", "macos", t)).toBe("右 Command");
    expect(soloKeyLabel("right_meta", "windows", t)).toBe("右 Win");
    expect(soloKeyLabel("right_meta", "linux", t)).toBe("右 Super");
    expect(soloKeyLabel("right_alt", "macos", t)).toBe("右 Option");
    expect(soloKeyLabel("fn", "macos", t)).toBe("Fn（🌐）");
    expect(soloKeyLabel("right_ctrl", "windows", createTranslator("en").t)).toBe("Right Ctrl");
    expect(soloKeyNotes(null, "windows", true, t)).toEqual([]);
    expect(soloKeyNotes("right_ctrl", "windows", true, t)).toEqual([]);
    expect(soloKeyNotes("right_alt", "windows", true, t).join()).toContain("AltGr");
    expect(soloKeyNotes("right_alt", "macos", true, t).join()).not.toContain("AltGr");
    expect(soloKeyNotes("fn", "macos", true, t).join()).toContain("不执行任何操作");
    expect(soloKeyNotes("mouse_forward", "linux", false, t).join()).toContain("XWayland");
  });

  it("regression: section 13.1 the single-key trigger saves through settings_set_solo_key and shows what the shell watches, presses and refuses", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const row = await screen.findByTestId("solo-key");
    const select = within(row).getByRole("combobox", { name: "单键触发的按键" });
    expect(select).toHaveValue("off");
    // The session's keys, named for the platform (the mock is a Windows session: no Fn).
    const labels = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(labels).toEqual([
      "关闭",
      "右 Ctrl",
      "右 Alt",
      "右 Shift",
      "右 Win",
      "鼠标中键",
      "鼠标侧键 · 后退",
      "鼠标侧键 · 前进",
    ]);
    await user.selectOptions(select, "mouse_back");
    await waitFor(() => {
      expect(backend.peek().settings.solo_key).toBe("mouse_back");
    });
    expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("已生效");
    expect(within(row).getByTestId("solo-key-notes")).toHaveTextContent("由 Voltip 独占");
    // The shell reports the key held down on its own.
    act(() => {
      backend.publish({ type: "hotkey", ...backend.peek().hotkey, solo_pressed: true });
    });
    expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("按下中");
    // A key the hook could not watch: the shell's reason, as an alert.
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        solo_registered: undefined,
        solo_pressed: false,
        solo_error: "鼠标后退键 无法单独触发：另一个程序已经占用了这个鼠标键",
      });
    });
    expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("未生效");
    expect(within(row).getByRole("alert")).toHaveTextContent("另一个程序已经占用了这个鼠标键");
    await user.selectOptions(select, "off");
    await waitFor(() => {
      expect(backend.peek().settings.solo_key).toBeNull();
    });
    expect(within(row).queryByTestId("solo-key-status")).toBeNull();
  });

  it("regression: section 29 a lone-key hook the system took away says it is coming back, then when it came back", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const row = await screen.findByTestId("solo-key");
    await user.selectOptions(
      within(row).getByRole("combobox", { name: "单键触发的按键" }),
      "right_ctrl",
    );
    await waitFor(() => {
      expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("已生效");
    });
    expect(within(row).queryByTestId("solo-key-recovered")).toBeNull();
    // Gone: why, in the interface's words, as an alert.
    act(() => {
      backend.simulateSoloHook("hook");
    });
    expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("未生效");
    expect(within(row).getByRole("alert")).toHaveTextContent(
      "右 Ctrl 暂时无法单独触发：系统移除了输入钩子，Voltip 正在重新安装",
    );
    expect(within(row).queryByTestId("solo-key-recovered")).toBeNull();
    // Back: no alert, and when it came back.
    const at = new Date(2026, 9, 30, 14, 5).getTime();
    act(() => {
      backend.simulateSoloHook(null, at);
    });
    expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("已生效");
    expect(within(row).queryByRole("alert")).toBeNull();
    const when = formatDateTime("zh-CN", at, { dateStyle: "medium", timeStyle: "short" });
    expect(within(row).getByTestId("solo-key-recovered")).toHaveTextContent(
      `已自动恢复（${when}）`,
    );
  });

  it("regression: section 29 an English interface says in English why the lone key's hook is gone, naming the key", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey", systemLanguage: "en-US" });
    const row = await screen.findByTestId("solo-key");
    await user.selectOptions(
      within(row).getByRole("combobox", { name: "Single-key trigger" }),
      "right_ctrl",
    );
    await waitFor(() => {
      expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("Active");
    });
    const said = {
      hook: "Right Ctrl can't start a recording on its own right now: the system removed the input hook, and Voltip is putting it back.",
      accessibility:
        "Right Ctrl can't start a recording on its own: allow Voltip again in System Settings › Privacy & Security › Accessibility. It works again by itself once allowed.",
      display:
        "Right Ctrl can't start a recording on its own right now: the connection to the X server was lost, and Voltip is reconnecting.",
    } as const;
    for (const loss of SOLO_LOSSES) {
      act(() => {
        backend.simulateSoloHook(loss);
      });
      expect(within(row).getByTestId("solo-key-status")).toHaveTextContent("Not active");
      expect(within(row).getByRole("alert")).toHaveTextContent(said[loss]);
    }
    act(() => {
      backend.simulateSoloHook(null);
    });
    expect(within(row).queryByRole("alert")).toBeNull();
    expect(within(row).getByTestId("solo-key-recovered")).toHaveTextContent(
      "Recovered automatically",
    );
  });

  it("regression: the conflict banner comes from the shell's registration error and its action starts recording", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    await screen.findByTestId("hotkey-recorder");
    expect(screen.queryByRole("button", { name: "更换快捷键" })).toBeNull();
    act(() => {
      backend.publish({
        type: "hotkey",
        error: "Ctrl+Alt+Space 注册失败：HotKey already registered",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(await screen.findByText(/HotKey already registered/)).toBeInTheDocument();
    expect(screen.getByTestId("hotkey-status")).toHaveTextContent("未能生效");
    expect(screen.getByTestId("hotkey-backend")).toHaveTextContent("未生效");
    await user.click(screen.getByRole("button", { name: "更换快捷键" }));
    expect(screen.getByTestId("hotkey-recorder")).toHaveAttribute("data-recording", "true");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true }));
    });
    expect(screen.getByTestId("hotkey-recorder")).toHaveAttribute("data-recording", "true");
    // A successful re-registration clears the banner.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: DEFAULT_HOTKEY,
        pressed: true,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "更换快捷键" })).toBeNull();
    });
    expect(screen.getByTestId("hotkey-backend")).toHaveTextContent("已生效 · 按下中");
  });

  it("regression: the voice-edit chord has its own recorder that saves through settings_set_edit_hotkey and never runs alongside the dictation recorder and turns off and on and refuses the dictation chord and shows the shell registration (section 19)", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    await openMode(user, "edit");
    const edit = await screen.findByTestId("edit-hotkey-recorder");
    const dictation = screen.getByTestId("hotkey-recorder");
    expect(screen.getByText("语音编辑快捷键")).toBeInTheDocument();
    expect(screen.getByText(/^只修改选中的文字，不回答问题/)).toBeInTheDocument();
    expect(within(edit).getByText("E")).toBeInTheDocument();
    expect(screen.getByTestId("edit-hotkey-status")).toHaveTextContent("已生效");
    // The built-in refine key is there: no warning.
    expect(screen.queryByText(/需要 AI 服务/)).toBeNull();
    // Recording the edit chord closes the dictation recorder (one recorder at a time).
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(dictation).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "重新录制 · 语音编辑" }));
    expect(dictation).toHaveAttribute("data-recording", "false");
    expect(edit).toHaveAttribute("data-recording", "true");
    await waitFor(() => {
      expect(backend.peek().hotkey.capturing).toBe(true);
    });
    await user.keyboard("{Control>}{Alt>}{Shift>}{e>}");
    await user.keyboard("{/e}{/Shift}{/Alt}{/Control}");
    expect(edit).toHaveAttribute("data-recording", "false");
    await waitFor(() => {
      expect(backend.peek().settings.edit_hotkey).toBe("Ctrl+Alt+Shift+E");
    });
    expect(backend.peek().settings.hotkey).toBe(DEFAULT_HOTKEY);
    expect(backend.peek().hotkey).toMatchObject({
      capturing: false,
      edit_registered: "Ctrl+Alt+Shift+E",
    });
    expect(within(edit).getByText("Shift")).toBeInTheDocument();
    // The dictation chord is refused with the core's reason; the edit chord stays.
    await user.click(screen.getByRole("button", { name: "重新录制 · 语音编辑" }));
    await user.keyboard("{Control>}{Alt>}{ >}{/ }{/Alt}{/Control}");
    await waitFor(() => {
      expect(
        backend.log.some((e) => e.type === "error" && e.message.includes("已用作听写快捷键")),
      ).toBe(true);
    });
    expect(backend.peek().settings.edit_hotkey).toBe("Ctrl+Alt+Shift+E");
    // Off, and on again with the default chord.
    await user.click(screen.getByRole("button", { name: "关闭 · 语音编辑" }));
    await waitFor(() => {
      expect(backend.peek().settings.edit_hotkey).toBeNull();
    });
    expect(screen.getByTestId("edit-hotkey-status")).toHaveTextContent("已关闭");
    expect(backend.peek().hotkey.edit_registered).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "启用 · 语音编辑" }));
    await waitFor(() => {
      expect(backend.peek().settings.edit_hotkey).toBe("Ctrl+Alt+E");
    });
    expect(screen.getByTestId("edit-hotkey-status")).toHaveTextContent("已生效");
    // The shell could not register it: the row says so and the banner offers a new chord.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: DEFAULT_HOTKEY,
        edit_error: "Ctrl+Alt+E 注册失败：HotKey already registered",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(await screen.findByText(/Ctrl\+Alt\+E 注册失败/)).toBeInTheDocument();
    expect(screen.getByTestId("edit-hotkey-status")).toHaveTextContent("未能生效");
    expect(screen.getByTestId("hotkey-status")).toHaveTextContent("已生效");
    await user.click(screen.getByRole("button", { name: "更换快捷键" }));
    expect(edit).toHaveAttribute("data-recording", "true");
    expect(dictation).toHaveAttribute("data-recording", "false");
    await user.keyboard("{Escape}");
    expect(edit).toHaveAttribute("data-recording", "false");
  });

  it("docs/dictation.md section 28: 复制上一条结果 has its own recorder, none by default, and refuses the other two chords", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const copyLast = await screen.findByTestId("copy-last-hotkey-recorder");
    const dictation = screen.getByTestId("hotkey-recorder");
    expect(screen.getByText("复制上一条结果")).toBeInTheDocument();
    expect(screen.getByText(/把最近一次结果放到剪贴板/)).toBeInTheDocument();
    expect(screen.getByTestId("copy-last-hotkey-status")).toHaveTextContent("未设置");
    expect(screen.queryByRole("button", { name: "清除 · 复制上一条结果" })).toBeNull();
    // One recorder at a time.
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(dictation).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "录制 · 复制上一条结果" }));
    expect(dictation).toHaveAttribute("data-recording", "false");
    expect(copyLast).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Control>}{Shift>}{v>}");
    await user.keyboard("{/v}{/Shift}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings.copy_last_hotkey).toBe("Ctrl+Shift+V");
    });
    expect(backend.peek().hotkey.copy_last_registered).toBe("Ctrl+Shift+V");
    expect(screen.getByTestId("copy-last-hotkey-status")).toHaveTextContent("已生效");
    expect(within(copyLast).getByText("V")).toBeInTheDocument();
    // The dictation chord is refused with the core's reason; the chord stays.
    await user.click(screen.getByRole("button", { name: "重新录制 · 复制上一条结果" }));
    await user.keyboard("{Control>}{Alt>}{ >}{/ }{/Alt}{/Control}");
    await waitFor(() => {
      expect(
        backend.log.some(
          (e) =>
            e.type === "error" && e.message === "copy_last_hotkey: Ctrl+Alt+Space 已用作听写快捷键",
        ),
      ).toBe(true);
    });
    expect(backend.peek().settings.copy_last_hotkey).toBe("Ctrl+Shift+V");
    // The shell could not register it: the row says so and the banner offers a new chord.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: DEFAULT_HOTKEY,
        copy_last_error: "Ctrl+Shift+V 注册失败：HotKey already registered",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(await screen.findByText(/Ctrl\+Shift\+V 注册失败/)).toBeInTheDocument();
    expect(screen.getByTestId("copy-last-hotkey-status")).toHaveTextContent("未能生效");
    await user.click(screen.getByRole("button", { name: "更换快捷键" }));
    expect(copyLast).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Escape}");
    expect(copyLast).toHaveAttribute("data-recording", "false");
    // Cleared: none again.
    await user.click(screen.getByRole("button", { name: "清除 · 复制上一条结果" }));
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("copy_last_hotkey");
    });
    expect(screen.getByTestId("copy-last-hotkey-status")).toHaveTextContent("未设置");
  });

  it("docs/dictation.md section 35: 从选中文字学习 has its own recorder, none by default, and refuses the other three chords", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const learn = await screen.findByTestId("learn-hotkey-recorder");
    const copyLast = screen.getByTestId("copy-last-hotkey-recorder");
    expect(screen.getByText("从选中文字学习")).toBeInTheDocument();
    // docs/dictation.md §35 (2026-11-25): the caret left in the change is enough.
    expect(screen.getByText(/光标留在原处或选中改好的文字/)).toBeInTheDocument();
    expect(screen.getByTestId("learn-hotkey-status")).toHaveTextContent("未设置");
    expect(screen.queryByRole("button", { name: "清除 · 从选中文字学习" })).toBeNull();
    // One recorder at a time.
    await user.click(screen.getByRole("button", { name: "录制 · 复制上一条结果" }));
    expect(copyLast).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "录制 · 从选中文字学习" }));
    expect(copyLast).toHaveAttribute("data-recording", "false");
    expect(learn).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Control>}{Alt>}{l>}");
    await user.keyboard("{/l}{/Alt}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings.learn_hotkey).toBe("Ctrl+Alt+L");
    });
    expect(screen.getByTestId("learn-hotkey-status")).toHaveTextContent("已生效");
    // The voice edit's chord is refused with the core's reason; the chord stays.
    await user.click(screen.getByRole("button", { name: "重新录制 · 从选中文字学习" }));
    await user.keyboard("{Control>}{Alt>}{e>}{/e}{/Alt}{/Control}");
    await waitFor(() => {
      expect(
        backend.log.some(
          (e) =>
            e.type === "error" &&
            e.message === "learn_hotkey: Ctrl+Alt+E 已用作「语音编辑」的快捷键",
        ),
      ).toBe(true);
    });
    expect(backend.peek().settings.learn_hotkey).toBe("Ctrl+Alt+L");
    // The shell could not register it: the row says so and the banner offers a new chord.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: DEFAULT_HOTKEY,
        learn_error: "Ctrl+Alt+L 与另一个快捷键相同，未生效",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(await screen.findByText("Ctrl+Alt+L 与另一个快捷键相同，未生效")).toBeInTheDocument();
    expect(screen.getByTestId("learn-hotkey-status")).toHaveTextContent("未能生效");
    await user.click(screen.getByRole("button", { name: "更换快捷键" }));
    expect(learn).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "清除 · 从选中文字学习" }));
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("learn_hotkey");
    });
    expect(screen.getByTestId("learn-hotkey-status")).toHaveTextContent("未设置");
  });

  it("docs/dictation.md section 36: 家居 has its own recorder, none by default, refuses the other four chords and says it needs a Home Assistant", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const home = await screen.findByTestId("home-hotkey-recorder");
    const learn = screen.getByTestId("learn-hotkey-recorder");
    // The shortcuts of the other actions are under 更多选项.
    await user.click(screen.getByTestId("keys-advanced").querySelector("summary") as HTMLElement);
    expect(screen.getByText(/说一句话控制 Home Assistant/)).toBeVisible();
    expect(screen.getByTestId("home-hotkey-status")).toHaveTextContent("未设置");
    // No Home Assistant set up yet: the row says where to set one up.
    expect(
      screen.getByText("需要先在「设置 › 连接」的「智能家居」中填写 Home Assistant 的地址和令牌"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清除 · 家居" })).toBeNull();
    // One recorder at a time, both ways.
    await user.click(screen.getByRole("button", { name: "录制 · 从选中文字学习" }));
    expect(learn).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "录制 · 家居" }));
    expect(learn).toHaveAttribute("data-recording", "false");
    expect(home).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Control>}{Alt>}{h>}");
    await user.keyboard("{/h}{/Alt}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings.home_hotkey).toBe("Ctrl+Alt+H");
    });
    expect(screen.getByTestId("home-hotkey-status")).toHaveTextContent("已生效");
    await user.click(screen.getByRole("button", { name: "重新录制 · 家居" }));
    expect(home).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "重新录制" }));
    expect(home).toHaveAttribute("data-recording", "false");
    await user.keyboard("{Escape}");
    // The dictation chord is refused with the core's reason; the chord stays.
    await user.click(screen.getByRole("button", { name: "重新录制 · 家居" }));
    await user.keyboard("{Control>}{Alt>}{ >}{/ }{/Alt}{/Control}");
    await waitFor(() => {
      expect(
        backend.log.some(
          (e) => e.type === "error" && e.message === "home_hotkey: Ctrl+Alt+Space 已用作听写快捷键",
        ),
      ).toBe(true);
    });
    expect(backend.peek().settings.home_hotkey).toBe("Ctrl+Alt+H");
    // The shell could not register it: the row says so and the banner offers a new chord.
    act(() => {
      backend.publish({
        type: "hotkey",
        registered: DEFAULT_HOTKEY,
        home_error: "Ctrl+Alt+H 与另一个快捷键相同，未生效",
        pressed: false,
        capturing: false,
        backend: "global-shortcut · Windows · RegisterHotKey",
      });
    });
    expect(await screen.findByText("Ctrl+Alt+H 与另一个快捷键相同，未生效")).toBeInTheDocument();
    expect(screen.getByTestId("home-hotkey-status")).toHaveTextContent("未能生效");
    await user.click(screen.getByRole("button", { name: "更换快捷键" }));
    expect(home).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "清除 · 家居" }));
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("home_hotkey");
    });
    expect(screen.getByTestId("home-hotkey-status")).toHaveTextContent("未设置");
  });

  it("docs/dictation.md section 36: with Home Assistant set up the home row needs nothing more, and its chord shows as registered", async () => {
    const backend = new MockBackend({
      settings: { home: { url: "http://192.168.1.20:8123" }, home_hotkey: "Ctrl+Alt+H" },
      home: { tokenSaved: true },
    });
    renderApp({ path: "/settings/hotkey", backend });
    await screen.findByTestId("home-hotkey-recorder");
    expect(screen.getByTestId("home-hotkey-status")).toHaveTextContent("已生效");
    expect(screen.queryByText(/需要先在「设置 › 连接」的「智能家居」中填写/)).toBeNull();
    // The session's command for the home key, next to the other two, where the shortcuts do not reach
    // every window.
    const { capabilities, ...status } = backend.peek().hotkey;
    if (capabilities === undefined) throw new Error("no capabilities");
    act(() => {
      backend.publish({
        type: "hotkey",
        ...status,
        capabilities: { ...capabilities, everywhere: false },
      });
    });
    expect(await screen.findByTestId("capability-command")).toHaveTextContent(
      "voltip-desktop --home-toggle",
    );
  });

  it("docs/dictation.md section 39.4: the second keys are saved with the other keys unchanged, and say why they do not work", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/hotkey",
      backend: new MockBackend({
        settings: { solo_key: "right_alt", ask_hotkey: "Ctrl+Alt+Q" },
      }),
    });
    await openMode(user, "translate");
    await openMode(user, "ask");
    const translate = await screen.findByRole("combobox", { name: "语音翻译的第二键" });
    const ask = screen.getByRole("combobox", { name: "AI 助手的第二键" });
    expect(translate).toHaveValue("off");
    expect(within(translate).getAllByRole("option")[0]).toHaveTextContent("关闭");
    await user.selectOptions(translate, "右 Shift");
    await user.selectOptions(ask, "空格");
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        translate_combo: "right_shift",
        ask_combo: "space",
        ask_hotkey: "Ctrl+Alt+Q",
      });
    });
    // One key cannot be both: the core says no and nothing changes.
    await user.selectOptions(ask, "右 Shift");
    await waitFor(() => {
      expect(backend.log.some((e) => e.type === "error")).toBe(true);
    });
    expect(backend.peek().settings.ask_combo).toBe("space");
    // The shell says why the keys do nothing; a session without second keys offers none, and the
    // ones set stay visible.
    act(() => {
      const { hotkey } = backend.peek();
      if (hotkey.capabilities === undefined) throw new Error("the mock reports capabilities");
      backend.publish({
        type: "hotkey",
        ...hotkey,
        capabilities: { ...hotkey.capabilities, solo_combos: [] },
        combos_error: "主键没有生效",
      });
    });
    const modes = within(screen.getByTestId("modes"));
    expect((await modes.findAllByRole("alert")).map((e) => e.textContent)).toEqual([
      "主键没有生效",
      "主键没有生效",
    ]);
    expect(translate).toHaveDisplayValue("右 Shift");
    await user.selectOptions(translate, "关闭");
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("translate_combo");
    });
  });

  it("docs/dictation.md section 39.4: 翻译 and AI 助手 have recorders of their own, saved with their second keys", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/hotkey",
      backend: new MockBackend({ settings: { solo_key: "right_alt", ask_combo: "space" } }),
    });
    await openMode(user, "translate");
    await openMode(user, "ask");
    const translate = await screen.findByTestId("translate-hotkey-recorder");
    const ask = screen.getByTestId("ask-hotkey-recorder");
    expect(screen.getByTestId("translate-hotkey-status")).toHaveTextContent("未设置");
    // One recorder at a time.
    await user.click(screen.getByRole("button", { name: "录制 · 语音翻译" }));
    expect(translate).toHaveAttribute("data-recording", "true");
    await user.click(screen.getByRole("button", { name: "录制 · AI 助手" }));
    expect(translate).toHaveAttribute("data-recording", "false");
    expect(ask).toHaveAttribute("data-recording", "true");
    await user.keyboard("{Control>}{Alt>}{q>}{/q}{/Alt}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        ask_hotkey: "Ctrl+Alt+Q",
        ask_combo: "space",
      });
    });
    expect(screen.getByTestId("ask-hotkey-status")).toHaveTextContent("已生效");
    await user.click(screen.getByRole("button", { name: "录制 · 语音翻译" }));
    await user.keyboard("{Control>}{Alt>}{y>}{/y}{/Alt}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        translate_hotkey: "Ctrl+Alt+Y",
        ask_hotkey: "Ctrl+Alt+Q",
      });
    });
    await user.click(screen.getByRole("button", { name: "清除 · AI 助手" }));
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("ask_hotkey");
    });
    expect(backend.peek().settings.translate_hotkey).toBe("Ctrl+Alt+Y");
  });

  it("docs/dictation.md section 39.11: 翻译选中文字 has a second key and a recorder of its own, and names the command for a session without shortcuts", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/hotkey",
      backend: new MockBackend({ settings: { solo_key: "right_alt", ask_combo: "slash" } }),
    });
    await openMode(user, "translate-selection");
    const combo = await screen.findByRole("combobox", { name: "翻译选中文字的第二键" });
    expect(combo).toHaveValue("off");
    await user.selectOptions(combo, "句号");
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        translate_selection_combo: "period",
        ask_combo: "slash",
      });
    });
    // The assistant's key is taken.
    await user.selectOptions(combo, "/");
    await waitFor(() => {
      expect(backend.log.some((e) => e.type === "error")).toBe(true);
    });
    expect(backend.peek().settings.translate_selection_combo).toBe("period");
    await user.click(screen.getByRole("button", { name: "录制 · 翻译选中文字" }));
    await user.keyboard("{Control>}{Alt>}{u>}{/u}{/Alt}{/Control}");
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({
        translate_selection_hotkey: "Ctrl+Alt+U",
        translate_selection_combo: "period",
      });
    });
    expect(screen.getByTestId("translate-selection-hotkey-status")).toHaveTextContent("已生效");
    await user.click(screen.getByRole("button", { name: "清除 · 翻译选中文字" }));
    await waitFor(() => {
      expect(backend.peek().settings).not.toHaveProperty("translate_selection_hotkey");
    });
    expect(backend.peek().settings.translate_selection_combo).toBe("period");
  });

  // Windows 0.4.0, 2026-12-26 15:12:36. The user saw 未设置 next to 录制, even after
  // right Alt + period was saved. Both ways of starting the same action must stay visible.
  it("regression: the recorder shows the second key beside an independent shortcut and after clearing just that shortcut", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      settings: {
        solo_key: "right_alt",
        activation: "toggle",
        translate_selection_combo: "period",
        translate_selection_hotkey: "Ctrl+Alt+U",
        translate_combo: "right_shift",
        ask_combo: "slash",
      },
    });
    renderApp({ path: "/settings/hotkey", backend });
    const summary = await openMode(user, "translate-selection");
    const row = await screen.findByTestId("translate-selection-hotkey-recorder");
    expect(screen.getByTestId("solo-key-notes")).toHaveTextContent("松开 右 Alt 才开始听写");
    const caps = () => [...summary.querySelectorAll("kbd")].map((key) => key.textContent);
    expect(caps()).toEqual(["右 Alt", "句号", "Ctrl", "Alt", "U"]);
    expect(screen.getByTestId("mode-ask").querySelector("summary")).toHaveTextContent("右 Alt+/");
    expect(screen.getByTestId("mode-translate").querySelector("summary")).toHaveTextContent(
      "右 Alt+右 Shift",
    );
    await user.click(within(row).getByRole("button", { name: "清除 · 翻译选中文字" }));
    await waitFor(() => {
      expect(caps()).toEqual(["右 Alt", "句号"]);
    });
    expect(summary).not.toHaveTextContent("未设置");
    expect(summary).toHaveTextContent("已生效");
    const { hotkey } = backend.peek();
    act(() => {
      backend.publish({ type: "hotkey", ...hotkey, combos_error: "主键没有生效" });
    });
    expect(summary).toHaveTextContent("未能生效");
    expect(summary).not.toHaveTextContent("已生效");
    act(() => {
      backend.publish({ type: "hotkey", ...hotkey, solo_registered: undefined });
    });
    expect(summary).toHaveTextContent("等待生效");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "翻译选中文字的第二键" }),
      "关闭",
    );
    await waitFor(() => {
      expect(summary).toHaveTextContent("未设置");
    });
  });

  // A resolved invoke only means SetModeKeys was enqueued. The core can still refuse it.
  it("regression: recording waits for the saved settings before claiming a second key", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ settings: { solo_key: "right_alt" } });
    renderApp({ path: "/settings/hotkey", backend });
    const summary = await openMode(user, "translate-selection");
    const row = await screen.findByTestId("translate-selection-hotkey-recorder");
    await user.click(within(row).getByRole("button", { name: "录制 · 翻译选中文字" }));
    await waitFor(() => {
      expect(backend.peek().hotkey.capturing).toBe(true);
    });
    const invoke = vi.spyOn(backend, "invoke").mockResolvedValueOnce(undefined);
    await act(async () => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        captured: { kind: "solo_combo", key: "right_alt", combo: "period" },
      });
    });
    expect(invoke).toHaveBeenCalledWith(
      "settings_set_mode_keys",
      expect.objectContaining({ translateSelectionCombo: "period" }),
    );
    expect(screen.queryByText(/已设为第二键/)).toBeNull();
    expect(row).toHaveTextContent("未设置");
    act(() => {
      backend.publish({ type: "error", message: "SetModeKeys" });
    });
    await user.selectOptions(
      screen.getByRole("combobox", { name: "翻译选中文字的第二键" }),
      "句号",
    );
    await waitFor(() => {
      expect(summary).toHaveTextContent("右 Alt+句号");
    });
    expect(screen.queryByText(/已设为第二键/)).toBeNull();
  });

  it("regression: the dictation key with a second key, recorded as a shortcut, becomes the second key", async () => {
    // What the shell tells the page of the right Alt and the period (docs/dictation.md §39.9): the
    // period itself stays with its hook, so the page hears the Alt alone.
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/settings/hotkey",
      backend: new MockBackend({ settings: { solo_key: "right_alt", ask_combo: "slash" } }),
    });
    const record = async (name: string, combo: SoloCombo) => {
      await user.click(screen.getByRole("button", { name }));
      await waitFor(() => {
        expect(backend.peek().hotkey.capturing).toBe(true);
      });
      const recording = { ...backend.peek().hotkey, capture_hook: true };
      act(() => {
        backend.publish({ type: "hotkey", ...recording });
      });
      await user.keyboard("{AltRight>}");
      act(() => {
        const captured = { kind: "solo_combo" as const, key: "right_alt" as const, combo };
        backend.publish({ type: "hotkey", ...recording, captured });
      });
      await user.keyboard("{/AltRight}");
    };
    const saved = await openMode(user, "translate-selection");
    await openMode(user, "translate");
    await record("录制 · 翻译选中文字", "period");
    expect(await screen.findByText("已设为第二键：右 Alt + 句号")).toBeInTheDocument();
    expect(screen.queryByText(/只按了修饰键/)).toBeNull();
    expect(backend.peek().settings).toMatchObject({
      translate_selection_combo: "period",
      ask_combo: "slash",
    });
    expect(backend.peek().settings).not.toHaveProperty("translate_selection_hotkey");
    expect(screen.getByRole("combobox", { name: "翻译选中文字的第二键" })).toHaveValue("period");
    expect(screen.getByTestId("translate-selection-hotkey-status")).toHaveTextContent("未设置");
    expect(saved).toHaveTextContent("右 Alt+句号");
    expect(saved).not.toHaveTextContent("未设置");
    await record("录制 · 语音翻译", "space");
    expect(await screen.findByText("已设为第二键：右 Alt + 空格")).toBeInTheDocument();
    // The assistant's key is taken: the core says so, and nothing is said to be set.
    await record("录制 · 语音翻译", "slash");
    await waitFor(() => {
      expect(backend.log.some((e) => e.type === "error")).toBe(true);
    });
    expect(screen.queryByText("已设为第二键：右 Alt + /")).toBeNull();
    expect(backend.peek().settings.translate_combo).toBe("space");
    // A shortcut that has no second key takes the keys as a chord.
    await record("重新录制", "period");
    await waitFor(() => {
      expect(backend.peek().settings.hotkey).toBe("Alt+Period");
    });
  });

  it("docs/dictation.md section 39.2: the target languages are chosen, added, ordered and removed; one always stays", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const row = await screen.findByTestId("translate-targets");
    const saved = () => {
      const { translate_targets, translate_target } = backend.peek().settings;
      return [translate_targets, translate_target];
    };
    expect(saved()).toEqual([["en", "zh"], "en"]);
    await user.selectOptions(within(row).getByRole("combobox", { name: "翻译目标语言" }), "zh");
    await waitFor(() => {
      expect(saved()).toEqual([["en", "zh"], "zh"]);
    });
    expect(within(row).queryByRole("list")).toBeNull();
    await user.click(within(row).getByRole("button", { name: "管理语言" }));
    const add = within(row).getByRole("combobox", { name: "添加目标语言" });
    expect(within(add).queryByRole("option", { name: /中文/ })).toBeNull();
    await user.selectOptions(add, "ja");
    await waitFor(() => {
      expect(saved()).toEqual([["en", "zh", "ja"], "zh"]);
    });
    await user.click(within(row).getByRole("button", { name: /^上移 日本語/ }));
    await waitFor(() => {
      expect(saved()).toEqual([["en", "ja", "zh"], "zh"]);
    });
    // Without the one in use, the first one left is.
    await user.click(within(row).getByRole("button", { name: /^移除 中文/ }));
    await waitFor(() => {
      expect(saved()).toEqual([["en", "ja"], "en"]);
    });
    await user.click(within(row).getByRole("button", { name: /^移除 日本語/ }));
    await waitFor(() => {
      expect(saved()).toEqual([["en"], "en"]);
    });
    expect(within(row).getByRole("button", { name: /^移除 English/ })).toBeDisabled();
  });

  it("regression: the target languages read as a quiet list: rounded like the rows, by name alone, removed with a muted ×", async () => {
    // Square corners, a red 「移除」 on every row and 「English · en」, while the home page says English.
    renderApp({ path: "/settings/hotkey" });
    const row = await screen.findByTestId("translate-targets");
    await userEvent.setup().click(within(row).getByRole("button", { name: "管理语言" }));
    const list = within(row).getByRole("list");
    expect(list).toHaveClass("rounded-inner");
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent(/^English$/);
    const remove = within(list).getByRole("button", { name: "移除 English" });
    expect(remove).toHaveClass("text-fg-muted");
    expect(remove).toHaveTextContent("");
  });

  it("regression: the preview model's card under 实时预览 names no catalogue id", async () => {
    // 「zipformer-stream-zh-en · Zipformer 流式」 belongs to the model library.
    renderApp({ path: "/settings/hotkey" });
    const live = await screen.findByTestId("live-preview");
    expect(live).not.toHaveTextContent("zipformer-stream-zh-en");
    expect(within(live).getByRole("button", { name: "下载" })).toBeInTheDocument();
  });

  it("docs/dictation.md section 39.5: 推荐按键 changes the keys alone and says when they are in use", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/hotkey" });
    const before = (await screen.findByTestId("modes")) && backend.peek().settings;
    await user.click(screen.getByRole("button", { name: "使用推荐按键" }));
    await waitFor(() => {
      expect(backend.peek().recommended_keys).toBe(true);
    });
    const { activation, solo_key, translate_combo, ask_combo, translate_selection_combo, ...rest } =
      backend.peek().settings;
    expect([activation, solo_key, translate_combo, ask_combo, translate_selection_combo]).toEqual([
      "toggle",
      "right_alt",
      "right_shift",
      "slash",
      "period",
    ]);
    expect({ ...rest, activation: before.activation, solo_key: before.solo_key }).toEqual(before);
    expect(screen.queryByRole("button", { name: "使用推荐按键" })).toBeNull();
    expect(screen.getByText("正在使用")).toBeInTheDocument();
  });

  it("regression: without a refine key the edit row says it needs the AI refine service (section 19)", async () => {
    const backend = new MockBackend({
      settings: { engines: { ...defaultEngineSettings(), llm_provider: "groq" } },
    });
    renderApp({ path: "/settings/hotkey", backend });
    await screen.findByTestId("edit-hotkey-recorder");
    expect(
      screen.getByText("需要 AI 服务：请在「AI 与模型」的「润色与问答模型」页添加并设为当前"),
    ).toBeInTheDocument();
    // A translation and a question need it too (section 39).
    expect(screen.getByTestId("modes-need-ai")).toHaveTextContent("翻译和 AI 助手需要 AI 服务");
  });

  it("with an AI service neither the edit row nor 翻译与 AI 助手 asks for one, the polish off or on", async () => {
    const backend = new MockBackend({
      settings: {
        engines: { ...defaultEngineSettings(), llm_provider: "groq", refine_enabled: false },
      },
      providerKeys: [{ provider: "groq", kind: "asr" }],
    });
    renderApp({ path: "/settings/hotkey", backend });
    await screen.findByTestId("edit-hotkey-recorder");
    expect(screen.queryByText(/需要 AI 服务/)).toBeNull();
  });
});
