// The AI 润色 chip of the title bar (docs/frontend.md §4, docs/dictation.md §3.19): on every page,
// with the switch, the preset and, beside a page's title, the model.
import { type EngineSettings, defaultEngineSettings } from "@voltip/shared";
import { MockBackend, type MockBackendOptions } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

const bar = () => within(screen.getByTestId("title-bar"));
const chip = () => bar().getByTestId("polish-chip");
const toggle = () => bar().getByTestId("polish-toggle");
const drawn = () => within(toggle()).getByTestId("polish-switch");

function backendWith(engines: Partial<EngineSettings>, options: MockBackendOptions = {}) {
  return new MockBackend({
    ...options,
    settings: { engines: { ...defaultEngineSettings(), ...engines } },
  });
}

const RETIRED: MockBackendOptions = { builtinRefine: false };

describe("the AI 润色 chip on the home page", () => {
  it("regression: Home keeps the same polish switch, preset and model as History and shares them with its services card", async () => {
    // On the home page the polish could only be turned on or off in a card at the end of the page.
    const user = userEvent.setup();
    const { backend } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await screen.findByText(/^可以开始听写/);
    expect(screen.getByTestId("title-bar")).toHaveAttribute("data-slim", "false");
    expect(chip()).toHaveAttribute("data-size", "regular");
    expect(chip()).toHaveClass("desktop-switches", "h-12");
    expect(
      within(chip())
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["AI 润色 · 开/关", "润色预设：校对", "AI 润色模型：qwen3.8-27b"]);
    const model = bar().getByTestId("polish-model");
    expect(model).toHaveTextContent("qwen3.8-27b");
    expect(screen.getByTestId("home-refine-model")).toHaveTextContent("qwen3.8-27b");
    expect(screen.getByTestId("home-refine-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("home-preset")).toBeInTheDocument();
    expect(drawn()).toHaveAttribute("data-state", "on");
    await user.click(toggle());
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_enabled).toBe(false);
    });
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(drawn()).toHaveAttribute("data-state", "off");
    // One state: the card's switch follows.
    expect(within(screen.getByTestId("home-refine-toggle")).getByRole("switch")).not.toBeChecked();
    await user.click(bar().getByTestId("polish-preset"));
    await user.click(bar().getByRole("menuitemradio", { name: "提示词优化" }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.refine_preset).toBe("prompt");
    });
    expect(bar().getByTestId("polish-preset-name")).toHaveTextContent("提示词优化");
    // Navigation keeps the controls, their placement and the selected preset.
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    expect(chip()).toHaveAttribute("data-size", "regular");
    expect(chip()).toHaveClass("h-12");
    expect(bar().getByTestId("polish-model")).toBe(model);
    expect(bar().getByTestId("polish-preset-name")).toHaveTextContent("提示词优化");
  });

  it("stands after a new version while the sidebar is hidden, and stays under a dialog", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp();
    await screen.findByRole("heading", { name: "首页", level: 1 });
    act(() => {
      backend.simulateUpdate({ state: "available", version: "0.4.0", current: "0.3.3" });
    });
    await user.keyboard("{Control>}b{/Control}");
    const badge = bar().getByTestId("update-badge");
    const quick = bar().getByTestId("quick-switches");
    expect(badge.nextElementSibling).toBe(quick);
    expect(quick.nextElementSibling).toBe(chip());
    expect(bar().getByRole("button", { name: /^显示侧栏/ })).toBeInTheDocument();
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "设置" });
    expect(chip()).toHaveAttribute("data-size", "regular");
    expect(bar().getByTestId("polish-model")).toBeInTheDocument();
  });

  it("the setup guide and the overlay sheet have none", async () => {
    for (const path of ["/onboarding", "/overlay"]) {
      const { unmount } = renderApp({ path });
      await screen.findByTestId("title-bar");
      expect(screen.queryByTestId("polish-chip")).toBeNull();
      unmount();
    }
  });
});

