import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cx } from "../cx";
import { PresentationProvider } from "../presentation/PresentationProvider";
import { Badge } from "./Badge";
import { Banner } from "./Banner";
import { Button } from "./Button";
import { Card } from "./Card";
import { Chip } from "./Chip";
import { EmptyState } from "./EmptyState";
import { Eyebrow } from "./Eyebrow";
import { ICON_NAMES, Icon, isIconName } from "./Icon";
import { IconButton } from "./IconButton";
import { Input, Textarea } from "./Input";
import { Keycap, Keycaps, splitKeys } from "./Keycap";
import { Lamp } from "./Lamp";
import { LampText } from "./LampText";
import { Panel } from "./Panel";
import { Readout } from "./Readout";
import { Segmented } from "./Segmented";
import { Select } from "./Select";
import { StatusRow } from "./StatusRow";
import { Toggle } from "./Toggle";

describe("cx", () => {
  it("joins truthy strings only", () => {
    expect(cx("a", false, null, undefined, "", "b")).toBe("a b");
  });
});

describe("Icon", () => {
  it("renders every named path and exposes the name list", () => {
    for (const name of ICON_NAMES) {
      const { unmount } = render(<Icon name={name} />);
      expect(document.querySelector(`[data-icon="${name}"]`)).not.toBeNull();
      unmount();
    }
    expect(isIconName("home")).toBe(true);
    expect(isIconName("nope")).toBe(false);
    render(<Icon name="home" aria-label="首页" />);
    expect(screen.getByLabelText("首页")).not.toHaveAttribute("aria-hidden");
  });
});

describe("Lamp / LampText / Badge / Chip", () => {
  it("maps tones to token classes and renders labels", () => {
    const { container } = render(
      <>
        <Lamp tone="ok" label="就绪" />
        <Lamp tone="idle" pulse size={10} />
        <Lamp tone="off" size={6} />
        <Lamp tone="danger" />
        <Lamp tone="warn" />
        <Lamp tone="accent" />
        <Lamp tone="neutral" />
      </>,
    );
    expect(screen.getByRole("img", { name: "就绪" })).toHaveClass("bg-ok");
    expect(container.querySelector('[data-tone="idle"]')).toHaveClass("border-fg-subtle");
    // regression: in the colour of a hairline the dot of 未启用 could not be seen.
    expect(container.querySelector('[data-tone="off"]')).toHaveClass("bg-fg-subtle");
    render(
      <LampText tone="ok" readout="127.0.0.1:47823" mono pulse size="sm">
        运行中
      </LampText>,
    );
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1:47823")).toHaveClass("mono");
  });

  it("badge ok = neutral surface + green dot, ink = primary fill", () => {
    const { container } = render(
      <>
        <Badge tone="ok">已配对</Badge>
        <Badge tone="ink" mono>
          ink
        </Badge>
        <Badge tone="danger">缺失</Badge>
        <Badge>默认</Badge>
      </>,
    );
    const ok = container.querySelector('[data-tone="ok"]');
    expect(ok?.querySelector('[data-tone="ok"].bg-ok')).not.toBeNull();
    expect(ok).not.toHaveClass("bg-ok");
    expect(container.querySelector('[data-tone="ink"]')).toHaveClass("bg-primary", "mono");
    expect(screen.getByText("默认")).toHaveClass("bg-inner", "border-line");
  });

  it("chip is a button when clickable and a span otherwise", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Chip lamp="ok" count="×14" onClick={onClick} active title="tip">
          台湾大学
        </Chip>
        <Chip round disabled onClick={onClick}>
          禁用
        </Chip>
        <Chip>静态</Chip>
      </>,
    );
    await user.click(screen.getByRole("button", { name: /台湾大学/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /台湾大学/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // What is on takes the accent's soft fill, never a solid block.
    expect(screen.getByRole("button", { name: /台湾大学/ })).toHaveClass("bg-accent-soft");
    expect(screen.getByText("静态").parentElement).toHaveClass("bg-float", "border-line");
    expect(screen.getByText("×14")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "禁用" })).toBeDisabled();
    expect(screen.getByText("静态").closest("span")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "静态" })).toBeNull();
  });
});

