import {
  OVERLAY_FIXED_WAVES,
  OVERLAY_WAVES,
  type OverlayWave,
  defaultEngineSettings,
  defaultOverlayStyle,
  zhT,
} from "@voltip/shared";
import { MOCK_ENGINE_BUILTIN, MockBackend } from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";
import { ownColor } from "./OverlayPart";

const group = (name: string) => screen.findByRole("radiogroup", { name });
const radio = async (name: string, choice: string) =>
  within(await group(name)).getByRole("radio", { name: choice });

/** The section, with the look a test starts from. */
function open(style: Partial<ReturnType<typeof defaultOverlayStyle>> = {}, overlay?: "top") {
  return renderApp({
    path: "/settings/appearance",
    backend: new MockBackend({
      settings: {
        overlay_style: { ...defaultOverlayStyle(), ...style },
        ...(overlay === undefined ? {} : { overlay }),
      },
    }),
  });
}

const pill = () => within(screen.getByTestId("overlay-preview-pill"));

describe("Settings · 悬浮窗", () => {
  it("previews the pill itself in the chosen look, for each of the three things a take is for", async () => {
    const user = userEvent.setup();
    const { backend } = open();
    const preview = await screen.findByTestId("overlay-preview");
    expect(preview).toHaveAccessibleName("悬浮窗预览");
    const shown = screen.getByTestId("overlay-preview-pill");
    expect(pill().getByText(/下周三之前把安装包发给测试同学/)).toBeInTheDocument();
    expect(pill().getByTestId("pill-box")).toBeInTheDocument();
    // A picture: nothing in it takes the focus or a click, and a reader does not read it.
    expect(shown).toHaveAttribute("inert");
    expect(shown).toHaveAttribute("aria-hidden", "true");

    await user.click(await radio("预览内容", "翻译"));
    expect(pill().getByText(/明天的会改到下午三点/)).toBeInTheDocument();
    await user.click(await radio("预览内容", "AI 助手"));
    expect(pill().getByText(/把这段话改得更简短一些/)).toBeInTheDocument();
    // What the preview shows is not a setting.
    expect(backend.peek().settings.overlay_style).toEqual(defaultOverlayStyle());

    await user.click(await radio("样式", "只有波形"));
    await waitFor(() => {
      expect(pill().queryByTestId("pill-box")).toBeNull();
    });
    expect(pill().getByTestId("pill-capsule")).toBeInTheDocument();
  });

  // The picture said 预览 of words that are the take's text, and drew a preview in their colour.
  it("regression: the words of the picture have the tag and the colour the pill would give them", async () => {
    const builtIn = {
      asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
      llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
    };
    const backend = new MockBackend({ builtIn });
    renderApp({ path: "/settings/appearance", backend });
    await screen.findByTestId("overlay-preview");
    expect(backend.peek().engines).toMatchObject({ preview_source: "cloud" });
    const words = () => pill().getByTestId("pill-live-committed");
    expect(pill().getByTestId("pill-live-tag")).toHaveTextContent(/^预览$/);
    expect(words()).toHaveClass("text-pill-muted");
    // 边说边识别: each sentence is the take's text once it is said. A translation runs whole.
    await act(async () => {
      await backend.invoke("settings_set_engines", {
        engines: { ...backend.peek().settings.engines, output_mode: "streaming_final" },
      });
    });
    await waitFor(() => {
      expect(pill().queryByTestId("pill-live-tag")).toBeNull();
    });
    expect(words()).not.toHaveClass("text-pill-muted");
    await userEvent.setup().click(await radio("预览内容", "翻译"));
    expect(pill().getByTestId("pill-live-tag")).toHaveTextContent(/^预览$/);
    expect(words()).toHaveClass("text-pill-muted");
  });

  it("the preview hangs from the top when the pill does", async () => {
    open({}, "top");
    expect(await screen.findByTestId("overlay-preview-pill")).toHaveClass("top-5");
  });

  it("a waveform is chosen by its picture; one with colours of its own leaves no colour to choose", async () => {
    const user = userEvent.setup();
    const { backend } = open({ color: "green" });
    const waves = await group("波形");
    expect(within(waves).getAllByRole("radio")).toHaveLength(OVERLAY_WAVES.length);
    expect(within(waves).getByRole("radio", { name: "随声变色" })).toBeChecked();
    await user.click(within(waves).getByRole("radio", { name: "日落" }));
    await waitFor(() => {
      expect(screen.queryByRole("radiogroup", { name: "颜色" })).toBeNull();
    });
    expect(screen.queryByTestId("overlay-own-color")).toBeNull();
    // The colour is kept for a waveform that takes one.
    expect(backend.peek().settings.overlay_style).toMatchObject({ wave: "sunset", color: "green" });
    await user.click(within(waves).getByRole("radio", { name: "细密条" }));
    expect(await radio("颜色", "绿色")).toBeChecked();
  });

  it("the waveforms stand in two groups, those that take a colour and those with their own, the default first", async () => {
    const user = userEvent.setup();
    const { backend } = open({ color: "green" });
    const waves = await group("波形");
    const names = (title: string) =>
      within(within(waves).getByRole("group", { name: title }))
        .getAllByRole("radio")
        .map((tile) => tile.getAttribute("aria-label"));
    const named = (list: readonly OverlayWave[]) =>
      list.map((wave) => zhT.t(`settings.appearance.overlayStyle.waves.${wave}`));
    const takes = OVERLAY_WAVES.filter((wave) => !OVERLAY_FIXED_WAVES.includes(wave));
    expect(names("可选颜色")).toEqual(named(takes));
    expect(names("自带配色")).toEqual(named(OVERLAY_FIXED_WAVES));
    expect(names("可选颜色")[0]).toBe("随声变色");
    // Seven to a group: all in one row or four and three, so that none is left in a row by itself.
    for (const set of within(waves).getAllByRole("group")) {
      expect(within(set).getAllByRole("radio")).toHaveLength(7);
      const grid = within(set).getAllByRole("radio")[0]?.parentElement;
      expect(grid).toHaveClass("grid-cols-4", "@min-[56rem]:grid-cols-7");
    }
    expect(within(waves).getByRole("radio", { name: "随声变色" })).toHaveTextContent("默认");
    expect(within(waves).getAllByText("默认")).toHaveLength(1);
    // Glass, metal and the prism have their own: there is no colour to choose, and it is kept.
    for (const [name, wave] of [
      ["琉璃", "liuli"],
      ["紫金", "plumgold"],
      ["棱光", "prism"],
    ] as const) {
      await user.click(within(waves).getByRole("radio", { name }));
      await waitFor(() => {
        expect(backend.peek().settings.overlay_style).toMatchObject({ wave, color: "green" });
      });
      expect(screen.queryByRole("radiogroup", { name: "颜色" })).toBeNull();
      expect(pill().getByTestId("level-wave")).toHaveAttribute("data-wave", wave);
    }
  });

  it("ink is one of the grounds: the preview and the pictures of the waveforms are on it", async () => {
    const user = userEvent.setup();
    const { backend } = open({ wave: "prism" });
    const grounds = await group("明暗");
    expect(
      within(grounds)
        .getAllByRole("radio")
        .map((choice) => choice.textContent),
    ).toEqual(["跟随主题", "浅色", "深色", "墨色"]);
    await user.click(within(grounds).getByRole("radio", { name: "墨色" }));
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style).toEqual({
        ...defaultOverlayStyle(),
        wave: "prism",
        surface: "ink",
      });
    });
    expect(screen.getByTestId("overlay-preview-pill")).toHaveAttribute("data-theme", "glass_dark");
    expect(pill().getByTestId("pill-capsule")).toHaveClass("pill-ink", "pill-ink-prism");
    expect(pill().getByTestId("pill-box")).toHaveClass("pill-ink-box");
    const waves = await group("波形");
    for (const tile of within(waves).getAllByRole("radio"))
      expect(tile.querySelector(".pill-ink-tokens")).not.toBeNull();
    await user.click(within(grounds).getByRole("radio", { name: "浅色" }));
    await waitFor(() => {
      expect(document.querySelector(".pill-ink-tokens")).toBeNull();
    });
  });

  // In 晨曦 with an ink ground it showed coral, orchid and blue-violet beside waveforms in blue,
  // violet and green.
  it("the colour of each mode is shown as the overlay's own theme has it", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/settings/appearance",
      mock: { settings: { theme: "dawn", follow_system_theme: false } },
    });
    const modes = (await radio("颜色", "跟随模式")).querySelector("[data-theme]");
    expect(modes).toHaveAttribute("data-theme", "dawn");
    const grounds = await group("明暗");
    await user.click(within(grounds).getByRole("radio", { name: "墨色" }));
    await waitFor(() => {
      expect(modes).toHaveAttribute("data-theme", "glass_dark");
    });
    await user.click(within(grounds).getByRole("radio", { name: "深色" }));
    await waitFor(() => {
      expect(modes).toHaveAttribute("data-theme", "dusk");
    });
  });

  // 2026-12-26: on opening 通用与外观, all 14 waveforms were drawn over a screen away
  // and the example clock went on ticking at 30 Hz even after scrolling away.
  it("regression: prepare the waveforms just ahead of scrolling and stop the voice when away", async () => {
    const set = vi.spyOn(window, "setInterval");
    const clear = vi.spyOn(window, "clearInterval");
    let notice: ((near: boolean) => void) | undefined;
    const stop = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          report: (entries: { isIntersecting: boolean }[]) => void,
          readonly options?: IntersectionObserverInit,
        ) {
          if (options?.root) notice = (near) => report([{ isIntersecting: near }]);
        }
        observe = () => undefined;
        disconnect = () => {
          if (this.options?.root) stop();
        };
      },
    );
    try {
      const { unmount } = open();
      const waves = await group("波形");
      const pictures = () => within(waves).queryAllByTestId("level-wave");
      const timer = () => set.mock.calls.findIndex(([, ms]) => ms === 1000 / 30);
      // 2026-12-28: the offscreen example's own pill-wave still forced a 41 ms
      // layout during setup. Keep the keyboard controls and defer the drawing.
      const example = screen.getByTestId("overlay-preview");
      expect(within(example).getByRole("radiogroup")).toBeInTheDocument();
      expect(within(example).queryByTestId("overlay-preview-pill")).toBeNull();
      expect(pictures()).toHaveLength(0);
      expect(timer()).toBe(-1);
      act(() => notice?.(true));
      expect(within(example).getByTestId("overlay-preview-pill")).toBeInTheDocument();
      expect(pictures()).toHaveLength(OVERLAY_WAVES.length);
      expect(timer()).toBeGreaterThanOrEqual(0);
      act(() => notice?.(false));
      expect(clear).toHaveBeenCalledWith(set.mock.results[timer()]?.value);
      expect(pictures()).toHaveLength(OVERLAY_WAVES.length);
      unmount();
      expect(stop).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Frame samples on a tall display and after a jump with the scroll bar showed the tile
  // boxes one frame before their pictures, while IntersectionObserver was still waiting.
  it.each(["tall", "jump"])("regression: ready at the first visible frame (%s)", async (mode) => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    try {
      const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
      const visible = new DOMRect(0, 100, 750, 900);
      rect.mockReturnValue(mode === "tall" ? visible : new DOMRect(0, 2000, 750, 900));
      open();
      const waves = await group("波形");
      expect(within(waves).queryAllByTestId("level-wave")).toHaveLength(
        mode === "tall" ? OVERLAY_WAVES.length : 0,
      );
      if (mode === "jump") {
        rect.mockReturnValue(visible);
        fireEvent.scroll(screen.getByTestId("settings-content"));
      }
      expect(within(waves).queryAllByTestId("level-wave")).toHaveLength(OVERLAY_WAVES.length);
      expect(screen.getByTestId("overlay-preview-pill")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a keyboard jump paints all the tiles even before the observer reports scrolling", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    try {
      renderApp({ path: "/settings-window/general?focus=overlay_wave" });
      const waves = await group("波形");
      expect(within(waves).getAllByTestId("level-wave")).toHaveLength(OVERLAY_WAVES.length);
      expect(waves).toContainElement(document.activeElement as HTMLElement);
      await userEvent.setup().keyboard("{ArrowRight}");
      expect(within(waves).getByRole("radio", { checked: true })).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("only the chosen waveform and the one pointed at move", async () => {
    const drawn = new Map<Element, number>();
    const nothing = () => undefined;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const context = {
        setTransform: nothing,
        getTransform: () => ({ a: 1 }),
        clearRect: () => drawn.set(this, (drawn.get(this) ?? 0) + 1),
        beginPath: nothing,
        roundRect: nothing,
        fill: nothing,
        createLinearGradient: () => ({ addColorStop: nothing }),
      };
      return context as unknown as null;
    });
    const user = userEvent.setup();
    open();
    const waves = await group("波形");
    const frames = (name: string) => {
      const canvas = within(waves).getByRole("radio", { name }).querySelector("canvas");
      return canvas === null ? 0 : (drawn.get(canvas) ?? 0);
    };
    await waitFor(() => {
      expect(frames("随声变色")).toBeGreaterThan(5);
    });
    expect(frames("细密条")).toBe(1);
    await user.hover(within(waves).getByRole("radio", { name: "细密条" }));
    await waitFor(() => {
      expect(frames("细密条")).toBeGreaterThan(5);
    });
    expect(frames("粗圆条")).toBe(1);
  });

  it("a colour of one's own is typed or picked, checked, and stays at hand", async () => {
    const user = userEvent.setup();
    const { backend } = open();
    await user.click(await screen.findByRole("button", { name: "自定义颜色" }));
    const panel = screen.getByRole("dialog", { name: "自定义颜色" });
    const field = within(panel).getByRole("textbox", { name: "颜色值" });
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, "红色{Enter}");
    expect(within(panel).getByText(/请输入 #RRGGBB 格式的颜色值/)).toBeInTheDocument();
    expect(field).toBeInvalid();
    expect(backend.peek().settings.overlay_style).toEqual(defaultOverlayStyle());

    await user.clear(field);
    expect(within(panel).queryByText(/请输入 #RRGGBB/)).toBeNull();
    await user.type(field, "E7B{Enter}");
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style?.color).toBe("#ee77bb");
    });
    expect(screen.queryByRole("dialog", { name: "自定义颜色" })).toBeNull();
    expect(await radio("颜色", "自定义 · #ee77bb")).toBeChecked();

    // Another colour, and back: the panel opens with the last one.
    await user.click(await radio("颜色", "蓝色"));
    await waitFor(() => {
      expect(screen.queryByRole("radio", { name: /自定义 · / })).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "自定义颜色" }));
    expect(screen.getByRole("textbox", { name: "颜色值" })).toHaveValue("#ee77bb");
    fireEvent.change(screen.getByLabelText("选取颜色"), { target: { value: "#12a594" } });
    expect(screen.getByRole("textbox", { name: "颜色值" })).toHaveValue("#12a594");
    await user.click(screen.getByRole("button", { name: "使用此颜色" }));
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style?.color).toBe("#12a594");
    });
  });

  it("the arrow keys choose among the colours", async () => {
    const user = userEvent.setup();
    const { backend } = open({ color: "purple" });
    (await radio("颜色", "紫色")).focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style?.color).toBe("green");
    });
    expect(await radio("颜色", "绿色")).toHaveFocus();
  });

  it("background, size and text are saved with the rest of the look", async () => {
    const user = userEvent.setup();
    const { backend } = open({ wave: "fine" });
    await user.click(await radio("明暗", "深色"));
    await user.click(await radio("大小", "大"));
    await user.click(await radio("文字", "只显示一行"));
    await waitFor(() => {
      expect(backend.peek().settings.overlay_style).toEqual({
        ...defaultOverlayStyle(),
        wave: "fine",
        surface: "dark",
        size: "large",
        text: "line",
      });
    });
    // The pill has the ground of 深色, whatever the theme.
    expect(screen.getByTestId("overlay-preview-pill")).toHaveAttribute("data-theme", "dark");
  });

  it("says whether a result stays, and leads to where that is set", async () => {
    const user = userEvent.setup();
    open();
    const part = (await screen.findByTestId("overlay-preview")).closest("[data-part]");
    if (!(part instanceof HTMLElement)) throw new Error("the section");
    // docs/dictation.md §2: by default the pill closes at once.
    const row = within(part).getByRole("button", { name: /写入后保留提示/ });
    expect(row).toHaveTextContent("关");
    await user.click(row);
    expect(await screen.findByRole("switch", { name: "写入后保留提示" })).toBeVisible();
    expect(screen.queryByTestId("overlay-preview")).toBeNull();
  });

  it("names how long a result stays once it is kept", async () => {
    renderApp({
      path: "/settings/appearance",
      backend: new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), done_dwell_ms: 1500 } },
      }),
    });
    const part = (await screen.findByTestId("overlay-preview")).closest("[data-part]");
    if (!(part instanceof HTMLElement)) throw new Error("the section");
    expect(within(part).getByRole("button", { name: /写入后保留提示/ })).toHaveTextContent(
      "1.5 秒",
    );
  });

  it("ownColor reads six or three digits, with or without the #", () => {
    expect(["#12A594", " 12a594 ", "#1af", "1AF"].map(ownColor)).toEqual([
      "#12a594",
      "#12a594",
      "#11aaff",
      "#11aaff",
    ]);
    expect(["", "#", "#12", "#12345", "red", "#gggggg", "#12a59400"].map(ownColor)).toEqual(
      Array.from({ length: 7 }, () => undefined),
    );
  });
});