describe("the small switch of the AI 润色 chip", () => {
  it("is a picture in the colours of the other switches; the button around it is the control", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/history" });
    await screen.findByRole("heading", { name: "历史记录", level: 1 });
    expect(drawn()).toHaveAttribute("aria-hidden", "true");
    expect(drawn()).toHaveClass("w-[30px]", "h-[18px]", "bg-accent-fill");
    expect(drawn().firstElementChild).toHaveClass("bg-thumb-on");
    // A click on the picture turns the polish off.
    await user.click(drawn());
    await waitFor(() => {
      expect(drawn()).toHaveAttribute("data-state", "off");
    });
    expect(drawn()).toHaveClass("bg-switch-off");
    expect(drawn().firstElementChild).toHaveClass("bg-thumb");
    expect(within(chip()).queryByRole("switch")).toBeNull();
  });
});

describe("the AI 润色 chip while the polish does not run", () => {
  it.each(["/", "/history"])(
    "regression: on %s it says 需要设置 where only a dot's colour did, and leads to the services",
    async (path) => {
      const user = userEvent.setup();
      const { backend } = renderApp({ path, backend: backendWith({}, RETIRED) });
      const setup = await bar().findByRole("button", { name: "需要设置 · AI 润色" });
      expect(chip()).toHaveAttribute("data-size", "regular");
      expect(bar().getByTestId("polish-model").closest(".hidden")).toHaveClass(
        "hidden",
        "[@container_titlebar_(min-width:78rem)]:contents",
      );
      expect(setup).toHaveTextContent(/^需要设置$/);
      expect(setup).toHaveClass("text-warning");
      expect(setup.title).toContain("内置 AI 润色已停止提供");
      expect(drawn()).toHaveAttribute("data-state", "warn");
      expect(drawn()).toHaveClass("bg-warning-fill");
      // A button of its own over the room the switch's button leaves for it, not one in another.
      expect(toggle()).not.toContainElement(setup);
      expect(within(toggle()).getByTestId("polish-setup-room")).toHaveClass("invisible");
      expect(within(toggle()).getByTestId("polish-setup-room")).toHaveTextContent("需要设置");
      expect(within(toggle()).getByTestId("polish-setup-room")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      // The switch still switches: off, nothing is asked for.
      await user.click(toggle());
      await waitFor(() => {
        expect(drawn()).toHaveAttribute("data-state", "off");
      });
      expect(bar().queryByTestId("polish-setup")).toBeNull();
      await user.click(toggle());
      await user.click(await bar().findByTestId("polish-setup"));
      expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
      expect(backend.peek().settings.engines.refine_enabled).toBe(true);
    },
  );

  it("leads to the form of the chosen service that lacks its key", async () => {
    const user = userEvent.setup();
    renderApp({ backend: backendWith({ llm_provider: "groq" }) });
    const setup = await bar().findByTestId("polish-setup");
    expect(setup).toHaveAttribute("title", "Groq：缺少密钥");
    await user.click(setup);
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
  });

  it("says that 边说边输入 is not polished, and a fallback model, in the switch itself: there is nothing to set up", async () => {
    const live = renderApp({
      path: "/history",
      backend: new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
        engines: { effective_output_mode: "live_inject" },
      }),
    });
    const said = await bar().findByTestId("polish-state");
    expect(said).toHaveTextContent(/^边说边输入时不润色$/);
    expect(said).toHaveClass("text-warning", "truncate");
    expect(toggle()).toContainElement(said);
    expect(toggle()).toHaveAttribute("title", "AI 润色 · 边说边输入时不润色 · 点击关闭");
    expect(bar().queryByTestId("polish-setup")).toBeNull();
    expect(drawn()).toHaveAttribute("data-state", "warn");
    live.unmount();

    const backend = backendWith(
      {
        llm_provider: "groq",
        llm_fallback: {
          enabled: true,
          on_outage: true,
          models: [{ provider: "aliyun", model: "qwen-plus" }],
        },
      },
      {
        ...RETIRED,
        providerKeys: [
          { provider: "groq", kind: "llm" },
          { provider: "aliyun", kind: "llm" },
        ],
      },
    );
    renderApp({ path: "/history", backend });
    await screen.findByRole("heading", { name: "历史记录", level: 1 });
    await waitFor(() => {
      expect(drawn()).toHaveAttribute("data-state", "on");
    });
    expect(bar().queryByTestId("polish-state")).toBeNull();
    act(() => {
      backend.simulateQuotaExhausted("llm", Date.now() + 3_600_000);
    });
    expect(await bar().findByTestId("polish-state")).toHaveTextContent(/^备用模型接替中$/);
  });

  it("says nothing before the core has reported", async () => {
    const backend = backendWith({}, RETIRED);
    vi.spyOn(backend, "getState").mockReturnValue(new Promise(() => undefined));
    renderApp({ path: "/history", backend });
    await screen.findByTestId("title-bar");
    expect(bar().queryByTestId("polish-setup")).toBeNull();
    expect(bar().queryByTestId("polish-state")).toBeNull();
  });
});

