import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { desktopIdentity } from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { APPEARANCE_STORAGE_KEY } from "../../app/appearance";
import { renderApp } from "../../test/render";

const settings = () => screen.findByRole("dialog", { name: "设置" });

describe("desktop settings surfaces", () => {
  // In the settings preview a blue gradient and a transparent tile overrode
  // the shared mark even though its SVG still had the correct fill classes.
  it("regression: lets the theme paint both parts of the settings logo", () => {
    for (const leaf of ["settings.css", "settings-material.css"]) {
      const css = readFileSync(resolve(import.meta.dirname, leaf), "utf8");
      expect(css).not.toMatch(/--logo-(tile|mark)\s*:/);
      expect(css).not.toMatch(/\.settings-logo[^{}]*\{[^{}]*background[^:]*:[^;]*gradient/);
    }
  });

  // In the flat pair the white-on-white panels and dim selection also lost the
  // sidebar waveform entirely in the 1120 × 660 standalone window.
  it.each(["light", "dark", "glass", "glass_dark"] as const)(
    "regression: %s keeps the brand mark and the waveform independent of transparency",
    async (theme) => {
      renderApp({ path: "/settings-window/speak", mock: { settings: { theme } } });
      const panel = await settings();
      const nav = within(panel).getByRole("navigation");
      const mark = within(nav).getByTestId("app-logo");
      expect(mark.querySelector("rect")).toHaveClass("fill-logo-tile");
      expect(mark.querySelector("g")).toHaveClass("fill-logo-mark");
      const wave = nav.querySelector<HTMLElement>(".settings-art");
      expect(wave).toHaveAttribute("aria-hidden", "true");
      expect(within(nav).getByRole("tablist")).not.toContainElement(wave);
      const glass = theme === "glass" || theme === "glass_dark";
      expect(panel).toHaveAttribute("data-material", glass ? "glass" : "solid");
      expect(!!panel.querySelector(".settings-light")).toBe(glass);
    },
  );

  it.each([
    ["/settings/speak", "macos", "⌘ F", "Meta+f"],
    ["/settings-window/general", "windows", "Ctrl F", "Control+f"],
  ] as const)(
    "shows the platform find key in %s and gives the field back to the query",
    async (path, platform, key, shortcut) => {
      renderApp({ path, mock: { identity: { ...desktopIdentity(), platform } } });
      const panel = await settings();
      const input = within(panel).getByRole("combobox", { name: "搜索设置" });
      expect(input).toHaveAttribute("aria-keyshortcuts", shortcut);
      expect(within(panel).getByText(key)).toHaveAttribute("aria-hidden", "true");
      const user = userEvent.setup();
      await user.keyboard(platform === "macos" ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}");
      expect(input).toHaveFocus();
      await user.keyboard("翻译");
      expect(within(panel).queryByText(key)).toBeNull();
      expect(within(panel).getByRole("listbox")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(input).toHaveFocus();
      expect(input).toHaveValue("");
      expect(within(panel).getByText(key)).toBeInTheDocument();
    },
  );

  it("changes material without replacing the active editor or changing the search", async () => {
    const { backend } = renderApp({
      path: "/settings/general",
      mock: { settings: { theme: "light" } },
    });
    const panel = await settings();
    expect(panel).toHaveAttribute("data-material", "solid");
    const editor = panel.querySelector('details[data-setting="theme"]');
    const summary = editor?.querySelector("summary");
    if (!summary) throw new Error("Theme editor missing");
    await userEvent.setup().click(summary);
    const setTheme = async (theme: "glass" | "deepsea" | "graphite") => {
      await act(() => backend.invoke("settings_set_theme", { theme, followSystem: false }));
    };
    await setTheme("glass");
    expect(panel).toHaveAttribute("data-material", "glass");
    expect(editor).toHaveAttribute("open");
    expect(editor).toBeInTheDocument();
    const input = within(panel).getByRole("combobox", { name: "搜索设置" });
    fireEvent.change(input, { target: { value: "语言" } });
    await setTheme("deepsea");
    expect(panel).toHaveAttribute("data-material", "glass");
    await setTheme("graphite");
    expect(panel).toHaveAttribute("data-material", "solid");
    expect(input).toHaveValue("语言");
  });

  it("moves only the reflection and clears it on leaving or switching off motion", async () => {
    renderApp({ path: "/settings-window/speak", mock: { settings: { theme: "glass" } } });
    const panel = await settings();
    const light = panel.querySelector<HTMLElement>(".settings-light");
    if (!light) throw new Error("Reflection missing");
    expect(light).toHaveAttribute("aria-hidden", "true");
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 10, 1200, 700));
    const row = within(panel).getByTestId("mode-translate").querySelector("summary");
    if (!row) throw new Error("Missing voice translation");
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 250, 610, 78));
    const move = () =>
      fireEvent.pointerMove(row, { clientX: 430, clientY: 300, pointerType: "mouse" });
    const changed = async () => waitFor(() => expect(light.style.transform).toContain("translate"));
    move();
    await changed();
    expect(screen.getByTestId("settings-content").style.transform).toBe("");
    expect(row.style.getPropertyValue("--shine-x")).toBe("130px");
    fireEvent.pointerLeave(panel);
    expect(light.style.transform).toBe("");
    expect(row.style.getPropertyValue("--shine-x")).toBe("");
    move();
    await changed();
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ reduceMotion: true }));
    fireEvent(window, new StorageEvent("storage", { key: APPEARANCE_STORAGE_KEY }));
    await waitFor(() => expect(light.style.transform).toBe(""));
    expect(row.style.getPropertyValue("--shine-x")).toBe("");
    const frame = vi.spyOn(window, "requestAnimationFrame");
    move();
    expect(frame).not.toHaveBeenCalled();
    frame.mockRestore();
  });

  // In WebKit the highlight sliding from About into the tab list added 42 px of horizontal
  // scroll at 375 px, and 55 px of vertical scroll at 1280 px. Only its paint may travel.
  it("regression: moves the highlight outside the scrolling tabs and cancels it on search", async () => {
    renderApp({ path: "/settings/speak", mock: { settings: { theme: "glass_dark" } } });
    const panel = await settings();
    const tabs = within(panel).getByRole("tablist");
    const glass = panel.querySelector<HTMLElement>(".settings-selection");
    if (!glass) throw new Error("Missing selection");
    expect(tabs).not.toContainElement(glass);
    expect(glass).toHaveAttribute("aria-hidden", "true");
    const fly = vi.fn((): { cancel: () => void; onfinish: (() => void) | null } => ({
      cancel: vi.fn(),
      onfinish: null,
    }));
    Object.defineProperty(glass, "animate", { value: fly });
    const first = within(panel).getByRole("tab", { selected: true });
    const about = within(panel).getByTestId("settings-version");
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 120, 200, 44));
    vi.spyOn(about, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 570, 200, 44));
    fireEvent.click(about);
    expect(fly).toHaveBeenCalledTimes(1);
    expect(about).toHaveAttribute("aria-current", "page");
    expect(about).toHaveFocus();
    const layer = glass.closest("nav");
    expect(layer).toHaveAttribute("data-sliding");
    vi.spyOn(glass, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 410, 200, 44));
    fireEvent.click(first);
    expect(fly.mock.results[0]?.value.cancel).toHaveBeenCalled();
    fly.mock.results[0]?.value.onfinish?.();
    expect(layer).toHaveAttribute("data-sliding");
    fly.mock.results[1]?.value.onfinish?.();
    expect(layer).not.toHaveAttribute("data-sliding");
    fireEvent.click(about);
    fireEvent.change(within(panel).getByRole("combobox", { name: "搜索设置" }), {
      target: { value: "翻译" },
    });
    expect(fly.mock.results[2]?.value.cancel).toHaveBeenCalled();
    expect(layer).not.toHaveAttribute("data-sliding");
    expect(within(panel).queryByRole("tab", { selected: true })).toBeNull();
  });

  // Chromium and WebKit picked up an OS change in CSS but data-reduce-motion
  // stayed at "system" after launching with reduced motion, until another setting changed.
  it("regression: follows live system preferences without resetting the settings panel", async () => {
    const motion = Object.assign(new EventTarget(), { matches: true });
    const dark = Object.assign(new EventTarget(), { matches: false });
    const solid = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", (query: string) => {
      if (query.includes("prefers-reduced-motion")) return motion;
      if (query.includes("prefers-color-scheme")) return dark;
      if (query.includes("prefers-reduced-transparency")) return solid;
      return Object.assign(new EventTarget(), { matches: false });
    });
    try {
      const { unmount } = renderApp({
        path: "/settings/general",
        mock: {
          settings: { theme: "glass", follow_system_theme: true, system_theme_pair: "glass" },
        },
      });
      const panel = await settings();
      const input = within(panel).getByRole("combobox", { name: "搜索设置" });
      fireEvent.change(input, { target: { value: "按键" } });
      expect(document.documentElement.dataset.reduceMotion).toBe("system");
      const change = (media: typeof motion) =>
        act(() => {
          media.matches = !media.matches;
          media.dispatchEvent(new Event("change"));
        });
      change(motion);
      expect(document.documentElement.dataset.reduceMotion).toBe("false");
      change(dark);
      expect(document.documentElement.dataset.theme).toBe("glass_dark");
      expect(panel).toHaveAttribute("data-tone", "dark");
      change(solid);
      expect(panel).toHaveAttribute("data-material", "solid");
      expect(panel.querySelector(".settings-light")).toBeNull();
      change(solid);
      expect(panel.querySelector(".settings-light")).toBeInTheDocument();
      expect(input).toHaveValue("按键");
      expect(input).toBeInTheDocument();
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // With the light at the lower right, scrollIntoView on translate_combo scrolled
  // the outer frame by 36 px. overflow:hidden still allows programmatic scrolling.
  it("regression: keeps anchor scrolling inside the form, away from the header and lights", async () => {
    renderApp({
      path: "/settings/speak?focus=translate_combo",
      mock: { settings: { theme: "glass" } },
    });
    const panel = await settings();
    expect(panel).toHaveClass("overflow-clip");
    const form = within(panel).getByTestId("settings-content");
    expect(form).toHaveClass("relative", "overflow-auto");
    // The anchor focuses its row once the core's state is there, which may be after the dialog.
    await waitFor(() => {
      expect(form.contains(document.activeElement)).toBe(true);
    });
    expect(form).not.toContainElement(panel.querySelector(".settings-light"));
    expect(form).not.toContainElement(
      within(panel).getByTestId("settings-heading").closest("header"),
    );
  });
});