describe("Button / IconButton", () => {
  it("renders variants, sizes, icon, keys and loading state", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Button variant="primary" icon="plus" keys="Ctrl N" onClick={onClick}>
          新建规则
        </Button>
        <Button variant="ghost" size="sm">
          ghost
        </Button>
        <Button variant="danger">danger</Button>
        <Button variant="soft">soft</Button>
        <Button variant="text">text</Button>
        <Button loading>loading</Button>
        <IconButton icon="copy" label="复制" size={28} tone="danger" bordered onClick={onClick} />
      </>,
    );
    await user.click(screen.getByRole("button", { name: /新建规则/ }));
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: /新建规则/ })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByText("Ctrl")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "loading" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "loading" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "ghost" })).toHaveClass("h-control-sm");
    expect(screen.getByRole("button", { name: "loading" })).toHaveClass("h-control", "bg-float");
    expect(screen.getByRole("button", { name: "soft" })).toHaveClass(
      "bg-accent-soft",
      "text-accent-text",
    );
    expect(screen.getByRole("button", { name: "danger" })).toHaveClass("bg-danger");
    expect(screen.getByRole("button", { name: "text" })).toHaveClass("text-accent-text");
  });
});

describe("Toggle / Segmented / Select", () => {
  it("toggle flips via click and respects disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <>
        <Toggle checked={false} onChange={onChange} label="接受手机连接" readout="PORT 8756" />
        <Toggle checked onChange={onChange} disabled id="t2" />
      </>,
    );
    await user.click(screen.getByRole("switch", { name: /接受手机连接/ }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByText("PORT 8756")).toBeInTheDocument();
    const disabled = screen.getAllByRole("switch")[1];
    expect(disabled).toBeDisabled();
    expect(disabled).toHaveAttribute("aria-checked", "true");
  });

  it("segmented selects and blocks disabled segments with a reason", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Segmented
        label="模式"
        variant="ink"
        size="sm"
        mono
        value="local"
        onChange={onChange}
        options={[
          { value: "local", label: "本地" },
          { value: "cloud", label: "云端" },
          { value: "off", label: "关", disabled: true, reason: "不可用" },
        ]}
      />,
    );
    expect(screen.getByRole("radio", { name: "本地" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("radio", { name: "云端" }));
    expect(onChange).toHaveBeenCalledWith("cloud");
    expect(screen.getByRole("radio", { name: "关" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "关" })).toHaveAttribute("title", "不可用");
    render(<Segmented value="a" onChange={onChange} options={[{ value: "a", label: "A" }]} />);
    // Raised out of the track in the accent's words; a filter takes the soft fill instead.
    expect(screen.getByRole("radio", { name: "A" })).toHaveClass(
      "bg-segment-active",
      "text-accent-text",
      "shadow-segment",
    );
    expect(screen.getByRole("radio", { name: "本地" })).toHaveClass("bg-accent-soft");
  });

  it("a segment may carry an icon before its label, which stays its name", () => {
    render(
      <Segmented
        value="microphone"
        onChange={vi.fn()}
        options={[
          { value: "microphone", label: "麦克风", icon: "mic" },
          { value: "system", label: "系统音频" },
          { value: "mixed", label: "两者", icon: ["mic", "speaker"] },
        ]}
      />,
    );
    const mic = screen.getByRole("radio", { name: "麦克风" });
    expect(mic.querySelector("svg")).toHaveAttribute("data-icon", "mic");
    expect(mic).toHaveClass("inline-flex");
    expect(screen.getByRole("radio", { name: "系统音频" }).querySelector("svg")).toBeNull();
    const both = screen.getByRole("radio", { name: "两者" }).querySelectorAll("svg");
    expect([...both].map((icon) => icon.getAttribute("data-icon"))).toEqual(["mic", "speaker"]);
  });

  it("regression: a field for a key or an address sets a placeholder of words in the interface's font", () => {
    // 「已保存 · 留空则不改」 stood far apart in the code font's wide blanks.
    render(
      <>
        <Input mono placeholder="已保存 · 留空则不改" />
        <Input mono placeholder="Saved; leave blank to keep it" />
        <Textarea mono placeholder="输入文字" />
        <Input mono placeholder="http://127.0.0.1:8000/v1" />
        <Input mono placeholder="localhost, corp.example.com, 10.0.0.0/8" />
      </>,
    );
    for (const words of ["已保存 · 留空则不改", "Saved; leave blank to keep it", "输入文字"])
      expect(screen.getByPlaceholderText(words)).toHaveClass("mono", "placeholder:font-ui");
    // What it is an example of is set as it will be typed.
    for (const value of ["http://127.0.0.1:8000/v1", "localhost, corp.example.com, 10.0.0.0/8"]) {
      expect(screen.getByPlaceholderText(value)).toHaveClass("mono");
      expect(screen.getByPlaceholderText(value)).not.toHaveClass("placeholder:font-ui");
    }
  });

  it("select emits typed values", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select
        label="保留时长"
        mono
        size="sm"
        value="30"
        onChange={onChange}
        options={[
          { value: "7", label: "7 天" },
          { value: "30", label: "30 天" },
        ]}
      />,
    );
    await user.selectOptions(screen.getByLabelText("保留时长"), "7");
    expect(onChange).toHaveBeenCalledWith("7");
  });
});

