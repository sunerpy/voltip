import { act, screen } from "@testing-library/react";

/** What the window starts with: no stored answers, its address, the element Vite mounts on. The
 *  browser preview's `?start=new` is a new install's first start. */
async function start(address: string) {
  window.localStorage.clear();
  window.history.replaceState(null, "", address);
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  const { root } = await import("./main");
  return root;
}

/** The guide's title and its list of steps, in the language of the test's browser or in Chinese. */
const GUIDE = /设置向导|Setup guide/;
const STEPS = /^(步骤|Steps)$/;

describe("the entry point", () => {
  it("regression: an install that was used before opens the home page, not the setup guide", async () => {
    // Every interval the app starts, to check below that none outlives it.
    const started = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    const root = await start("/");
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByRole("list", { name: STEPS })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GUIDE })).not.toBeInTheDocument();
    // Regression (main CI, 2026-09-30): the app stayed mounted after the test, the home page's
    // level meter kept ticking, and a tick after the test environment was gone made React render
    // without a `window`. Unmounted here, the app leaves no interval running.
    act(() => root.unmount());
    const handles = started.mock.results.map((r) => r.value as unknown);
    const stopped = new Set(cleared.mock.calls.map(([handle]) => handle as unknown));
    expect(handles.length).toBeGreaterThan(0);
    expect(handles.filter((h) => !stopped.has(h))).toEqual([]);
    started.mockRestore();
    cleared.mockRestore();
  });

  it("a new install's first start opens the setup guide in the home page's place", async () => {
    const entries = window.history.length;
    const root = await start("/?start=new");
    expect(await screen.findByRole("heading", { name: GUIDE })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: STEPS })).toBeInTheDocument();
    expect(screen.queryByTestId("page-home")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/onboarding");
    // Going back from it leads nowhere: the home page left no entry behind it.
    expect(window.history.length).toBe(entries);
    act(() => root.unmount());
  });
});