describe("the AI 润色 chip in a narrow window", () => {
  /** The width of the header, in rem of the type-size setting, up to which the preset's name is
   *  left out. */
  const nameLeavesAt = () => {
    const name = bar().getByTestId("polish-preset-name").className;
    const at = /\[@container_titlebar_\(max-width:(\d+)rem\)\]:hidden/.exec(name)?.[1];
    return at === undefined ? 0 : Number(at);
  };

  it("leaves out the preset's name first, then cuts the state short, and never the switch", async () => {
    renderApp({
      path: "/history",
      backend: new MockBackend({
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
        engines: { effective_output_mode: "live_inject" },
      }),
    });
    const said = await bar().findByTestId("polish-state");
    // The columns of the button: only the state's may be narrower than what stands in it, so that
    // is all the button can lose; the header's title goes before the switch does.
    expect([...toggle().children]).toEqual([
      toggle().querySelector("svg"),
      within(toggle()).getByTestId("polish-toggle-label"),
      said,
      drawn(),
    ]);
    expect(toggle()).toHaveClass("grid", "grid-cols-[auto_auto_minmax(0,auto)_auto]");
    expect(said).toHaveClass("truncate");
    // The preset gives way long before the state, down to its arrow, which names it on hover.
    const slot = bar().getByTestId("polish-preset-slot");
    expect(slot).toHaveClass("shrink-[999]", "grid-cols-[minmax(calc(1rem+12px),auto)]");
    expect(bar().getByTestId("polish-preset-name")).toHaveClass("min-w-0", "truncate");
    expect(bar().getByTestId("polish-preset")).toHaveAttribute("title", "润色预设：校对");
    expect(nameLeavesAt()).toBeGreaterThan(0);
  });

  it("leaves room for longer status text at the same widths on Home and History", async () => {
    const widths: Record<string, number> = {};
    for (const path of ["/", "/history"])
      for (const [state, backend] of [
        ["ready", backendWith({})],
        ["setup", backendWith({}, RETIRED)],
        [
          "live",
          new MockBackend({
            settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
            engines: { effective_output_mode: "live_inject" },
          }),
        ],
      ] as const) {
        const { unmount } = renderApp({ path, backend });
        await waitFor(() => {
          expect(drawn()).toHaveAttribute("data-state", state === "ready" ? "on" : "warn");
        });
        widths[`${path} ${state}`] = nameLeavesAt();
        unmount();
      }
    // The switch remains available as the preset's name makes room for longer messages.
    expect(widths["/history ready"]).toBeLessThan(widths["/history setup"] ?? 0);
    expect(widths["/history setup"]).toBeLessThan(widths["/history live"] ?? 0);
    expect(widths["/history live"]).toBeLessThan(59);
    expect(widths["/ ready"]).toBe(38);
    expect(widths["/ setup"]).toBe(44);
    expect(widths["/ live"]).toBe(53);
    for (const state of ["ready", "setup", "live"]) {
      expect(widths[`/ ${state}`]).toBe(widths[`/history ${state}`]);
    }
  });

  it("says it in the other languages as well", async () => {
    const { unmount } = renderApp({
      path: "/history",
      backend: new MockBackend({ ...RETIRED, settings: { locale: "en" } }),
    });
    expect(await bar().findByRole("button", { name: "Needs setup · AI Polish" })).toHaveTextContent(
      /^Needs setup$/,
    );
    unmount();
    renderApp({
      path: "/history",
      backend: new MockBackend({ ...RETIRED, settings: { locale: "zh-tw" } }),
    });
    expect(await bar().findByRole("button", { name: "需要設定 · AI 潤飾" })).toBeInTheDocument();
  });
});