describe("Input / Textarea / Keycap", () => {
  it("renders icon, keycaps, error and help", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <>
        <Input
          label="搜索"
          icon="search"
          keys="Ctrl F"
          mono
          placeholder="文本、应用或引擎"
          onChange={onChange}
          size="sm"
        />
        <Input label="端口" error="端口被占用" size="lg" />
        <Input label="名称" help="≤ 64 字符" />
        <Textarea label="识别原文" mono defaultValue="voltip" />
      </>,
    );
    await user.type(screen.getByLabelText("搜索"), "la");
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByText("Ctrl")).toBeInTheDocument();
    expect(screen.getByLabelText("端口")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("端口被占用")).toBeInTheDocument();
    expect(screen.getByText("≤ 64 字符")).toBeInTheDocument();
    expect(screen.getByLabelText("识别原文")).toHaveValue("voltip");
  });

  it("puts a trailing control inside the field, and a press on it is that control's", async () => {
    const user = userEvent.setup();
    const onShow = vi.fn();
    render(
      <PresentationProvider value="touch">
        <Input
          label="API 密钥"
          type="password"
          trailing={<IconButton icon="eye" label="显示密钥" onClick={onShow} />}
        />
      </PresentationProvider>,
    );
    const input = screen.getByLabelText("API 密钥");
    const show = screen.getByRole("button", { name: "显示密钥" });
    // Inside the field's box, after the input.
    expect(show.parentElement).toBe(input.parentElement);
    expect(input.parentElement?.className).toContain("pr-1");
    await user.click(show);
    expect(onShow).toHaveBeenCalledTimes(1);
    // The press did not move the caret into the field (the phone would raise its keyboard).
    expect(input).not.toHaveFocus();
    // A press elsewhere on the field's box still does.
    await user.click(input.parentElement as HTMLElement);
    expect(input).toHaveFocus();
  });

  it("splits key strings on + and whitespace", () => {
    expect(splitKeys("Ctrl+Alt+Space")).toEqual(["Ctrl", "Alt", "Space"]);
    expect(splitKeys("Ctrl  K")).toEqual(["Ctrl", "K"]);
    render(<Keycaps keys="Ctrl+Alt+Space" plus />);
    expect(screen.getAllByText("+")).toHaveLength(2);
    render(<Keycap>Esc</Keycap>);
    expect(screen.getByText("Esc").tagName).toBe("KBD");
  });

  it("a keycap is raised in three sizes and takes the colour of the function it starts", () => {
    render(
      <>
        <Keycaps keys="右 Alt" tone="talk" />
        <Keycap size="sm">K</Keycap>
        <Keycap size="lg">Space</Keycap>
        <Keycap tone="ask">Alt</Keycap>
      </>,
    );
    for (const key of ["右", "K", "Space"]) expect(screen.getByText(key)).toHaveClass("keycap");
    expect(screen.getByText("右")).toHaveClass("text-fn-talk-text", "[--key-hue:var(--fn-talk)]");
    expect(screen.getAllByText("Alt")[1]).toHaveClass("[--key-hue:var(--fn-ask)]");
    expect(screen.getByText("K")).toHaveClass("text-caption", "h-[1.75em]");
    // The big one is measured in its own text, so it goes with a heading of any size.
    expect(screen.getByText("Space").className).not.toMatch(/\btext-(?:caption|aux|body)\b/);
  });

  it("regression: the key that starts a take has the accent, not the blue of talking", () => {
    // 明亮 has a black accent and 晨曦 a coral one; the key in the home page's sentence was blue in both.
    render(<Keycap tone="accent">Alt</Keycap>);
    expect(screen.getByText("Alt")).toHaveClass(
      "text-accent-text",
      // The theme's accent, or what its accent has for a ground (theme.test.ts).
      "[--key-hue:var(--key-main-hue)]",
      "[--key-rim:var(--key-main-rim)]",
    );
  });

  it("a key that is held down sinks onto its base, with the ring of its colour", () => {
    const { rerender } = render(<Keycap tone="talk">Alt</Keycap>);
    expect(screen.getByText("Alt")).not.toHaveAttribute("data-pressed");
    rerender(
      <Keycap tone="talk" pressed>
        Alt
      </Keycap>,
    );
    expect(screen.getByText("Alt")).toHaveAttribute("data-pressed", "true");
    expect(screen.getByText("Alt")).toHaveClass("keycap", "keycap-pressed");
  });
});

