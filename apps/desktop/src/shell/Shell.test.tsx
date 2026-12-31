import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MOCK_ASR_MS,
  MOCK_REFINE_MS,
  sampleDevices,
  sampleUsage,
  sampleVocabulary,
} from "@voltip/shared/mock";
import { defaultEngineSettings } from "@voltip/shared";
import { MockBackend } from "../test/mock";
import { TITLE_BAR_SEARCH_LABEL, TRAFFIC_LIGHTS_BRAND_INSET } from "@voltip/ui";
import { renderApp } from "../test/render";

function paletteInput() {
  return within(screen.getByRole("dialog", { name: "命令菜单" })).getByRole("combobox");
}

describe("Shell", () => {
  it("regression: a phone that unpaired this computer is announced; it has left the device list", async () => {
    const { backend } = renderApp({ path: "/devices" });
    await screen.findByRole("heading", { level: 1 });
    const phone = backend.peek().devices[0]?.device;
    if (phone === undefined) throw new Error("fixture has no paired device");
    act(() => {
      backend.publish({ type: "unpaired", ...phone });
    });
    expect(await screen.findByText(`「${phone.name}」解除了与这台设备的配对`)).toBeInTheDocument();
  });

  it("renders the sidebar and the page header, and no footer; navigates via the sidebar", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
    });
    // Home and the model page share the same title and switch layout.
    expect(screen.getByTestId("title-bar")).toHaveAttribute("data-slim", "false");
    const quick = screen.getByTestId("quick-switches");
    expect(quick).toHaveAttribute("data-size", "regular");
    expect(quick).toHaveClass("desktop-switches", "h-12");
    expect(document.querySelector("footer")).toBeNull();
    expect(screen.queryByText(/精确 · SenseVoice/)).toBeNull();
    // regression (2026-09-25): Bridge & MCP was removed — no nav item, no readout, no shortcut.
    expect(screen.queryByRole("button", { name: /Bridge/ })).toBeNull();
    expect(screen.queryByText(/客户端|Bridge|MCP/)).toBeNull();
    // regression (2026-09-28): every sidebar entry but 设置 is a page of the main layout. AI 与模型
    // (under 语音输入) opens its page, lit and titled, with 语音模型 and 润色与问答模型 as its two tabs; no
    // dialog floats over them.
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(within(nav).getByRole("group", { name: "语音输入" })).toBeInTheDocument();
    expect(within(nav).queryByText("配置")).toBeNull();
    expect(within(nav).queryByRole("button", { name: /^(语音模型|润色与问答模型)$/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^AI 与模型$/ }));
    expect(await screen.findByTestId("page-speech")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    // The header names the core's engine and the device the native meter enumerated (async), never
    // a fixture.
    const readout = screen.getByTestId("quick-switches");
    expect(readout).toBe(quick);
    expect(readout).toHaveAttribute("data-size", "regular");
    expect(readout).toHaveAccessibleName("录音来源与语音模型");
    expect(within(readout).getByText("Qwen3-ASR-1.7B")).toBeInTheDocument();
    expect(within(readout).getByTitle("内置服务 · Qwen/Qwen3-ASR-1.7B · 就绪")).toBeInTheDocument();
    expect(
      await within(readout).findByTitle("录音来源：麦克风（Fifine K669）"),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "语音模型", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^AI 与模型$/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(screen.getByRole("tab", { name: "润色与问答模型" }));
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI 与模型", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "润色与问答模型", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    // The settings have five groups; AI 与模型 only leads to this page (docs/frontend.md §4), and the
    // user's Home Assistant (docs/dictation.md §36) is under 连接. The version line below them leads
    // to 关于与更新.
    await user.click(screen.getByTestId("sidebar-settings"));
    const groups = within(screen.getByRole("dialog", { name: "设置" })).getAllByRole("tab");
    expect(groups.map((g) => g.textContent)).toEqual([
      "说话",
      "AI 与模型",
      "通用与外观",
      "隐私与数据",
      "连接",
    ]);
    expect(screen.getByTestId("settings-version")).toHaveTextContent(/^关于与更新/);
    // It floats over the model page, whose entry stays lit.
    expect(screen.getByRole("button", { name: /^AI 与模型$/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    // 设置 sits at the bottom and opens the dialog on 通用与外观, over the current page.
    let dialog: HTMLElement;
    const settings = screen.getByTestId("sidebar-settings");
    expect(within(screen.getByTestId("sidebar-footer")).getByRole("button", { name: "设置" })).toBe(
      settings,
    );
    expect(settings).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(settings);
    dialog = screen.getByRole("dialog", { name: "设置" });
    expect(
      within(dialog).getByRole("heading", { name: "通用与外观", level: 2 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    // regression (2026-09-27): 本机身份 did nothing useful and 关于 lives in settings: both gone.
    expect(screen.queryByRole("button", { name: "本机身份" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关于" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^手机 · / }));
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();
    // 反馈 opens the in-app feedback dialog over the page it was opened from (the report goes to
    // the feedback endpoint): the page beneath keeps its title and its lit entry.
    await user.click(screen.getByRole("button", { name: "反馈" }));
    expect(await screen.findByRole("dialog", { name: "反馈" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-feedback")).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.getByTestId("sidebar-feedback")).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: /^手机 · / })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(backend.linksOpened).toEqual([]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "反馈" })).toBeNull();
  });

  it("regression: 反馈 and the theme stay in the icon rail at any height; only the ring of 今日用量 leaves", async () => {
    // At 960×600 with the rail both were hidden while a third of the rail stood empty.
    const user = userEvent.setup();
    renderApp({
      mock: {
        builtIn: { asr: { model: "qwen3-asr", key: true }, llm: { model: "qwen", key: true } },
        usage: sampleUsage("ok"),
      },
    });
    await user.click(await screen.findByTestId("sidebar-collapse"));
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveAttribute("data-collapsed", "true");
    for (const id of ["sidebar-feedback", "theme-switch", "sidebar-settings", "sidebar-collapse"]) {
      let at: HTMLElement | null = screen.getByTestId(id);
      while (at !== null && at !== nav) {
        expect(at.className).not.toMatch(/(^|\s)hidden(\s|$)/);
        at = at.parentElement;
      }
    }
    expect(screen.getByTestId("sidebar-usage-rail")).toHaveClass(
      "hidden",
      "[@container_sidebar_(min-height:36rem)]:flex",
    );
  });

  it("regression: the foot of the sidebar says 反馈 and 设置 by name, and one button alone makes the sidebar narrower", async () => {
    // Three icons without a word stood there, and a second arrow by the name hid the whole sidebar.
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const footer = within(nav).getByTestId("sidebar-footer");
    expect(within(footer).getByRole("button", { name: "反馈" })).toHaveTextContent("反馈");
    expect(within(footer).getByRole("button", { name: "设置" })).toHaveTextContent("设置");
    expect(within(footer).getByTestId("theme-switch")).toBeInTheDocument();
    expect(within(footer).getAllByRole("button")).toHaveLength(3);
    expect(within(nav).queryByRole("button", { name: /^隐藏侧栏/ })).toBeNull();
    const controls = within(nav).getByTestId("sidebar-controls");
    expect(within(controls).getAllByRole("button")).toEqual([
      within(nav).getByRole("button", { name: "收起为图标栏" }),
    ]);
  });

  it("regression: the button that makes the sidebar narrower is on the brand row, and in the rail right under the mark; the keyboard's focus stays on it", async () => {
    // It was the last icon at the foot of the sidebar.
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const button = screen.getByTestId("sidebar-collapse");
    const under = () => {
      const row = screen.getByTestId("sidebar-brand").nextElementSibling;
      return [row, row?.nextElementSibling];
    };
    const controls = screen.getByTestId("sidebar-controls");
    expect(controls).toContainElement(button);
    expect(under()).toEqual([controls, screen.getByTestId("sidebar-search")]);
    expect(button).toHaveStyle({ width: "28px", height: "28px" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.querySelector("svg")).toHaveAttribute("data-icon", "railCollapse");
    expect(screen.getByTestId("sidebar-footer")).not.toContainElement(button);
    button.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveAttribute(
      "data-collapsed",
      "true",
    );
    expect(screen.getByRole("button", { name: "展开侧栏" })).toHaveFocus();
    expect(screen.getByTestId("sidebar-collapse")).toHaveAttribute("aria-pressed", "true");
    expect(under()).toEqual([
      screen.getByTestId("sidebar-controls"),
      screen.getByTestId("sidebar-search"),
    ]);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "收起为图标栏" })).toHaveFocus();
  });

  it("regression: the lamp by the name shows only while no take can be recognised, and says why", async () => {
    // It was green, and said nothing, while the service had no key.
    const { unmount } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await screen.findByText(/^可以开始听写/);
    const brand = () => screen.getByTestId("sidebar-brand");
    expect(brand().querySelector("[data-tone]")).toBeNull();
    unmount();
    renderApp({
      mock: { settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } } },
    });
    const lamp = await within(await screen.findByTestId("sidebar-brand")).findByRole("img", {
      name: "还不能开始听写 · 缺少密钥",
    });
    expect(lamp).toHaveAttribute("data-tone", "warn");
    expect(lamp.closest("[title]")).toHaveAttribute("title", "还不能开始听写 · 缺少密钥");
  });

  it("regression: a new version waits in the sidebar and takes no row over the page; with the sidebar hidden the title bar has it", async () => {
    // It was a line of its own over the home page, which moved down and began to scroll.
    const user = userEvent.setup();
    const { backend } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    act(() => {
      backend.simulateUpdate({ state: "available", version: "0.4.0", current: "0.3.3" });
    });
    const entry = within(nav).getByTestId("update-badge");
    expect(entry).toHaveTextContent("更新到 0.4.0");
    expect(within(screen.getByTestId("title-bar")).queryByTestId("update-badge")).toBeNull();
    act(() => {
      backend.simulateUpdate({ state: "downloading", version: "0.4.0", received: 42, total: 100 });
    });
    expect(within(nav).getByTestId("update-badge")).toHaveTextContent("正在下载 42%");
    // The rail has room for the glyph and a dot; the name keeps the words.
    await user.click(screen.getByTestId("sidebar-collapse"));
    const small = within(nav).getByRole("button", { name: "正在下载 42%" });
    expect(small).toHaveTextContent(/^$/);
    expect(small.querySelector("[data-tone='accent']")).not.toBeNull();
    await user.click(screen.getByTestId("sidebar-collapse"));
    act(() => {
      backend.simulateUpdate({ state: "ready", version: "0.4.0" });
    });
    expect(within(nav).getByTestId("update-badge")).toHaveTextContent("重启以更新");
    await user.keyboard("{Control>}b{/Control}");
    expect(
      within(screen.getByTestId("title-bar")).getByRole("button", { name: "重启以更新" }),
    ).toBeInTheDocument();
    // The scroll bar's room is kept: when a page begins to scroll nothing jumps.
    expect(screen.getByRole("main")).toHaveClass("[scrollbar-gutter:stable]");
    window.localStorage.removeItem("voltip.sidebar");
  });

  it("regression: the sidebar, the page and the palette give the rules one icon", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/rules", mock: { rules: [] } });
    const icon = (at: Element | null | undefined) =>
      at?.querySelector("svg")?.getAttribute("data-icon");
    await screen.findByRole("heading", { name: "规则", level: 1 });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(icon(within(nav).getByRole("button", { name: /^规则/ }))).toBe("sliders");
    // The list keeps its one create button in the toolbar even when there are no rules.
    const page = within(await screen.findByTestId("page-rules"));
    const empty = (await page.findByText("暂无规则")).closest("[role=status]");
    expect(icon(empty)).toBe("sliders");
    const create = page.getByRole("button", { name: "新建规则" });
    expect(create).toBeEnabled();
    await user.keyboard("{Control>}k{/Control}");
    const pages = await screen.findByRole("group", { name: "前往" });
    expect(icon(within(pages).getByRole("option", { name: "规则" }))).toBe("sliders");
    await user.keyboard("{Escape}");
    await user.click(create);
    expect(await page.findByTestId("rule-editor")).toBeInTheDocument();
  });

  it("regression: the sidebar collapses to an icon rail and back, and the choice survives a restart", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("voltip.sidebar");
    const first = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.click(screen.getByRole("button", { name: "收起为图标栏" }));
    let nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveAttribute("data-collapsed", "true");
    // Labels are gone from sight, kept as names and tooltips.
    expect(within(nav).queryByText("历史记录")).toBeNull();
    const history = within(nav).getByRole("button", { name: /^历史记录 · \d+$/ });
    expect(history).toHaveAttribute("title", history.getAttribute("aria-label"));
    expect(within(nav).getByRole("button", { name: "反馈" })).toHaveAttribute("title", "反馈");
    first.unmount();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveAttribute("data-collapsed", "true");
    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveAttribute(
      "data-collapsed",
      "false",
    );
    window.localStorage.removeItem("voltip.sidebar");
  });

  it("a narrow window shows the icon rail before the page gives way, and the labels again when it is wide", async () => {
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const collapsed = () =>
      screen.getByRole("navigation", { name: "主导航" }).getAttribute("data-collapsed");
    expect(collapsed()).toBe("false");
    act(() => {
      window.innerWidth = 1100;
      window.dispatchEvent(new Event("resize"));
    });
    expect(collapsed()).toBe("true");
    // Opened there by hand, it is not stored as the choice for a wide window.
    await userEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(collapsed()).toBe("false");
    expect(window.localStorage.getItem("voltip.sidebar")).toBeNull();
    act(() => {
      window.innerWidth = 1440;
      window.dispatchEvent(new Event("resize"));
    });
    expect(collapsed()).toBe("false");
  });

  it("regression: a hidden sidebar comes back from the window edge as a floating preview, pins, and shows again from the title bar or Ctrl B", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("voltip.sidebar");
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    // From the command menu; Ctrl B does the same.
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /^隐藏侧栏/ }));
    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();
    // The pointer reaches the edge strip: the sidebar floats over the page.
    await user.hover(screen.getByTestId("sidebar-edge"));
    const preview = screen.getByTestId("sidebar-preview");
    const nav = within(preview).getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveAttribute("data-floating", "true");
    // Both layout controls, side by side: keep it here, or make it the rail.
    expect(
      within(within(nav).getByTestId("sidebar-controls"))
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["固定侧栏", "收起为图标栏"]);
    // Moving off past its right edge closes it (jsdom lays out nothing, so any x > 8 is past it).
    act(() => {
      document.dispatchEvent(new MouseEvent("pointermove", { clientX: 400, bubbles: true }));
    });
    expect(screen.queryByTestId("sidebar-preview")).toBeNull();
    // Navigating from the preview closes it too.
    await user.unhover(screen.getByTestId("sidebar-edge"));
    await user.hover(screen.getByTestId("sidebar-edge"));
    await user.click(
      within(screen.getByTestId("sidebar-preview")).getByRole("button", { name: "规则" }),
    );
    expect(screen.getByRole("heading", { name: "规则", level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId("sidebar-preview")).toBeNull();
    // 固定 docks it again.
    await user.unhover(screen.getByTestId("sidebar-edge"));
    await user.hover(screen.getByTestId("sidebar-edge"));
    await user.click(screen.getByRole("button", { name: "固定侧栏" }));
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveAttribute(
      "data-floating",
      "false",
    );
    expect(screen.queryByTestId("sidebar-edge")).toBeNull();
    // Ctrl B hides it; the title bar's button (the keyboard's way back) shows it again.
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();
    // The search field went with it, so the title bar has its button meanwhile.
    expect(
      within(screen.getByTestId("title-bar")).getByRole("button", { name: TITLE_BAR_SEARCH_LABEL }),
    ).toBeInTheDocument();
    await user.click(
      within(screen.getByTestId("title-bar")).getByRole("button", { name: /^显示侧栏/ }),
    );
    expect(screen.queryByTestId("title-bar-search")).toBeNull();
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeInTheDocument();
    await user.keyboard("{Control>}b{/Control}");
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeInTheDocument();
    // Hidden is never restored: it would read as a sidebar that is gone.
    expect(JSON.parse(window.localStorage.getItem("voltip.sidebar") ?? "{}")).toEqual({
      collapsed: false,
    });
    window.localStorage.removeItem("voltip.sidebar");
  });

  it("regression: the sidebar's theme button opens the seven choices above it and picks one", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const footer = screen.getByTestId("sidebar-footer");
    // 反馈 and 设置 by name, the theme as an icon that names the current choice. A new install is on
    // 明亮.
    expect(
      within(footer)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["反馈", "设置", "主题 · 明亮"]);
    const open = async () => {
      await user.click(within(footer).getByTestId("theme-switch"));
      return within(footer).getByRole("menu", { name: "主题" });
    };
    let menu = await open();
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual([
      "跟随系统",
      "明亮",
      "暗黑",
      "澄空",
      "夜空",
      "晨曦",
      "暮霞",
      "青岚",
      "深海",
      "暖纸",
      "石墨",
    ]);
    expect(within(menu).getByRole("menuitemradio", { name: "明亮" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(within(menu).getByRole("menuitemradio", { name: "夜空" }));
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("glass_dark");
    });
    expect(document.documentElement.dataset.theme).toBe("glass_dark");
    expect(within(footer).getByTestId("theme-switch")).toHaveAccessibleName("主题 · 夜空");
    menu = await open();
    await user.click(within(menu).getByRole("menuitemradio", { name: "跟随系统" }));
    await waitFor(() => {
      expect(backend.peek().settings.follow_system_theme).toBe(true);
    });
    expect(backend.peek().settings.theme).toBe("glass_dark");
    expect(within(footer).getByTestId("theme-switch")).toHaveAccessibleName("主题 · 跟随系统");
    menu = await open();
    await user.click(within(menu).getByRole("menuitemradio", { name: "暖纸" }));
    await waitFor(() => {
      expect(backend.peek().settings).toMatchObject({ theme: "warm", follow_system_theme: false });
    });
  });

  it("the 手机 entry says whether a phone is connected, with the relay, the phones and the encryption in its tooltip", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    // renderApp's core: Pixel 8 online, MacBook Pro offline, relay not configured.
    const entry = await screen.findByRole("button", { name: "手机 · 已连接" });
    expect(entry.title.split("\n")).toEqual([
      "中继 · 未配置",
      "手机 · 2 台已配对 · 1 台在线",
      "与手机之间端到端加密",
    ]);
    expect(entry.querySelector("[data-tone]")).toHaveAttribute("data-tone", "ok");
    // Nothing to act on: no card over the footer.
    expect(screen.queryByTestId("sidebar-status-card")).toBeNull();
    await user.click(entry);
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();
    // The icon rail keeps the lamp, and the words in the entry's name.
    await user.click(screen.getByRole("button", { name: "收起为图标栏" }));
    const rail = screen.getByRole("button", { name: "手机 · 已连接" });
    expect(rail).toHaveTextContent(/^$/);
    expect(rail.querySelector("[data-tone]")).toHaveAttribute("data-tone", "ok");
    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    window.localStorage.removeItem("voltip.sidebar");
  });

  it("the 手机 entry's lamp follows the relay while no phone is connected, and says when none is paired", async () => {
    const user = userEvent.setup();
    const reconnecting = {
      state: "reconnecting" as const,
      attempts: 2,
      endpoint: "wss://relay.example.test",
      source: "user" as const,
    };
    const view = renderApp({ backend: new MockBackend({ devices: [], relay: reconnecting }) });
    const unpaired = await screen.findByRole("button", { name: "手机 · 未配对" });
    await waitFor(() => {
      expect(unpaired.title).toContain("中继 · 重连中 · 第 2 次");
    });
    expect(unpaired.title).toContain("尚未配对手机 · 去配对");
    await user.click(unpaired);
    expect(screen.getByRole("heading", { name: "手机", level: 1 })).toBeInTheDocument();
    view.unmount();

    const offline = sampleDevices(1_758_700_000).map((d) => ({
      ...d,
      connection: { ...d.connection, state: "offline" as const },
    }));
    const { backend } = renderApp({
      backend: new MockBackend({ devices: offline, relay: reconnecting }),
    });
    const trouble = await screen.findByRole("button", { name: "手机 · 连接中断" });
    expect(trouble.querySelector("[data-tone]")).toHaveAttribute("data-tone", "warn");
    // The relay is back: the phones are just not there.
    act(() => {
      backend.publish({
        type: "relay",
        state: "connected",
        attempts: 0,
        endpoint: "wss://relay.example.test",
        source: "user",
      });
    });
    const idle = await screen.findByRole("button", { name: "手机 · 离线" });
    expect(idle.querySelector("[data-tone]")).toHaveAttribute("data-tone", "idle");
  });

  it("below the relay's minimum version a card over the footer says so and leads to the update (docs/pairing.md 「最低版本」)", async () => {
    const user = userEvent.setup();
    const tooOld = {
      state: "reconnecting" as const,
      attempts: 1,
      source: "builtin" as const,
      last_failure: { kind: "too_old" as const, min_version: "0.2.0", at: 1 },
    };
    const backend = new MockBackend({ relay: tooOld });
    const invoke = vi.spyOn(backend, "invoke");
    const view = renderApp({ backend });
    // The default state renders first; wait for the core's.
    const card = await screen.findByTestId("sidebar-status-card");
    expect(card).toHaveAttribute("data-state", "too_old");
    // The entry says it too, where the rail has no room for the card.
    expect(screen.getByRole("button", { name: "手机 · 需要更新" })).toBeInTheDocument();
    expect(card).toHaveTextContent("中继 · 需要更新");
    expect(card).toHaveTextContent("这个版本低于中继要求的 0.2.0");
    expect(card.querySelector("[data-tone]")).toHaveAttribute("data-tone", "warn");
    await user.click(within(card).getByRole("button", { name: "检查更新" }));
    expect(invoke).toHaveBeenCalledWith("update_check");
    expect(await screen.findByTestId("update-dialog")).toBeInTheDocument();
    view.unmount();

    // A newer version already found: the card names it.
    renderApp({
      backend: new MockBackend({
        relay: tooOld,
        update: { state: "available", version: "0.2.3", current: "0.1.10" },
      }),
    });
    expect(await screen.findByRole("button", { name: "更新到 0.2.3" })).toBeInTheDocument();
  });

  it("opens the command palette with Ctrl K, previews and applies a theme, and navigates", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "暗黑");
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("dark");
    });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(backend.peek().settings.theme).toBe("dark");
    });
    expect(await screen.findByText("主题已切换：暗黑")).toBeInTheDocument();

    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "跟随系统");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(backend.peek().settings.follow_system_theme).toBe(true);
    });

    await user.click(screen.getByRole("button", { name: /搜索或输入命令/ }));
    await user.type(paletteInput(), "打开历史");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();

    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "明亮");
    await user.keyboard("{Escape}");
    // The preview ends: following a light system paints 明亮.
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
    });
  });

  it("regression: a word out of the history is found from the search field, and leads to the entry or to all of them", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.click(screen.getByTestId("sidebar-search"));
    await user.type(paletteInput(), "helper");
    const all = await screen.findByRole("option", { name: /^在历史记录中查看全部/ });
    await user.click(all);
    expect(await screen.findByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "搜索历史" })).toHaveValue("helper");
    // From the page itself too: another word takes the place of the first.
    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "latency");
    await user.click(await screen.findByRole("option", { name: /^在历史记录中查看全部/ }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "搜索历史" })).toHaveValue("latency");
    });
  });

  it("regression: the palette's 新建规则 opens the rule editor, from another page and from the rules page", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "新建规则");
    await user.keyboard("{Enter}");
    expect(await screen.findByTestId("rule-editor")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "规则", level: 1 })).toBeInTheDocument();
    // The one-shot flag is gone, so asking again from the rules page opens a fresh editor.
    await user.click(
      within(screen.getByTestId("rule-editor")).getByRole("button", { name: /取消/ }),
    );
    expect(screen.queryByTestId("rule-editor")).toBeNull();
    await user.keyboard("{Control>}k{/Control}");
    await user.type(paletteInput(), "新建规则");
    await user.keyboard("{Enter}");
    expect(await screen.findByTestId("rule-editor")).toBeInTheDocument();
  });

  // On the Mac installed on 2026-12-27, ⌘H opened History instead of hiding Voltip.
  it("regression: macOS keeps Command H and Option Command H, while Control H opens history", async () => {
    const agent = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Macintosh; Intel Mac OS X");
    try {
      const user = userEvent.setup();
      renderApp();
      const home = await screen.findByRole("heading", { name: "首页", level: 1 });
      expect(screen.getByTestId("title-bar")).toHaveAttribute("data-platform", "macos");
      for (const altKey of [false, true]) {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "h",
          metaKey: true,
          altKey,
        });
        act(() => {
          home.dispatchEvent(event);
        });
        expect(event.defaultPrevented).toBe(false);
        expect(home).toBeInTheDocument();
      }
      await user.keyboard("{Control>}h{/Control}");
      expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
    } finally {
      agent.mockRestore();
    }
  });

  it("Ctrl , opens the settings where the sidebar does, and Ctrl H opens the history", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await user.keyboard("{Control>},{/Control}");
    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(
      within(dialog).getByRole("heading", { name: "通用与外观", level: 2 }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.keyboard("{Control>}h{/Control}");
    expect(screen.getByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
  });

  it("regression: the palette's dictation, copy-last and clear-history entries are real core actions", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      const { backend } = renderApp({ mock: { now: () => Date.now() } });
      await screen.findByRole("heading", { name: "首页", level: 1 });
      const count = backend.peek().history_recent.length;
      // 开始听写 starts a session; the entry turns into 停止听写 while listening.
      await user.keyboard("{Control>}k{/Control}");
      await user.type(paletteInput(), "开始听写");
      let palette = screen.getByRole("dialog", { name: "命令菜单" });
      const dictate = within(palette).getByRole("option", { name: /开始听写/ });
      expect(dictate).not.toHaveAttribute("aria-disabled", "true");
      expect(within(dictate).getByLabelText("Ctrl Alt Space")).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(backend.peek().dictation.phase.phase).toBe("listening");
      await user.keyboard("{Control>}k{/Control}");
      await user.type(paletteInput(), "停止听写");
      palette = screen.getByRole("dialog", { name: "命令菜单" });
      expect(within(palette).getByRole("option", { name: /停止听写/ })).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(backend.peek().dictation.phase.phase).toBe("processing");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
      });
      expect(backend.peek().history_recent).toHaveLength(count + 1);
      // 复制上一条结果 copies the newest history text.
      await user.keyboard("{Control>}k{/Control}");
      await user.type(paletteInput(), "复制上一条");
      await user.keyboard("{Enter}");
      expect(writeText).toHaveBeenCalledWith(backend.peek().history_recent[0]?.text);
      expect(await screen.findByText(/已复制上一条结果 · \d+ 字/)).toBeInTheDocument();
      // 删除全部历史 asks first, then clears the core's list.
      await user.keyboard("{Control>}k{/Control}");
      await user.type(paletteInput(), "删除全部");
      palette = screen.getByRole("dialog", { name: "命令菜单" });
      expect(within(palette).getByRole("option", { name: /删除全部历史/ })).toHaveTextContent(
        `${count + 1} 条`,
      );
      expect(within(palette).queryByText(/第二阶段|尚未接入/)).toBeNull();
      await user.keyboard("{Enter}");
      const confirm = screen.getByRole("dialog", { name: /删除全部 \d+ 条历史记录/ });
      expect(confirm).toHaveTextContent("全部历史记录将被删除");
      await user.click(within(confirm).getByRole("button", { name: "删除全部" }));
      await waitFor(() => {
        expect(backend.peek().history_recent).toEqual([]);
      });
      // With nothing left both history entries are disabled with a plain reason.
      await user.keyboard("{Control>}k{/Control}");
      await user.type(paletteInput(), "复制上一条");
      palette = screen.getByRole("dialog", { name: "命令菜单" });
      // The action comes first; the setting of the same name (its shortcut) can still be opened.
      const [action, setting] = within(palette).getAllByRole("option", { name: /^复制上一条结果/ });
      expect(action).toHaveAttribute("aria-disabled", "true");
      expect(setting).toHaveTextContent("说话 › 按键");
      expect(setting).not.toHaveAttribute("aria-disabled", "true");
      expect(within(palette).getByText("历史记录为空")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "命令菜单" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('regression: an {type:"error"} event shows a danger toast; trusted, message and identity events toast too', async () => {
    const { backend } = renderApp({ path: "/devices", mock: { settings: { theme: "glass" } } });
    await screen.findByRole("heading", { name: "手机", level: 1 });
    act(() => {
      backend.simulateError("relay refused the ticket");
    });
    const toast = await screen.findByRole("alert");
    expect(toast).toHaveTextContent("出错了 · relay refused the ticket");
    // Toasts float in dark glass over 澄空.
    expect(screen.getByTestId("toast-viewport")).toHaveAttribute("data-theme", "glass_dark");
    // docs/dictation.md §39.4: a refused switch is said in the interface's own words, once.
    act(() => {
      backend.simulateSwitchRefused("typed");
    });
    expect(
      await screen.findAllByText("出错了 · 已经写入了一部分文字，不能再切换用途"),
    ).toHaveLength(1);
    act(() => {
      backend.simulateMessage(
        "9f0c2b1e6a4d3c5f7e8a9b0c1d2e3f405162738495a6b7c8d9e0f1a2b3c4d5e6",
        "hello",
      );
      backend.simulateMessage(
        "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
        "hi from pixel",
      );
    });
    expect(await screen.findByText("未知设备：hello")).toBeInTheDocument();
    expect(await screen.findByText("Pixel 8：hi from pixel")).toBeInTheDocument();
  });

  it("regression: a second key pressed again and again says why it changed nothing in one toast, the newest", async () => {
    // Each press is refused with an event of its own: the same red line stood there three times.
    const { backend } = renderApp({ path: "/devices" });
    await screen.findByRole("heading", { name: "手机", level: 1 });
    act(() => {
      backend.simulateError("relay refused the ticket");
      backend.simulateSwitchRefused("typed");
      backend.simulateSwitchRefused("typed");
      backend.simulateSwitchRefused("typed");
    });
    const said = () => screen.getAllByRole("alert").map((el) => el.textContent);
    const typed = "出错了 · 已经写入了一部分文字，不能再切换用途";
    expect(said()).toEqual(["出错了 · relay refused the ticket", typed]);
    act(() => {
      backend.simulateSwitchRefused("typed");
    });
    expect(said()).toEqual(["出错了 · relay refused the ticket", typed]);
    act(() => {
      backend.simulateSwitchRefused("long");
    });
    expect(said()).toEqual([
      "出错了 · relay refused the ticket",
      "出错了 · 录音已超过 2 分钟，不能再切换用途",
    ]);
  });

  // On a 2000 × 1203 desktop, going to History changed the widths of both quick
  // controls. The source name, arrows and polish model were missing on Home.
  it("regression: moving between Home and History keeps the same responsive title bar", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByTestId("page-home");
    const header = screen.getByTestId("title-bar");
    const bar = within(header);
    const controls = bar.getAllByRole("button");
    const classes = controls.map((button) => button.className);
    const nav = within(screen.getByTestId("sidebar-nav"));
    const checkHeader = async (title: string) => {
      expect(await bar.findByRole("heading", { level: 1, name: title })).not.toHaveClass("sr-only");
      expect(screen.getByTestId("title-bar")).toBe(header);
      expect(header).toHaveAttribute("data-slim", "false");
      expect(bar.getByTestId("quick-source-name")).toHaveClass(
        "[@container_titlebar_(max-width:58rem)]:hidden",
      );
      expect(bar.getByTestId("quick-model-name")).toHaveClass(
        "[@container_titlebar_(max-width:52rem)]:hidden",
      );
      expect(bar.getByTestId("polish-model").closest(".hidden")).toHaveClass(
        "hidden",
        "[@container_titlebar_(min-width:70rem)]:contents",
      );
      const buttons = bar.getAllByRole("button");
      expect(buttons).toHaveLength(5);
      expect(buttons.map((button) => button.className)).toEqual(classes);
      for (const [index, button] of buttons.entries()) expect(button).toBe(controls[index]);
    };
    await checkHeader("首页");
    await user.click(nav.getByRole("button", { name: /^历史记录/ }));
    await checkHeader("历史记录");
    await user.click(nav.getByRole("button", { name: "首页" }));
    await checkHeader("首页");
  });

  it("regression: the page header is the title bar (the title, the quick switches, the AI 润色 chip) and there is no second header row", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/history" });
    await screen.findByRole("heading", { name: "历史记录", level: 1 });
    // The app once drew its own toolbar under the native title bar. The header *is* the title bar:
    // one `deep` drag region, and the sidebar's brand row another.
    const bar = screen.getByTestId("title-bar");
    expect(bar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(within(bar).getByRole("heading", { name: "历史记录", level: 1 })).toHaveClass(
      "text-title",
      "font-semibold",
    );
    // The recording source and the speech model, with its lamp, each a menu, as a named group; then
    // the chip's switch, preset and model (the model the clean-up runs on follows the preset). The
    // command menu's field is in the sidebar.
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      expect.stringMatching(/^录音来源：麦克风（/),
      "语音模型：Qwen3-ASR-1.7B",
      "AI 润色 · 开/关",
      "润色预设：校对",
      "AI 润色模型：qwen3.8-27b",
    ]);
    expect(
      within(screen.getByRole("navigation", { name: "主导航" })).getByRole("button", {
        name: TITLE_BAR_SEARCH_LABEL,
      }),
    ).toBeInTheDocument();
    // Regression (1152 px window, 2026-10-11): the polish model menu leaves a narrow header. A
    // `hidden` on the menu itself lost to its own `inline-flex`, so a wrapper does the hiding.
    const modelSlot = within(bar).getByTestId("polish-model").closest(".hidden");
    expect(modelSlot?.tagName).toBe("SPAN");
    expect(modelSlot).toHaveClass("[@container_titlebar_(min-width:70rem)]:contents");
    expect(within(bar).queryByText(/SenseVoice|示例/)).toBeNull();
    expect(screen.queryByTestId("sample-data-notice")).toBeNull();
    // No second header row: the content follows the header directly.
    expect(screen.queryByTestId("page-header")).toBeNull();
    expect(bar.nextElementSibling?.tagName).toBe("MAIN");
    const brand = screen.getByTestId("sidebar-brand");
    expect(brand).toHaveAttribute("data-tauri-drag-region", "deep");
    const readout = within(bar).getByTestId("quick-switches");
    expect(readout).toHaveAttribute("role", "group");
    expect(readout.nextElementSibling).toBe(within(bar).getByTestId("polish-chip"));
    expect(readout).toHaveTextContent("麦克风Qwen3-ASR-1.7B");
    // The model's name is cut before the title is: its button may get as narrow as a few letters.
    const speech = within(readout).getByTestId("quick-model-slot");
    expect(speech).toHaveClass("shrink-[999]", "grid-cols-[minmax(calc(3em+1.75rem+18px),auto)]");
    expect(within(speech).getByTestId("quick-model-name")).toHaveClass("min-w-0", "truncate");
    expect(bar.querySelectorAll("[data-tone]")).toHaveLength(1); // the engine's lamp
    // jsdom is a plain browser (no Tauri window handle) whose UA says linux: no window controls,
    // no macOS traffic-light inset, and the identity hint ("windows") does not override the UA.
    expect(screen.queryByTestId("window-controls")).toBeNull();
    expect(bar).toHaveAttribute("data-platform", "linux");
    expect(brand).not.toHaveClass(TRAFFIC_LIGHTS_BRAND_INSET);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);

    // The 润色 toggle is icon + short label + switch and really toggles the LLM pass through the core.
    const toggle = within(bar).getByTestId("polish-toggle");
    expect(toggle.querySelector("svg")).toHaveAttribute("data-icon", "sparkles");
    expect(toggle.querySelector("svg")).toHaveClass("text-fn-polish-icon");
    expect(toggle.textContent).toBe("AI 润色");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveAttribute("title", "AI 润色 · 已开启 · 点击关闭");
    await user.click(toggle);
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("title", "AI 润色 · 已关闭 · 点击开启");
    const drawn = within(toggle).getByTestId("polish-switch");
    expect(drawn).toHaveAttribute("data-state", "off");
    expect(backend.peek().engines.refine_enabled).toBe(false);
    await user.click(toggle);
    await waitFor(() => {
      expect(backend.peek().engines.refine_enabled).toBe(true);
    });
    expect(drawn).toHaveAttribute("data-state", "on");
  });

  it("regression: no page shows the phase-2 chip or the sample-data notice for dictation, history, engines or hotkey", async () => {
    for (const path of ["/", "/history", "/settings/hotkey", "/onboarding?step=4"]) {
      const { unmount } = renderApp({ path });
      await screen.findByTestId("title-bar");
      // The setup guide's header has no readouts.
      if (path === "/onboarding?step=4") await screen.findByTestId("trial-status");
      else await screen.findByTestId("quick-switches");
      expect(screen.queryByTestId("sample-data-notice")).toBeNull();
      expect(screen.queryByTestId("deferred-badge")).toBeNull();
      expect(screen.queryByTestId("sample-footnote")).toBeNull();
      expect(document.body.textContent).not.toMatch(/第二阶段|示例数据|示例内容/);
      unmount();
    }
    // The engines group of the settings dialog is real end to end: no footnote, no "planned".
    {
      const { unmount } = renderApp({ path: "/settings/engine" });
      await screen.findByTestId("providers-asr");
      expect(screen.queryByTestId("sample-data-notice")).toBeNull();
      expect(screen.queryByTestId("deferred-badge")).toBeNull();
      expect(screen.queryByTestId("sample-footnote")).toBeNull();
      expect(document.body.textContent).not.toMatch(/第二阶段|示例数据|示例内容|计划中/);
      unmount();
    }
    // The dictionary and rules pages are the core's lists (docs/dictation.md §16): no footnote,
    // no badge, nothing "not wired yet".
    for (const path of ["/dictionary", "/rules"]) {
      const { unmount } = renderApp({ path });
      await screen.findByTestId("title-bar");
      expect(screen.queryByTestId("sample-data-notice")).toBeNull();
      expect(screen.queryByTestId("deferred-badge")).toBeNull();
      expect(screen.queryByTestId("sample-footnote")).toBeNull();
      expect(document.body.textContent).not.toMatch(/第二阶段|示例数据|示例内容|尚未接入/);
      unmount();
    }
  });

  it("regression: the polish toggle carries the AI 润色 text label", async () => {
    const { unmount } = renderApp({ path: "/history" });
    await screen.findByRole("heading", { name: "历史记录", level: 1 });
    const toggle = screen.getByTestId("polish-toggle");
    const label = within(toggle).getByTestId("polish-toggle-label");
    expect(label).toHaveTextContent("AI 润色");
    expect(label).toHaveClass("text-body");
    // Icon, then label, then switch: the words sit between the icon and the state.
    const children = [...toggle.children];
    expect(children[0]?.tagName.toLowerCase()).toBe("svg");
    expect(children[1]).toBe(label);
    expect(children[2]).toBe(within(toggle).getByTestId("polish-switch"));
    expect(children[2]).toHaveAttribute("data-state", "on");
    expect(toggle).toHaveAttribute("aria-label", "AI 润色 · 开/关");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    unmount();
    // English: `AI Polish`.
    renderApp({ path: "/history", mock: { settings: { locale: "en" } } });
    await screen.findByRole("heading", { name: "History", level: 1 });
    expect(screen.getByTestId("polish-toggle-label")).toHaveTextContent("AI Polish");
    expect(screen.getByTestId("polish-toggle")).toHaveAttribute("aria-label", "AI polish · on/off");
  });

  it("the title bar names the current preset beside the switch; its menu switches the preset or opens the presets of 设置 › AI 与模型 (docs/dictation.md section 21)", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/history" });
    await screen.findByRole("heading", { name: "历史记录", level: 1 });
    const bar = screen.getByTestId("title-bar");
    const trigger = within(bar).getByRole("button", { name: "润色预设：校对" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    const menu = within(bar).getByRole("menu", { name: "润色预设" });
    // A press inside the menu must not start dragging the window.
    expect(menu).toHaveAttribute("data-tauri-drag-region", "false");
    const proofread = within(menu).getByRole("menuitemradio", { name: "校对" });
    expect(proofread).toHaveAttribute("aria-checked", "true");
    expect(proofread).toHaveFocus();
    await user.click(within(menu).getByRole("menuitemradio", { name: "提示词优化" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_preset).toBe("prompt");
    });
    expect(within(bar).queryByRole("menu")).toBeNull();
    expect(within(bar).getByTestId("polish-preset-name")).toHaveTextContent("提示词优化");
    // The switch itself still only turns the clean-up on and off.
    expect(backend.peek().settings.engines.refine_enabled).toBe(true);
    await user.click(within(bar).getByRole("button", { name: "润色预设：提示词优化" }));
    await user.click(within(bar).getByRole("menuitem", { name: "管理预设…" }));
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(
      within(dialog).getByRole("heading", { name: "AI 与模型", level: 2 }),
    ).toBeInTheDocument();
    expect(within(dialog).getByTestId("presets-section")).toBeInTheDocument();
  });

  it("regression: the recording source and speech model menus are on every page until 标题栏快捷切换 is off, and the 听写 card shows the core's chord", async () => {
    const { backend, unmount } = renderApp({ path: "/nowhere" });
    await screen.findByText("没有这个页面");
    const readout = screen.getByTestId("quick-switches");
    expect(within(readout).getByTestId("title-bar-speech")).toBeInTheDocument();
    expect(within(readout).getByTestId("title-bar-mic")).toBeInTheDocument();
    // 设置 in its own window turns them off here as well.
    localStorage.setItem("voltip.appearance", JSON.stringify({ titleBarSwitches: false }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "voltip.appearance" }));
    });
    expect(screen.queryByTestId("quick-switches")).toBeNull();
    expect(screen.getByTestId("polish-chip")).toBeInTheDocument();
    localStorage.removeItem("voltip.appearance");
    expect(screen.queryByTestId("page-header")).toBeNull();
    expect(backend.peek().settings.hotkey).toBe("Ctrl+Alt+Space");
    unmount();
    renderApp({ backend: new MockBackend({ settings: { hotkey: "Ctrl+Shift+D" } }) });
    // The keycaps follow the core's settings when they arrive, so wait for the loaded chord.
    await waitFor(() => {
      expect(screen.getByTestId("home-hotkey")).toHaveAccessibleName("Ctrl Shift D");
    });
    expect(screen.queryByLabelText("Ctrl Alt Space")).toBeNull();
  });

  it("renders the not-found page and gets back home", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/nowhere" });
    expect(await screen.findByText("没有这个页面")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "回到首页" }));
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();
  });

  it("the dictionary and the rules are counted from the start, the same on every page, and at once when one is added or removed", async () => {
    const { dictionary, rules } = sampleVocabulary(Date.now());
    const backend = new MockBackend({ dictionary, rules });
    const user = userEvent.setup();
    renderApp({ backend });
    const nav = await screen.findByTestId("sidebar-nav");
    const item = (name: string) =>
      within(nav).getByRole("button", { name: new RegExp(`^${name}`) });
    const counts = () => [item("词典").textContent, item("规则").textContent];
    // No page of theirs was opened, and nothing else was asked of the core for them.
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    expect(counts()).toEqual(["词典7", "规则4"]);
    for (const page of ["历史记录", "AI 与模型", "手机", "规则", "词典", "首页"]) {
      await user.click(item(page));
      expect([page, ...counts()]).toEqual([page, "词典7", "规则4"]);
    }
    await act(async () => {
      await backend.invoke("dictionary_add", {
        entry: { term: "Tauri", heard_as: ["陶瑞"], enabled: true },
      });
      await backend.invoke("rules_remove", { id: rules[0]?.id ?? "" });
    });
    expect(counts()).toEqual(["词典8", "规则3"]);
  });

  it("regression: the sidebar counts come from the core dictionary and rules and a zero count is hidden", async () => {
    const entry = {
      id: "00000000-0000-4000-8000-000000000001",
      term: "Voltip",
      heard_as: ["沃提普"],
      enabled: true,
      source: { kind: "manual" as const },
      created_at_ms: 1,
      updated_at_ms: 1,
    };
    const backend = new MockBackend({ history: [], dictionary: [entry] });
    renderApp({ backend });
    await screen.findByRole("heading", { name: "首页", level: 1 });
    const item = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
    // The page is there without the core's state when the core takes long to answer.
    await waitFor(() => {
      expect(item("词典")).toHaveTextContent(/^词典1$/);
    });
    expect(item("规则")).toHaveTextContent(/^规则$/);
    expect(item("历史记录")).toHaveTextContent(/^历史记录$/);
    act(() => {
      backend.publish({
        type: "rules",
        rules: [
          {
            id: "00000000-0000-4000-9000-000000000001",
            name: "r",
            kind: "literal",
            pattern: "a",
            replacement: "b",
            case_sensitive: true,
            enabled: true,
            created_at_ms: 1,
            updated_at_ms: 1,
            source: { kind: "manual" },
            pending: false,
          },
        ],
      });
      backend.publish({ type: "dictionary", entries: [] });
    });
    expect(item("规则")).toHaveTextContent(/^规则1$/);
    expect(item("词典")).toHaveTextContent(/^词典$/);
    // The history's count is the core's total, grouped like the counts on the pages.
    act(() => {
      backend.publish({ type: "history", recent: [], total: 20_000 });
    });
    expect(item("历史记录")).toHaveTextContent(/^历史记录20,000$/);
  });
});
