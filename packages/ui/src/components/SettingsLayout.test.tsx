import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PresentationProvider } from "../presentation/PresentationProvider";
import {
  CardGrid,
  SettingsAdvanced,
  SettingsLinkRow,
  SettingsPane,
  SettingsPart,
  SettingsRows,
  SettingsSection,
  SettingsSummary,
} from "./SettingsLayout";
import { StatusRow } from "./StatusRow";

describe("settings layout", () => {
  it("a pane has one h2 title, the lede and its sections as labelled regions", () => {
    render(
      <SettingsPane
        title="通用"
        lede="语言与更新"
        data-testid="pane"
        actions={<button type="button">重置</button>}>
        <SettingsSection
          title="语言"
          description="界面语言"
          aside={<span>中文</span>}
          data={{ "data-state": "on" }}>
          <SettingsRows>
            <StatusRow label="界面语言">
              <span>x</span>
            </StatusRow>
          </SettingsRows>
        </SettingsSection>
      </SettingsPane>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "通用" })).toBeInTheDocument();
    expect(screen.getByText("语言与更新")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "语言" });
    expect(section).toHaveAttribute("data-state", "on");
    expect(section).toHaveTextContent("界面语言");
    expect(screen.getByRole("heading", { level: 3, name: "语言" })).toHaveClass("text-section");
    expect(screen.getByRole("button", { name: "重置" })).toBeInTheDocument();
    expect(screen.getByTestId("pane")).toBeInTheDocument();
  });

  it("on the phone a section's heading is the small label over its group", () => {
    render(
      <PresentationProvider value="touch">
        <SettingsSection title="语言" />
      </PresentationProvider>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "语言" })).toHaveClass("eyebrow");
  });

  it("rows sit in a card of their own, and in 更多选项 in its card", () => {
    render(
      <>
        <SettingsRows>
          <span>直接</span>
        </SettingsRows>
        <SettingsAdvanced summary="" data-testid="advanced">
          <SettingsRows>
            <span>折叠</span>
          </SettingsRows>
        </SettingsAdvanced>
      </>,
    );
    // The panel of the pages' cards, over the canvas.
    const panel = ["rounded-panel", "bg-panel", "border-panel-edge", "shadow-panel"];
    expect(screen.getByText("直接").parentElement).toHaveClass(...panel);
    expect(screen.getByTestId("advanced")).toHaveClass(...panel);
    expect(screen.getByTestId("advanced").className).toContain("[&_[data-rows]]:border-0");
    expect(screen.getByTestId("advanced").className).toContain("[&_[data-rows]]:shadow-none");
  });

  it("a card grid lays columns out by width, wider ones with larger text", () => {
    render(
      <CardGrid min={240} role="list" aria-label="模型">
        <div role="listitem">a</div>
      </CardGrid>,
    );
    const grid = screen.getByRole("list", { name: "模型" });
    expect(grid.style.gridTemplateColumns).toBe(
      "repeat(auto-fill, minmax(min(100%, calc(240px * var(--type-scale, 1))), 1fr))",
    );
  });

  it("a pane without a title starts with its rows, and marks a row and a section with their anchors", () => {
    render(
      <SettingsPane data-testid="pane">
        <SettingsRows>
          <StatusRow label="识别语言" anchor="language">
            <span>中文</span>
          </StatusRow>
        </SettingsRows>
        <SettingsSection title="场景" anchor="scenes" />
      </SettingsPane>,
    );
    const pane = screen.getByTestId("pane");
    expect(pane.querySelector("header")).toBeNull();
    expect(pane.firstElementChild).toHaveAttribute("data-rows");
    expect(pane.querySelector('[data-setting="language"]')).toHaveTextContent("识别语言中文");
    expect(pane.querySelector('[data-setting="scenes"]')).toBe(
      screen.getByRole("region", { name: "场景" }),
    );
  });

  it("a part heads its sections, which are one level below it, and is what a link to it names", () => {
    render(
      <SettingsPane data-testid="pane">
        <SettingsPart id="polish" title="AI 润色" description="整理成文。" aside={<span>开</span>}>
          <SettingsSection title="预设" />
        </SettingsPart>
        <SettingsPart id="scenes" title="场景" anchor="scenes" data-testid="scene-list">
          <span>2 个</span>
        </SettingsPart>
        <SettingsSection title="其他" />
      </SettingsPane>,
    );
    const polish = screen.getByRole("region", { name: "AI 润色" });
    expect(polish).toHaveAttribute("data-part", "polish");
    expect(polish).not.toHaveAttribute("data-setting");
    expect(polish).toBe(screen.getByTestId("part-polish"));
    expect(polish).toHaveTextContent("AI 润色开整理成文。");
    expect(screen.getByRole("heading", { level: 3, name: "AI 润色" })).toBeInTheDocument();
    // Smaller than the part's own title.
    expect(screen.getByRole("heading", { level: 4, name: "预设" })).toHaveClass("text-body");
    const scenes = screen.getByTestId("scene-list");
    expect(scenes).toHaveAttribute("data-part", "scenes");
    expect(scenes).toHaveAttribute("data-setting", "scenes");
    // Outside a part a section stays a level up.
    expect(screen.getByRole("heading", { level: 3, name: "其他" })).toBeInTheDocument();
  });

  it("regression: a summary cut off by the row's width gives its whole text on hover", async () => {
    render(
      <>
        <SettingsSummary
          items={[
            { label: "中继", value: "已连接" },
            { label: "常开配对", value: "开" },
          ]}
        />
        <SettingsSummary items={[]} />
      </>,
    );
    const summary = screen.getByText("中继：").parentElement as HTMLElement;
    expect(summary).toHaveTextContent("中继：已连接 · 常开配对：开");
    await userEvent.hover(summary);
    expect(summary).not.toHaveAttribute("title");
    vi.spyOn(summary, "scrollWidth", "get").mockReturnValue(733);
    vi.spyOn(summary, "clientWidth", "get").mockReturnValue(477);
    await userEvent.unhover(summary);
    await userEvent.hover(summary);
    expect(summary).toHaveAttribute("title", "中继：已连接 · 常开配对：开");
    expect(screen.getByText("均为默认设置")).toBeInTheDocument();
  });

  it("更多选项 folds its rows under a summary, keeps them in the page, and unfolds for an alert", async () => {
    const user = userEvent.setup();
    const advanced = (alert: boolean) => (
      <SettingsAdvanced summary="检查写入 开" alert={alert} data-testid="advanced">
        <span>检查写入</span>
      </SettingsAdvanced>
    );
    const { rerender } = render(advanced(false));
    const block = screen.getByTestId("advanced");
    const summary = block.querySelector("summary") as HTMLElement;
    expect(block).not.toHaveAttribute("open");
    expect(summary).toHaveTextContent("更多选项检查写入 开");
    expect(screen.getByText("检查写入")).toBeInTheDocument();
    await user.click(summary);
    expect(block).toHaveAttribute("open");
    await user.click(summary);
    expect(block).not.toHaveAttribute("open");
    // Something inside went wrong; folding it again is up to the user.
    rerender(advanced(true));
    await waitFor(() => {
      expect(block).toHaveAttribute("open");
    });
    await user.click(summary);
    rerender(advanced(true));
    expect(block).not.toHaveAttribute("open");
  });

  it("a link row is one button with what it leads to, its state and a second fact", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const { rerender } = render(
      <SettingsLinkRow
        label="本机服务"
        help="供其他程序使用语音识别。"
        value="运行中"
        tone="ok"
        note="仅限本机访问"
        anchor="service"
        onOpen={onOpen}
      />,
    );
    const row = screen.getByRole("button");
    expect(row).toHaveTextContent("本机服务供其他程序使用语音识别。运行中仅限本机访问");
    expect(row).toHaveAttribute("data-setting", "service");
    expect(row.querySelector('[data-tone="ok"]')).not.toBeNull();
    await user.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
    rerender(<SettingsLinkRow label="本机服务" value="未启用" disabled onOpen={onOpen} />);
    expect(row).toBeDisabled();
    expect(row.querySelector("[data-tone]")).toBeNull();
    await user.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
