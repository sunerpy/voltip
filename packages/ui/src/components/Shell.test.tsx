import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  SIDEBAR_FOOTER_BUTTON_CLASS,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS,
  SIDEBAR_ROW_CLASS,
  SIDEBAR_ROW_EXPANDED_CLASS,
  SIDEBAR_WIDTH,
  Sidebar,
  SidebarButton,
  TRAFFIC_LIGHTS_BRAND_INSET,
  TRAFFIC_LIGHTS_CLEARANCE,
} from "./Sidebar";
import { THEME_CHOICES, ThemeSwitch, nextThemeChoice } from "./ThemeSwitch";
import { Toolbar } from "./Toolbar";

describe("Sidebar", () => {
  const groups = [
    {
      title: "工作台",
      items: [
        { id: "home", label: "首页", icon: "home" as const },
        { id: "history", label: "历史记录", icon: "history" as const, count: 128 },
      ],
    },
    { title: "语音输入", items: [{ id: "speech", label: "语音模型", icon: "wave" as const }] },
  ];

  it("renders groups, counts, active and disabled items, the status card and footer buttons", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const onFooter = vi.fn();
    render(
      <Sidebar
        activeId="home"
        onNavigate={onNavigate}
        disabledIds={["history"]}
        groups={groups}
        status={<span>中继 · 需要更新</span>}
        footer={
          <>
            <SidebarButton icon="settings" label="设置" named opensDialog onClick={onFooter} />
            <SidebarButton icon="chat" label="反馈" onClick={vi.fn()} />
          </>
        }
      />,
    );
    // The groups are spaced apart and named for assistive technology, without a heading.
    expect(screen.getByRole("group", { name: "语音输入" })).toBeInTheDocument();
    expect(screen.queryByText("语音输入")).toBeNull();
    const home = screen.getByRole("button", { name: /首页/ });
    expect(home).toHaveAttribute("aria-current", "page");
    // The current row is the raised one, its glyph in the accent.
    expect(home).toHaveClass("bg-nav-active", "shadow-row");
    expect(home.querySelector("svg")).toHaveClass("text-accent-text");
    expect(screen.getByRole("button", { name: /历史记录/ })).toBeDisabled();
    expect(screen.getByText("128")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /语音模型/ }));
    expect(onNavigate).toHaveBeenCalledWith("speech");
    expect(screen.getByTestId("sidebar-status")).toHaveTextContent("中继 · 需要更新");
    const settings = screen.getByRole("button", { name: "设置" });
    expect(settings).toHaveAttribute("aria-haspopup", "dialog");
    expect(settings).toHaveAttribute("title", "设置");
    expect(settings).not.toHaveAttribute("aria-current");
    // 设置 says its name and takes the room the icon buttons leave.
    expect(settings).toHaveTextContent("设置");
    expect(settings).toHaveClass("flex-1");
    const feedback = screen.getByRole("button", { name: "反馈" });
    for (const cls of SIDEBAR_FOOTER_BUTTON_CLASS.split(" ")) expect(feedback).toHaveClass(cls);
    expect(feedback).toHaveTextContent(/^$/);
    expect(screen.getByTestId("sidebar-footer")).toHaveClass("flex", "border-t");
    await user.click(settings);
    expect(onFooter).toHaveBeenCalled();
    expect(screen.getByText("Voltip")).toBeInTheDocument();
    expect(SIDEBAR_WIDTH).toBe(232);
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveStyle({ width: "232px" });
  });

  it("regression: the current row's count takes the row's own ink: the faintest text is under 4.5:1 there", () => {
    const sidebar = (activeId: string) => (
      <Sidebar activeId={activeId} onNavigate={vi.fn()} groups={groups} />
    );
    const { rerender } = render(sidebar("home"));
    expect(screen.getByText("128")).toHaveClass("text-fg-subtle");
    rerender(sidebar("history"));
    expect(screen.getByText("128")).not.toHaveClass("text-fg-subtle");
    expect(screen.getByText("128").closest("button")).toHaveClass("text-fg");
  });

  it("regression: the collapsed rail is 72 px of glyphs whose labels stay as names and tooltips", () => {
    render(
      <Sidebar
        activeId="home"
        onNavigate={vi.fn()}
        groups={groups}
        collapsed
        controls={<button type="button">隐藏侧栏</button>}
        status={<span>中继 · 需要更新</span>}
        footer={<SidebarButton icon="chat" label="反馈" onClick={vi.fn()} />}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveAttribute("data-collapsed", "true");
    expect(SIDEBAR_RAIL_WIDTH).toBe(72);
    expect(nav).toHaveStyle({ width: "72px", minWidth: "72px", maxWidth: "72px" });
    expect(screen.queryByText("Voltip")).toBeNull();
    expect(screen.queryByText("首页")).toBeNull();
    const home = screen.getByRole("button", { name: "首页" });
    expect(home).toHaveAttribute("title", "首页");
    expect(home).toHaveAttribute("aria-current", "page");
    // The count travels with the name, since there is no room to draw it.
    expect(screen.getByRole("button", { name: "历史记录 · 128" })).toHaveAttribute(
      "title",
      "历史记录 · 128",
    );
    expect(screen.getByRole("button", { name: "反馈" })).toHaveAttribute("title", "反馈");
    // The status card needs the room of the expanded panel; the footer stacks.
    expect(screen.queryByTestId("sidebar-status")).toBeNull();
    const footer = screen.getByTestId("sidebar-footer");
    expect(footer).toHaveClass("flex-col");
    // The layout controls move from the end of the brand row to under the mark, whatever the height
    // of the window; the footer has none of them.
    const hide = screen.getByRole("button", { name: "隐藏侧栏" });
    const controls = screen.getByTestId("sidebar-controls");
    expect(controls).toContainElement(hide);
    expect(footer).not.toContainElement(hide);
    expect(screen.getByTestId("sidebar-brand").nextElementSibling).toBe(controls);
    expect(controls.className).not.toMatch(/(^|[\s:])hidden(\s|$)/);
  });

  it("regression: the layout controls stand at the end of the brand row, and in the rail between the mark and the search button", () => {
    // They stood in the foot, the last of four buttons, away from what they change.
    const props = {
      activeId: "home",
      onNavigate: vi.fn(),
      groups,
      onSearch: vi.fn(),
      controls: <button type="button">收起</button>,
      footer: <SidebarButton icon="settings" label="设置" onClick={vi.fn()} />,
    };
    const { rerender } = render(<Sidebar {...props} />);
    const controls = screen.getByRole("group", { name: "侧栏布局" });
    const order = () => {
      const brand = screen.getByTestId("sidebar-brand");
      return [brand.nextElementSibling, brand.nextElementSibling?.nextElementSibling];
    };
    // On the brand row's line, at the panel's right edge: out of the column, so that the search
    // field stays right under the row.
    expect(order()).toEqual([controls, screen.getByTestId("sidebar-search")]);
    expect(controls).toHaveClass("absolute", "top-0", "h-16", "right-5");
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveClass("relative");
    expect(screen.getByTestId("sidebar-footer")).not.toContainElement(controls);
    // The button that was pressed is the same one afterwards: the keyboard's focus stays on it.
    const button = within(controls).getByRole("button", { name: "收起" });
    button.focus();
    rerender(<Sidebar {...props} collapsed />);
    expect(button).toHaveFocus();
    expect(order()).toEqual([controls, screen.getByTestId("sidebar-search")]);
    expect(controls).toHaveClass("self-center");
    expect(controls).not.toHaveClass("absolute");
    // A low window leaves less room under it, never out.
    expect(controls).toHaveClass("[@container_sidebar_(max-height:45rem)]:mb-1");
    rerender(<Sidebar {...props} />);
    expect(button).toHaveFocus();
  });

  it("the name and the lamp keep their width beside the layout controls", () => {
    render(
      <Sidebar
        activeId="home"
        onNavigate={vi.fn()}
        groups={groups}
        problem="还不能开始听写"
        controls={<button type="button">收起</button>}
      />,
    );
    const brand = screen.getByTestId("sidebar-brand");
    expect(within(brand).getByText("Voltip")).toHaveClass("shrink-0");
    // The padding around the lamp is for the pointer alone and takes no room from the row.
    expect(within(brand).getByTitle("还不能开始听写")).toHaveClass("shrink-0", "p-1", "-mx-1");
  });

  it("closes up the icon rail in a low window instead of leaving its buttons out", () => {
    render(
      <Sidebar
        activeId="home"
        onNavigate={vi.fn()}
        groups={groups}
        collapsed
        aside={<SidebarButton icon="chat" label="反馈" onClick={vi.fn()} />}
        footer={<SidebarButton icon="settings" label="设置" onClick={vi.fn()} />}
      />,
    );
    // Lower rows and gaps first, then the brand row and the footer.
    const low = "[@container_sidebar_(max-height:45rem)]:";
    const lower = "[@container_sidebar_(max-height:39rem)]:";
    expect(screen.getByRole("button", { name: "首页" })).toHaveClass(`${low}h-[2.45rem]`);
    expect(screen.getByTestId("sidebar-nav")).toHaveClass(`${low}gap-2`, `${lower}mt-1.5`);
    expect(screen.getByTestId("sidebar-brand")).toHaveClass(`${lower}h-12`);
    expect(screen.getByTestId("sidebar-footer")).toHaveClass(`${lower}gap-0`);
    // Nothing on the way from the panel to 反馈 hides it.
    for (const name of ["反馈", "设置"]) {
      let at: HTMLElement | null = screen.getByRole("button", { name });
      while (at !== null && at.tagName !== "NAV") {
        expect(at).not.toHaveClass("hidden");
        at = at.parentElement;
      }
    }
  });

  it("opens the command menu from a search field under the brand row, a square button in the rail", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const props = { activeId: "home", onNavigate: vi.fn(), groups, onSearch };
    const { rerender } = render(<Sidebar {...props} />);
    const search = screen.getByRole("button", { name: "搜索或输入命令 · Ctrl K" });
    expect(search).toHaveTextContent(/^搜索CtrlK$/);
    expect(within(search).getByLabelText("Ctrl K")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-brand").nextElementSibling).toBe(search);
    await user.click(search);
    expect(onSearch).toHaveBeenCalledOnce();
    rerender(<Sidebar {...props} collapsed />);
    const square = screen.getByRole("button", { name: "搜索或输入命令 · Ctrl K" });
    expect(square).toHaveTextContent(/^$/);
    expect(square).toHaveAttribute("title", "搜索或输入命令 · Ctrl K");
    // Without somewhere to go there is no field.
    rerender(<Sidebar activeId="home" onNavigate={vi.fn()} groups={groups} />);
    expect(screen.queryByTestId("sidebar-search")).toBeNull();
  });

  it("an entry says how what it leads to is doing, with the whole of it in its tooltip; the rail keeps the lamp", () => {
    const phones = [
      {
        title: "语音输入",
        items: [
          {
            id: "devices",
            label: "手机",
            icon: "phone" as const,
            state: { tone: "ok" as const, label: "已连接" },
            hint: "中继 · 已连接",
          },
        ],
      },
    ];
    const { rerender } = render(<Sidebar activeId="home" onNavigate={vi.fn()} groups={phones} />);
    const entry = screen.getByRole("button", { name: "手机 · 已连接" });
    expect(entry).toHaveAttribute("title", "中继 · 已连接");
    expect(within(entry).getByTestId("sidebar-item-state")).toHaveTextContent("已连接");
    // At a large text size the state is cut short, never the name or its glyph.
    expect(within(entry).getByText("手机")).toHaveClass("shrink-0", "flex-auto");
    expect(within(entry).getByTestId("sidebar-item-state")).toHaveClass("min-w-0");
    expect(entry.querySelector("svg")).toHaveClass("shrink-0");
    expect(entry.querySelector('[data-tone="ok"]')).toBeInTheDocument();
    rerender(<Sidebar activeId="home" onNavigate={vi.fn()} groups={phones} collapsed />);
    const rail = screen.getByRole("button", { name: "手机 · 已连接" });
    expect(rail).toHaveAttribute("title", "手机 · 已连接\n中继 · 已连接");
    expect(rail.querySelector('[data-tone="ok"]')).toBeInTheDocument();
  });

  it("regression: the panel floats with the glass surface, and its brand row drags the window", () => {
    const props = { activeId: "home", onNavigate: vi.fn(), groups: [] };
    const { rerender } = render(<Sidebar {...props} className="extra" />);
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav).toHaveClass(
      "extra",
      "rounded-panel",
      "border",
      "border-sidebar-edge",
      "bg-sidebar",
      "shadow-sidebar",
    );
    const brand = screen.getByTestId("sidebar-brand");
    expect(brand).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(brand).toHaveClass("h-16", "px-2");
    expect(brand).not.toHaveClass(TRAFFIC_LIGHTS_BRAND_INSET);
    // The lamp is a status, not a control.
    expect(brand.querySelector("button")).toBeNull();
    rerender(<Sidebar {...props} trafficLights />);
    expect(screen.getByTestId("sidebar-brand")).toHaveClass(
      "h-16",
      TRAFFIC_LIGHTS_BRAND_INSET,
      "pr-1",
    );
    expect(screen.getByTestId("sidebar-brand")).not.toHaveClass("px-2");
    // Floating over the page (the hover preview of a hidden sidebar): the window's shadow.
    rerender(<Sidebar {...props} floating />);
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveClass("shadow-win");
    expect(screen.getByRole("navigation", { name: "主导航" })).not.toHaveClass("shadow-sidebar");
  });
});

