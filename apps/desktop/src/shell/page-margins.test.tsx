import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { GUTTER_VAR, PAGE_MARGINS, useScrollGutter } from "./page-margins";

describe("a page beside its scroll bar", () => {
  // On a page change the same <main> kept the previous page's scroll offset, hiding
  // the first rows beneath the title. The two model tabs also share this scroll area.
  it("regression: changing pages starts at the top left of the same scroll area", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByTestId("page-home");
    const area = screen.getByRole("main");
    const nav = within(screen.getByTestId("sidebar-nav"));
    for (const [button, page] of [
      [nav.getByRole("button", { name: /^历史记录/ }), "page-history"],
      [nav.getByRole("button", { name: "AI 与模型" }), "page-speech"],
    ] as const) {
      area.scrollTop = 360;
      area.scrollLeft = 15;
      await user.click(button);
      await screen.findByTestId(page);
      expect(screen.getByRole("main")).toBe(area);
      expect(area.scrollTop).toBe(0);
      expect(area.scrollLeft).toBe(0);
    }
    area.scrollTop = 220;
    await user.click(screen.getByRole("tab", { name: "润色与问答模型" }));
    await screen.findByTestId("page-ai");
    expect(area.scrollTop).toBe(0);
  });

  it.each([
    ["sidebar-settings", "设置"],
    ["sidebar-feedback", "反馈"],
  ])("regression: %s keeps the main scroll position while open and on return", async (id, name) => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    await screen.findByTestId("page-speech");
    const area = screen.getByRole("main");
    area.scrollTop = 240;
    await user.click(screen.getByTestId(id));
    await screen.findByRole("dialog", { name });
    expect(screen.getByTestId("page-background")).toBe(area);
    expect(area.scrollTop).toBe(240);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("main")).toBe(area));
    expect(area.scrollTop).toBe(240);
  });

  it("regression: a same-page model link and clearing its anchor leave the target in view", async () => {
    let request: ((payload: unknown) => void) | undefined;
    renderApp({
      path: "/ai",
      traySource: {
        available: () => true,
        listen(handler) {
          request = handler;
          return Promise.resolve(() => {
            request = undefined;
          });
        },
      },
    });
    const area = await screen.findByRole("main");
    const row = await screen.findByTestId("fallback-llm");
    area.scrollTop = 65;
    // jsdom has no layout. Simulate the position the browser reaches at the anchor.
    const before: number[] = [];
    row.scrollIntoView = () => {
      before.push(area.scrollTop);
      area.scrollTop = 510;
    };
    act(() => {
      request?.({ action: "navigate", path: "/ai?focus=fallback" });
    });
    await waitFor(() => {
      expect(within(row).getByRole("switch", { name: "额度用完后改用备用模型" })).toHaveFocus();
    });
    expect(before).toEqual([65]);
    expect(area.scrollTop).toBe(510);
  });

  // In a 2000 px window, a 1600 px Home and a 1440 px History moved each edge
  // by 80 px. All eight destinations now take their column from the shell.
  it.each([
    ["/", "page-home"],
    ["/history", "page-history"],
    ["/dictionary", "page-dictionary"],
    ["/rules", "page-rules"],
    ["/speech", "page-models"],
    ["/ai", "page-models"],
    ["/devices", "page-devices"],
    ["/usage", "page-usage"],
  ])("regression: %s uses the same column as the persistent heading", async (path, id) => {
    renderApp({ path });
    const page = await screen.findByTestId(id);
    expect(page.parentElement).toBe(screen.getByRole("main"));
    expect(page).toHaveClass("desktop-page", "mx-auto", "w-full", "max-w-(--desktop-page-width)");
    expect([...page.classList].filter((c) => c.startsWith("max-w-"))).toEqual([
      "max-w-(--desktop-page-width)",
    ]);
    expect(screen.getByTestId("title-bar")).toHaveClass("desktop-heading");
  });

  // Every page but the home page moved about 9 px to the left when its scroll bar came.
  it.each([
    ["/", "page-home"],
    ["/history", "page-history"],
    ["/dictionary", "page-dictionary"],
    ["/rules", "page-rules"],
    ["/speech", "page-models"],
    ["/ai", "page-models"],
    ["/devices", "page-devices"],
    ["/usage", "page-usage"],
    ["/onboarding", "onboarding"],
    ["/no-such-page", "page-notfound"],
  ])(
    "regression: %s keeps the scroll bar's room and counts it in its right margin",
    async (path, id) => {
      renderApp({ path });
      const page = await screen.findByTestId(id);
      expect(screen.getByRole("main")).toHaveClass("overflow-auto", "[scrollbar-gutter:stable]");
      for (const name of PAGE_MARGINS.split(" ")) expect(page).toHaveClass(name);
    },
  );

  it("regression: the settings do the same", async () => {
    renderApp({ path: "/settings/general" });
    const content = await screen.findByTestId("settings-content");
    expect(content).toHaveClass("[scrollbar-gutter:stable]", ...PAGE_MARGINS.split(" "));
  });

  // Chromium with hidden scrollbars measured a zero-width scroll bar, but
  // scrollbar-gutter: stable still reserved 10 px in the settings form.
  it("regression: measures the room the page reserves even when the scroll bar is invisible", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("[scrollbar-gutter:stable]") ? 90 : 100;
    });
    const { unmount } = renderHook(() => useScrollGutter());
    expect(document.documentElement.style.getPropertyValue(GUTTER_VAR)).toBe("10px");
    unmount();
  });

  it("measures the scroll bar, and again when the window changes", () => {
    let bar = 9;
    const own = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    const inside = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => 100 - bar);
    onTestFinished(() => {
      own.mockRestore();
      inside.mockRestore();
    });
    const { unmount } = renderHook(() => {
      useScrollGutter();
    });
    const said = () => document.documentElement.style.getPropertyValue(GUTTER_VAR);
    expect(said()).toBe("9px");
    bar = 0;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(said()).toBe("0px");
    expect(document.body.querySelector(".overflow-y-scroll")).toBeNull();
    unmount();
  });
});
