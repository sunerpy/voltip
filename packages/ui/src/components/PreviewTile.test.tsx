import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { PreviewTile, PreviewTiles } from "./PreviewTile";

type Shape = "round" | "square" | "wide";

function Shapes({ start = "round", onPick }: { start?: Shape; onPick?: (shape: Shape) => void }) {
  const [shape, setShape] = useState<Shape>(start);
  return (
    <PreviewTiles<Shape>
      label="形状"
      min={100}
      value={shape}
      onChange={(next) => {
        setShape(next);
        onPick?.(next);
      }}
      options={[
        { value: "round", name: "圆形", caption: "默认", description: "四角为圆角" },
        { value: "square", name: "方形" },
        { value: "wide", name: "宽形" },
      ]}
      preview={(value, playing) => (
        <span data-testid={`picture-${value}`}>{playing ? "playing" : "still"}</span>
      )}
    />
  );
}

const playing = () =>
  ["round", "square", "wide"].filter(
    (value) => screen.getByTestId(`picture-${value}`).textContent === "playing",
  );

describe("PreviewTiles", () => {
  it("is a radio group of named pictures; a click chooses, and the choice is marked", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Shapes onPick={onPick} />);
    const group = screen.getByRole("radiogroup", { name: "形状" });
    const round = within(group).getByRole("radio", { name: "圆形" });
    expect(round).toBeChecked();
    expect(round).toHaveAccessibleDescription("四角为圆角");
    expect(round).toHaveTextContent("默认");
    const square = within(group).getByRole("radio", { name: "方形" });
    expect(square).not.toHaveAttribute("aria-describedby");
    await user.click(square);
    expect(onPick).toHaveBeenCalledExactlyOnceWith("square");
    expect(square).toBeChecked();
    expect(round).not.toBeChecked();
  });

  it("regression: a name beside its caption is never cut short: it takes a second line", () => {
    // 「Warms with the voice」 beside 「Default」, seven in a row.
    render(<Shapes />);
    for (const name of ["圆形", "方形"]) {
      expect(screen.getByText(name)).toHaveClass("wrap-break-word");
      expect(screen.getByText(name)).not.toHaveClass("truncate");
    }
  });

  it("regression: a tile with a caption keeps its name on the line of the others", () => {
    // 「默认」 beside the first name set it in a taller line: the name and what stands under it came
    // 3 px lower than in the next tiles.
    render(<Shapes />);
    const line = (name: string) =>
      [...screen.getByText(name).classList].filter((c) => c.startsWith("leading-"));
    expect(line("圆形")).toEqual(line("方形"));
  });

  it("is one stop for Tab; the arrow keys, Home and End choose, around the ends", async () => {
    const user = userEvent.setup();
    render(<Shapes start="square" />);
    await user.tab();
    expect(screen.getByRole("radio", { name: "方形" })).toHaveFocus();
    const reached: (string | null | undefined)[] = [];
    for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "Home", "ArrowUp", "End"]) {
      await user.keyboard(`{${key}}`);
      expect(document.activeElement).toBeChecked();
      reached.push(document.activeElement?.getAttribute("aria-label"));
    }
    expect(reached).toEqual(["宽形", "圆形", "宽形", "圆形", "宽形", "宽形"]);
    // Other keys, and shortcuts with the arrows, are not the group's.
    for (const event of [{ key: "a" }, { key: "ArrowLeft", altKey: true }])
      fireEvent.keyDown(screen.getByRole("radio", { name: "宽形" }), event);
    expect(screen.getByRole("radio", { name: "宽形" })).toBeChecked();
    await user.tab();
    expect(document.body).toHaveFocus();
  });

  it("only the chosen picture and the one looked at move", async () => {
    const user = userEvent.setup();
    render(<Shapes />);
    expect(playing()).toEqual(["round"]);
    await user.hover(screen.getByRole("radio", { name: "宽形" }));
    expect(playing()).toEqual(["round", "wide"]);
    await user.hover(screen.getByRole("radio", { name: "方形" }));
    expect(playing()).toEqual(["round", "square"]);
    await user.unhover(screen.getByRole("radio", { name: "方形" }));
    expect(playing()).toEqual(["round"]);
  });

  it("in groups they stand under the groups' names, and are still one choice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <PreviewTiles
        label="形状"
        min={100}
        value="square"
        onChange={onChange}
        options={[
          { value: "round", name: "圆形", group: "常用" },
          { value: "star", name: "星形", group: "更多" },
          { value: "square", name: "方形", group: "常用" },
        ]}
        preview={() => <span />}
      />,
    );
    const all = screen.getByRole("radiogroup", { name: "形状" });
    const names = (group: string) =>
      within(within(all).getByRole("group", { name: group }))
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label"));
    expect(names("常用")).toEqual(["圆形", "方形"]);
    expect(names("更多")).toEqual(["星形"]);
    expect(screen.getByText("常用")).toBeVisible();
    // One stop for Tab, and the arrow keys go from one group into the next.
    await user.tab();
    expect(screen.getByRole("radio", { name: "方形" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "星形" })).toHaveFocus();
    expect(onChange).toHaveBeenLastCalledWith("star");
    await user.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith("round");
  });

  it("with columns of its own a group stands in those, not in as many as fit", () => {
    render(
      <PreviewTiles
        label="形状"
        columns="grid-cols-2 @min-[20rem]:grid-cols-4"
        value="square"
        onChange={() => undefined}
        options={["round", "square", "star", "wide"].map((value) => ({ value, name: value }))}
        preview={() => <span />}
      />,
    );
    const grid = screen.getByRole("radio", { name: "square" }).parentElement;
    expect(grid).toHaveClass("grid-cols-2", "@min-[20rem]:grid-cols-4");
    expect(grid?.style.gridTemplateColumns).toBe("");
    // The columns go by the room the tiles have.
    expect(grid?.closest("[class~='@container']")).not.toBeNull();
  });

  it("one group alone needs no name over it", () => {
    render(<Shapes />);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("with a value it does not list, Tab still reaches the first one", async () => {
    const user = userEvent.setup();
    render(<Shapes start={"triangle" as Shape} />);
    await user.tab();
    expect(screen.getByRole("radio", { name: "圆形" })).toHaveFocus();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  });
});

describe("PreviewTile", () => {
  it("a disabled one cannot be chosen", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <PreviewTile name="圆形" selected={false} disabled onSelect={onSelect}>
        <span>picture</span>
      </PreviewTile>,
    );
    await user.click(screen.getByRole("radio", { name: "圆形" }));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
