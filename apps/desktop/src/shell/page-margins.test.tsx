import { act, renderHook, screen } from "@testing-library/react";
import { renderApp } from "../test/render";
import { GUTTER_VAR, PAGE_MARGINS, useScrollGutter } from "./page-margins";

describe("a page beside its scroll bar", () => {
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
