import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Select } from "./Select";

const OPTIONS = [
  { value: "auto", label: "自动检测" },
  { value: "zh", label: "中文 · zh" },
  { value: "mic", label: "跟随系统默认（Fifine K669 USB Microphone）" },
] as const;

describe("Select", () => {
  it("regression: the chosen label is not clipped by a fixed caller width", () => {
    // User feedback 2026-09-29: callers' fixed widths (w-44) cut the chosen label. The select now
    // shares a grid cell with an invisible copy of every label, one per line: the column, and the
    // select that fills it, are at least as wide as the longest option. No CSS field-sizing.
    const { container } = render(
      <Select label="设备" options={OPTIONS} value="mic" onChange={() => undefined} />,
    );
    const select = screen.getByLabelText("设备");
    const sizer = container.querySelector("[data-select-sizer]");
    if (!(sizer instanceof HTMLElement)) throw new Error("no sizer");
    expect([...sizer.children].map((line) => line.textContent)).toEqual(
      OPTIONS.map((o) => o.label),
    );
    // `min-w-max`: the copy is a scroll container (overflow hidden), which would otherwise give it
    // no automatic minimum width, and the column would not grow (browser check 2026-09-29).
    for (const cls of [
      "whitespace-nowrap",
      "col-start-1",
      "row-start-1",
      "invisible",
      "h-0",
      "min-w-max",
    ]) {
      expect(sizer.className).toContain(cls);
    }
    expect(sizer).toHaveAttribute("aria-hidden", "true");
    for (const cls of ["col-start-1", "row-start-1", "w-full"]) {
      expect(select.className).toContain(cls);
    }
    expect(sizer.parentElement).toBe(select.parentElement);
    expect(sizer.parentElement?.className).toContain("grid");
    // The copy is not read out: the select still has exactly its own options.
    expect(screen.getAllByRole("option")).toHaveLength(OPTIONS.length);
  });

  it("the sizer follows the select's size and mono face", () => {
    const { container } = render(
      <Select options={OPTIONS} value="zh" onChange={() => undefined} size="sm" mono />,
    );
    const sizer = container.querySelector("[data-select-sizer]");
    expect(sizer?.className).toContain("text-aux");
    expect(sizer?.className).toContain("mono");
  });

  it("regression: with wrap a long model id takes the field's width and wraps instead of widening it", async () => {
    // User report 2026-10-10: the select was never narrower than its longest option, so a long
    // model id pushed it over the endpoint field beside it. `wrap` drops the sizer: the platform's
    // select stays the control, unseen, over a face that shows the label on as many lines as needed.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const long = "FunAudioLLM/SenseVoiceSmall-2026-09-preview-int8-streaming";
    const { container } = render(
      <Select
        label="模型"
        mono
        wrap
        size="sm"
        options={[
          { value: long, label: long },
          { value: "whisper-1", label: "whisper-1" },
        ]}
        value={long}
        onChange={onChange}
        data-user-text=""
      />,
    );
    expect(container.querySelector("[data-select-sizer]")).toBeNull();
    const select = screen.getByRole("combobox", { name: "模型" });
    expect(select).toHaveValue(long);
    for (const cls of ["peer", "absolute", "inset-0", "opacity-0"])
      expect(select.className).toContain(cls);
    const face = container.querySelector("[data-select-face]");
    if (!(face instanceof HTMLElement)) throw new Error("no face");
    expect(face).toHaveTextContent(long);
    expect(face).toHaveAttribute("aria-hidden", "true");
    // The markers go where the label is shown.
    expect(face).toHaveAttribute("data-user-text", "");
    for (const cls of [
      "break-all",
      "whitespace-normal",
      "min-h-control-sm",
      "mono",
      "peer-focus:border-accent-text",
    ])
      expect(face.className).toContain(cls);
    await user.selectOptions(select, "whisper-1");
    expect(onChange).toHaveBeenCalledWith("whisper-1");
  });

  it("with wrap and a value no option has, the face shows what the select shows", () => {
    const { container } = render(
      <Select
        wrap
        aria-label="接口类型"
        options={[
          { value: "a", label: "第一项", disabled: true },
          { value: "b", label: "第二项" },
        ]}
        value={"gone" as "a"}
        onChange={() => undefined}
      />,
    );
    const face = container.querySelector("[data-select-face]");
    expect(face).toHaveTextContent("第二项");
    expect(face?.className).toContain("min-h-control ");
    expect(face?.className).not.toContain("mono");
  });

  it("calls onChange with the chosen option's value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Select label="语言" options={OPTIONS} value="auto" onChange={onChange} />);
    await user.selectOptions(screen.getByLabelText("语言"), "zh");
    expect(onChange).toHaveBeenCalledWith("zh");
  });

  it("groups options under their headings, a value in two groups chosen once, and says when it opens", async () => {
    // docs/dictation.md §3.3: a provider's models follow the suggested ones as a group.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onOpen = vi.fn();
    render(
      <Select
        label="模型"
        value="b"
        onChange={onChange}
        onOpen={onOpen}
        options={[
          { value: "b", label: "b", group: "推荐" },
          { value: "a", label: "a", group: "推荐" },
          { value: "a", label: "a", group: "服务商提供（2）" },
          { value: "c", label: "c", group: "服务商提供（2）" },
          { value: "other", label: "其他模型…" },
        ]}
      />,
    );
    const select = screen.getByLabelText("模型");
    expect(
      screen.getAllByRole("group").map((g) => [g.getAttribute("label"), g.children.length]),
    ).toEqual([
      ["推荐", 2],
      ["服务商提供（2）", 2],
    ]);
    expect(select.lastElementChild).toHaveTextContent("其他模型…");
    await user.pointer({ keys: "[MouseLeft>]", target: select });
    expect(onOpen).toHaveBeenCalled();
    onOpen.mockClear();
    select.blur();
    await user.tab();
    expect(onOpen).toHaveBeenCalledTimes(1);
    await user.selectOptions(select, "c");
    expect(onChange).toHaveBeenLastCalledWith("c");
  });
});