describe("Sidebar on macOS", () => {
  const props = { activeId: "home", onNavigate: vi.fn(), groups: [] };

  it("regression: the traffic lights get a slot of their own, clear of the brand", () => {
    // On macOS the red, yellow and green buttons crowded the app mark. From 0.1.1 the lights sit in the floating panel's brand row (trafficLightPosition x 32): they
    // end 84 px from the window's edge and the wordmark starts 16 px later, 100 px in, in px so the
    // 字号 setting cannot shrink it, without the mark (the Dock, the menu bar and the tray show it).
    const { rerender } = render(<Sidebar {...props} trafficLights />);
    const brand = screen.getByTestId("sidebar-brand");
    expect(brand).toHaveClass(TRAFFIC_LIGHTS_BRAND_INSET);
    expect(TRAFFIC_LIGHTS_CLEARANCE).toBe(100);
    // 100 px less the panel's 16 px margin and its 12 px padding.
    expect(TRAFFIC_LIGHTS_BRAND_INSET).toBe("pl-[72px]");
    expect(within(brand).queryByTestId("app-logo")).toBeNull();
    expect(within(brand).getByText("Voltip")).toBeInTheDocument();
    // Elsewhere the mark stays.
    rerender(<Sidebar {...props} />);
    expect(within(screen.getByTestId("sidebar-brand")).getByTestId("app-logo")).toBeInTheDocument();
  });

  it("regression: the collapsed rail holds the traffic lights instead of cutting through them", () => {
    // The lights are 52 px wide from x 32: on macOS the rail is 84 px, the lights with 16 px on
    // either side, and the brand row stays invisible under them.
    const { rerender } = render(<Sidebar {...props} collapsed trafficLights />);
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(nav.style.width).toBe(`${SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS}px`);
    expect(SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS).toBe(84);
    expect(screen.getByTestId("sidebar-brand")).toHaveClass("invisible");
    rerender(<Sidebar {...props} collapsed />);
    expect(screen.getByRole("navigation", { name: "主导航" }).style.width).toBe(
      `${SIDEBAR_RAIL_WIDTH}px`,
    );
  });

  it("regression: the layout controls stay clear of the traffic lights: across the row from them, and under them in the rail", () => {
    const controls = <button type="button">收起</button>;
    const { rerender } = render(<Sidebar {...props} trafficLights controls={controls} />);
    const group = screen.getByTestId("sidebar-controls");
    expect(group).toHaveClass("absolute", "right-2");
    expect(screen.getByTestId("sidebar-brand")).toHaveClass(TRAFFIC_LIGHTS_BRAND_INSET);
    rerender(<Sidebar {...props} trafficLights collapsed controls={controls} />);
    // The row of the lights is invisible and keeps its height; the button is under it, visible.
    const brand = screen.getByTestId("sidebar-brand");
    expect(brand).toHaveClass("invisible", "h-16");
    expect(brand.nextElementSibling).toBe(group);
    expect(brand).not.toContainElement(group);
    expect(group).not.toHaveClass("absolute");
    expect(group).toHaveClass("self-center");
  });
});

