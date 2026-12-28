import { SYSTEM_THEME_PAIRS, THEME_IDS } from "@voltip/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemePairTile, ThemePicker, ThemeTile } from "./ThemeTile";

describe("ThemeTile", () => {
  it("paints the preview with its own data-theme and reports selection", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { container } = render(
      <>
        <ThemeTile theme="light" selected onSelect={onSelect} caption="默认" />
        <ThemeTile theme="dark" selected={false} onSelect={onSelect} />
        <ThemeTile theme="warm" selected={false} onSelect={onSelect} disabled />
      </>,
    );
    expect(container.querySelector('[data-theme="dark"]')).not.toBeNull();
    const light = screen.getByRole("radio", { name: "明亮" });
    expect(light).toHaveAttribute("aria-checked", "true");
    expect(light).toHaveTextContent("明亮默认");
    expect(light.querySelector('[data-icon="sun"]')).not.toBeNull();
    // Without a caption, what the theme is; a moon for a dark one.
    const dark = screen.getByRole("radio", { name: "暗黑" });
    expect(dark).toHaveTextContent("暗黑深色 · 不透明");
    expect(dark.querySelector('[data-icon="moon"]')).not.toBeNull();
    await user.click(dark);
    expect(onSelect).toHaveBeenCalledWith("dark");
    expect(screen.getByRole("radio", { name: "暖纸" })).toBeDisabled();
  });

  it("a pair is one choice with both of its previews", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { container } = render(
      <ThemePairTile pair="mint" selected={false} onSelect={onSelect} />,
    );
    expect(
      [...container.querySelectorAll<HTMLElement>("[data-theme]")].map((p) => p.dataset["theme"]),
    ).toEqual(["mint", "deepsea"]);
    await user.click(screen.getByRole("radio", { name: "青岚与深海" }));
    expect(onSelect).toHaveBeenCalledWith("mint");
  });
});

describe("ThemePicker", () => {
  const names = (group: HTMLElement) =>
    within(group)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label"));

  it("offers every theme, each beside its counterpart, while not following the system", async () => {
    const user = userEvent.setup();
    const onTheme = vi.fn();
    const onPair = vi.fn();
    render(
      <ThemePicker theme="dusk" following={false} pair="glass" onTheme={onTheme} onPair={onPair} />,
    );
    const group = screen.getByRole("radiogroup", { name: "主题" });
    expect(names(group)).toEqual([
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
    expect(names(group)).toHaveLength(THEME_IDS.length);
    expect(within(group).getAllByRole("radio", { checked: true })).toEqual([
      within(group).getByRole("radio", { name: "暮霞" }),
    ]);
    // Beside each name, whether it is light or dark, glass or opaque: nothing else.
    const caption = (name: string) =>
      within(group).getByRole("radio", { name }).textContent.slice(name.length);
    expect(["澄空", "暮霞", "明亮", "石墨", "暖纸"].map(caption)).toEqual([
      "浅色 · 玻璃",
      "深色 · 玻璃",
      "浅色 · 不透明",
      "深色 · 不透明",
      "浅色 · 不透明",
    ]);
    await user.click(within(group).getByRole("radio", { name: "深海" }));
    expect(onTheme).toHaveBeenCalledWith("deepsea");
    expect(onPair).not.toHaveBeenCalled();
  });

  it("offers the pairs while following the system; 暖纸 and 石墨 end it", async () => {
    const user = userEvent.setup();
    const onTheme = vi.fn();
    const onPair = vi.fn();
    const { container } = render(
      <ThemePicker theme="dusk" following pair="dawn" onTheme={onTheme} onPair={onPair} />,
    );
    const group = screen.getByRole("radiogroup", { name: "跟随系统时使用的主题" });
    expect(names(group)).toEqual([
      "明亮与暗黑",
      "澄空与夜空",
      "晨曦与暮霞",
      "青岚与深海",
      "暖纸",
      "石墨",
    ]);
    expect(within(group).getAllByRole("radio", { checked: true })).toEqual([
      within(group).getByRole("radio", { name: "晨曦与暮霞" }),
    ]);
    expect(group).toHaveTextContent("选择后不再跟随系统");
    expect(within(group).getByRole("radio", { name: "明亮与暗黑" })).toHaveTextContent(
      "默认 · 不透明",
    );
    const glass = within(group).getByRole("radio", { name: "澄空与夜空" });
    expect(glass).toHaveTextContent("玻璃");
    expect(glass).not.toHaveTextContent("默认");
    // The search leads to the pairs.
    const row = container.querySelector('[data-setting="system_pair"]');
    expect(row?.querySelectorAll('[role="radio"]')).toHaveLength(SYSTEM_THEME_PAIRS.length);
    await user.click(within(group).getByRole("radio", { name: "明亮与暗黑" }));
    expect(onPair).toHaveBeenCalledWith("light");
    await user.click(within(group).getByRole("radio", { name: "石墨" }));
    expect(onTheme).toHaveBeenCalledWith("graphite");
  });
});
