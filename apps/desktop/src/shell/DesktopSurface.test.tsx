import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

describe("desktop page surface", () => {
  // The approved desktop views show a title on Home too. The wave in the
  // middle of the old proposal's main navigation crowded the usage readout.
  it("regression: keeps the page name visible and separates navigation from the settings artwork", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ mock: { settings: { theme: "glass_dark" } } });
    const title = await screen.findByRole("heading", { level: 1, name: "首页" });
    expect(title).not.toHaveClass("sr-only");
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const canvas = nav.closest(".app-canvas");
    expect(canvas).toHaveAttribute("data-material", "glass");
    expect(canvas).toHaveAttribute("data-tone", "dark");
    expect(nav.querySelector(".settings-wave, .settings-art")).toBeNull();
    expect(within(nav).getByTestId("sidebar-footer")).toContainElement(
      screen.getByTestId("sidebar-settings"),
    );
    await user.click(within(nav).getByRole("button", { name: /历史记录/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "历史记录" })).toBeVisible();
    await act(() => backend.invoke("settings_set_theme", { theme: "light", followSystem: false }));
    await waitFor(() => expect(canvas).toHaveAttribute("data-material", "solid"));
    expect(canvas).toHaveAttribute("data-tone", "light");
    expect(screen.getByTestId("title-bar")).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(screen.getByTestId("sidebar-settings")).toBeVisible();
  });
});