describe("ThemeSwitch", () => {
  it("regression: every choice has a glyph of its own, and none is another item's of the sidebar", () => {
    // 石墨 had the gauge of 今日用量, which stands in the same column.
    const { container, rerender } = render(<ThemeSwitch value="system" onChange={vi.fn()} />);
    const glyphs = THEME_CHOICES.map((choice) => {
      rerender(<ThemeSwitch value={choice} onChange={vi.fn()} />);
      return container.querySelector("button svg")?.getAttribute("data-icon");
    });
    expect(new Set(glyphs).size).toBe(THEME_CHOICES.length);
    for (const taken of [
      "gauge",
      "home",
      "history",
      "book",
      "sliders",
      "cpu",
      "phone",
      "chat",
      "settings",
    ])
      expect(glyphs).not.toContain(taken);
  });

  it("is a square footer button whose menu, above it, lists every choice and picks one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<ThemeSwitch value="light" onChange={onChange} />);
    expect(nextThemeChoice("light")).toBe("dark");
    expect(nextThemeChoice("graphite")).toBe("system");
    // 明亮 (the default) and its dark twin 暗黑 come first, then the glass pairs.
    expect(nextThemeChoice("system")).toBe("light");
    expect(nextThemeChoice("dark")).toBe("glass");
    expect(nextThemeChoice("glass")).toBe("glass_dark");
    expect(nextThemeChoice("deepsea")).toBe("warm");
    // The button says what is chosen; the glyph is the theme's.
    const button = screen.getByRole("button", { name: "主题 · 明亮" });
    expect(button).toHaveAttribute("title", "主题 · 明亮");
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    expect(button.querySelector("svg")).toHaveAttribute("data-icon", "sun");
    for (const cls of SIDEBAR_FOOTER_BUTTON_CLASS.split(" ")) expect(button).toHaveClass(cls);
    await user.click(button);
    const menu = screen.getByRole("menu", { name: "主题" });
    // It opens above the button: the button sits at the window's bottom edge.
    expect(menu).toHaveClass("bottom-full");
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((o) => o.textContent),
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
    // Each theme shows its own colours; following the system is no theme.
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((o) => o.querySelector<HTMLElement>("[data-theme]")?.dataset["theme"]),
    ).toEqual([undefined, ...THEME_CHOICES.slice(1)]);
    await user.click(within(menu).getByRole("menuitemradio", { name: "暖纸" }));
    expect(onChange).toHaveBeenLastCalledWith("warm");
    rerender(<ThemeSwitch value="glass_dark" onChange={onChange} />);
    expect(
      screen.getByRole("button", { name: "主题 · 夜空" }).querySelector("svg"),
    ).toHaveAttribute("data-icon", "nightSky");
    // Each theme has a glyph of its own.
    const glyphs = THEME_CHOICES.map((choice) => {
      rerender(<ThemeSwitch value={choice} onChange={onChange} />);
      return screen.getByTestId("theme-switch").querySelector("svg")?.dataset["icon"];
    });
    expect(new Set(glyphs).size).toBe(THEME_CHOICES.length);
    rerender(<ThemeSwitch value="system" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "主题 · 跟随系统" }));
    await user.click(screen.getByRole("menuitemradio", { name: "澄空" }));
    expect(onChange).toHaveBeenLastCalledWith("glass");
  });

  it("opens under its button where that stands at the window's upper edge", async () => {
    const user = userEvent.setup();
    render(<ThemeSwitch value="light" onChange={vi.fn()} side="bottom" />);
    await user.click(screen.getByRole("button", { name: "主题 · 明亮" }));
    expect(screen.getByRole("menu", { name: "主题" })).toHaveClass("top-full");
  });
});