describe("Card / Panel / Eyebrow / Readout / StatusRow / EmptyState / Banner", () => {
  // Regression (2026-09-27 smoke screenshots): a long right side squeezed the eyebrow onto two
  // lines ("MICROPHONE / INPUT"); now the right side wraps below and the eyebrow stays whole.
  it("keeps a panel's eyebrow on one line and lets the right side wrap", () => {
    render(
      <Panel
        eyebrow="MICROPHONE INPUT"
        right={<span>Monitoring level · waiting for the hotkey</span>}>
        body
      </Panel>,
    );
    const eyebrow = screen.getByText("MICROPHONE INPUT");
    expect(eyebrow.className).toContain("whitespace-nowrap");
    const header = eyebrow.closest("header");
    expect(header?.className).toContain("flex-wrap");
    expect(
      screen.getByText("Monitoring level · waiting for the hotkey").parentElement?.className,
    ).toContain("flex-wrap");
  });

  it("renders containers with their slots", () => {
    render(
      <>
        <Card padding="none" interactive selected data-testid="card">
          body
        </Card>
        <Card padding="sm" level="inner">
          sm
        </Card>
        <Panel eyebrow="PAIRING" title="配对新设备" right={<span>WINDOW OPEN</span>}>
          panel body
        </Panel>
        <Eyebrow right="12 s">SYNC</Eyebrow>
        <Readout label="UTTERANCES" value="23" unit="条" size="lg" align="right" />
        <Readout label="LAT" value="—" muted size="sm" />
        <StatusRow label="跟随系统" help="开启后跟随操作系统" note="prefers-color-scheme: light">
          <span>ctl</span>
        </StatusRow>
        <EmptyState
          title="历史记录已关闭"
          mono="history.sqlite3 · 未创建"
          icon="history"
          actions={<button>开启</button>}>
          什么都没有被记录
        </EmptyState>
        <EmptyState title="紧凑" compact />
      </>,
    );
    expect(screen.getByTestId("card")).toHaveClass(
      "rounded-panel",
      "bg-panel",
      "inset-ring-2",
      "inset-ring-accent-text",
    );
    // A block inside a card is quieter: its own edge, no shadow.
    expect(screen.getByText("sm")).toHaveClass("rounded-inner", "bg-inner");
    expect(screen.getByText("sm")).not.toHaveClass("shadow-panel");
    expect(screen.getByText("PAIRING")).toHaveClass("text-section", "font-semibold");
    expect(screen.getByText("配对新设备")).toBeInTheDocument();
    expect(screen.getByText("WINDOW OPEN")).toBeInTheDocument();
    expect(screen.getByText("SYNC")).toHaveClass("eyebrow");
    expect(screen.getByText("12 s")).toBeInTheDocument();
    expect(screen.getByText("23")).toHaveClass("text-section");
    expect(screen.getByText("—")).toHaveClass("text-fg-subtle");
    expect(screen.getByText("prefers-color-scheme: light")).toBeInTheDocument();
    expect(screen.getByText("历史记录已关闭")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开启" })).toBeInTheDocument();
    expect(screen.getByText("紧凑")).toHaveClass("text-body");
  });

  it("banner tones, markers and dismiss", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <>
        <Banner
          tone="danger"
          marker="bar"
          title="载入失败"
          actions={<button>重试</button>}
          onDismiss={onDismiss}>
          详情
        </Banner>
        <Banner tone="warn" marker="icon">
          警告
        </Banner>
        <Banner tone="info" marker="bar">
          info
        </Banner>
        <Banner tone="ok">ok</Banner>
        <Banner>neutral</Banner>
      </>,
    );
    // On its tone's soft ground with the tone's own icon; no bar, which bent around the corners.
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("bg-danger-soft", "rounded-inner");
    expect(alert.className).not.toContain("border-l");
    expect(alert.querySelector("svg[data-icon='alert']")).not.toBeNull();
    expect(screen.getByText("info").closest("[role]")?.querySelector("svg")).toHaveAttribute(
      "data-icon",
      "info",
    );
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onDismiss).toHaveBeenCalled();
    expect(screen.getAllByRole("status")).toHaveLength(4);
  });
});
