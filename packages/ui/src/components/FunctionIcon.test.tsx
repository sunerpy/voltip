import { render, screen } from "@testing-library/react";
import { FUNCTION_ICONS, FunctionIcon, type FunctionKind } from "./FunctionIcon";

const KINDS = Object.keys(FUNCTION_ICONS) as FunctionKind[];

describe("FunctionIcon", () => {
  it("draws each function's glyph on a soft block, never a solid one", () => {
    const { container } = render(
      <>
        {KINDS.map((kind) => (
          <FunctionIcon key={kind} kind={kind} />
        ))}
      </>,
    );
    expect(KINDS).toEqual(["talk", "translate", "ask", "polish", "edit", "home", "phone"]);
    const blocks = [...container.querySelectorAll<HTMLElement>("[data-function]")];
    expect(new Set(blocks.map((b) => b.querySelector("svg")?.dataset["icon"])).size).toBe(7);
    for (const block of blocks) {
      expect(block.className).toMatch(/\bbg-[a-z-]+-soft\b/);
      expect(block).toHaveAttribute("aria-hidden", "true");
      expect(block).toHaveStyle({ width: "40px", height: "40px", borderRadius: "12px" });
    }
    // The three ways to speak are told apart by colour as well.
    expect(blocks[0]).toHaveClass("bg-fn-talk-soft", "text-fn-talk-icon");
    expect(blocks[1]).toHaveClass("bg-fn-translate-soft", "text-fn-translate-icon");
    expect(blocks[2]).toHaveClass("bg-fn-ask-soft", "text-fn-ask-icon");
  });

  it("gives voice edit, which is a part of asking, the question's colour and a pencil", () => {
    const { container } = render(<FunctionIcon kind="edit" />);
    const block = container.firstElementChild;
    expect(block).toHaveClass("bg-fn-ask-soft", "text-fn-ask-icon");
    expect(block?.querySelector("svg")).toHaveAttribute("data-icon", "edit");
  });

  it("scales as a whole and takes a name where nothing beside it gives one", () => {
    render(<FunctionIcon kind="ask" size={30} label="AI 助手" className="extra" />);
    const block = screen.getByRole("img", { name: "AI 助手" });
    expect(block).toHaveStyle({ width: "30px", borderRadius: "9px" });
    expect(block).toHaveClass("extra");
    expect(block.querySelector("svg")).toHaveAttribute("width", "14");
  });
});