describe("the sidebar's rows line up", () => {
  it("regression: every nav row has the same 40 px box, glyph inset and label gap", () => {
    render(
      <Sidebar
        activeId="home"
        onNavigate={vi.fn()}
        groups={[
          {
            title: "工作台",
            items: [
              { id: "home", label: "首页", icon: "home" },
              { id: "rules", label: "规则", icon: "sparkles", count: 6 },
            ],
          },
        ]}
      />,
    );
    expect(SIDEBAR_ROW_CLASS).toContain("h-nav");
    for (const name of [/首页/, /规则/]) {
      const row = screen.getByRole("button", { name });
      for (const cls of SIDEBAR_ROW_CLASS.split(" ")) expect(row).toHaveClass(cls);
      for (const cls of SIDEBAR_ROW_EXPANDED_CLASS.split(" ")) expect(row).toHaveClass(cls);
      expect(row.querySelector("svg")).toHaveAttribute("width", "18");
    }
  });
});

describe("Toolbar", () => {
  it("renders human-readable readouts with lamps, search button and right slot", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    render(
      <Toolbar
        title="首页"
        readouts={[
          { label: "引擎", value: "精确 · SenseVoice", lamp: "ok" },
          { label: "麦克风", value: "Fifine K669" },
          {
            label: "Bridge",
            value: "运行中 · 2 客户端",
            lamp: "ok",
            mono: true,
            title: "127.0.0.1:47823",
          },
        ]}
        onSearch={onSearch}
        right={<span>润色 · 开</span>}
      />,
    );
    expect(screen.getByRole("heading", { name: "首页" })).toBeInTheDocument();
    expect(screen.getByText("精确 · SenseVoice")).toBeInTheDocument();
    expect(screen.getByTitle("127.0.0.1:47823")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /搜索或输入命令/ }));
    expect(onSearch).toHaveBeenCalled();
    expect(screen.getByText("润色 · 开")).toBeInTheDocument();
    render(<Toolbar title="无搜索" />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("Sidebar · an item that waits for the user", () => {
  const groups = [
    {
      title: "工作台",
      items: [
        {
          id: "rules",
          label: "规则",
          icon: "sparkles" as const,
          count: 3,
          attention: "有待确认的规则",
        },
        { id: "dictionary", label: "词典", icon: "book" as const, count: 2 },
      ],
    },
  ];

  it("puts a named amber dot before the count; the rail puts it on the glyph and in the name", () => {
    const { rerender } = render(<Sidebar activeId="rules" onNavigate={vi.fn()} groups={groups} />);
    const rules = screen.getByRole("button", { name: /^规则/ });
    const dot = within(rules).getByRole("img", { name: "有待确认的规则" });
    expect(dot).toHaveAttribute("data-tone", "warn");
    expect(rules).toHaveTextContent(/^规则3$/);
    expect(within(screen.getByRole("button", { name: /^词典/ })).queryByRole("img")).toBeNull();
    rerender(<Sidebar activeId="rules" onNavigate={vi.fn()} groups={groups} collapsed />);
    const rail = screen.getByRole("button", { name: "规则 · 3 · 有待确认的规则" });
    expect(rail).toHaveAttribute("title", "规则 · 3 · 有待确认的规则");
    expect(rail.querySelector('[data-tone="warn"]')).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("button", { name: "词典 · 2" })).toBeInTheDocument();
  });
});
