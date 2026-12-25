import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RichText } from "./RichText";

const show = (text: string, onLink: (url: string) => void = () => undefined) =>
  render(<RichText text={text} onLink={onLink} />).container;

describe("RichText (docs/dictation.md §39.3)", () => {
  it("draws the kinds of formatting an answer has as elements, without their signs", () => {
    const root = show(
      [
        "## 结论",
        "**8080 端口被占用了**，先看 `lsof -i :8080`。",
        "",
        "- 结束进程",
        "- 换端口",
        "  1. 改配置",
        "",
        "```",
        "kill -9 1234",
        "```",
      ].join("\n"),
    );
    expect(root.textContent).not.toMatch(/[*#`]/);
    expect(screen.getByRole("heading", { name: "结论", level: 2 })).toHaveClass("font-semibold");
    expect(root.querySelector("strong")).toHaveTextContent("8080 端口被占用了");
    expect(screen.getByText("lsof -i :8080").tagName).toBe("CODE");
    const [outer, inner] = screen.getAllByRole("list");
    expect([outer?.tagName, inner?.tagName]).toEqual(["UL", "OL"]);
    expect(within(inner as HTMLElement).getByRole("listitem")).toHaveTextContent("改配置");
    // A long line of code scrolls in its own box.
    const code = root.querySelector("pre");
    expect(code).toHaveTextContent("kill -9 1234");
    expect(code?.className).toContain("overflow-x-auto");
  });

  it("never treats the text as HTML", () => {
    const text = '<img src=x onerror="alert(1)"> <b>粗</b>';
    const root = show(text);
    expect(root.querySelector("img, b")).toBeNull();
    expect(root).toHaveTextContent(text);
  });

  it("a link goes to the browser when it is pressed, with the mouse or Enter, and has no address of its own to follow", async () => {
    const user = userEvent.setup();
    const onLink = vi.fn();
    show("见 [官方文档](https://docs.example.com/guide)。", onLink);
    const link = screen.getByRole("link", { name: "官方文档" });
    expect(link).toHaveAttribute("title", "https://docs.example.com/guide");
    expect(link).not.toHaveAttribute("href");
    expect(onLink).not.toHaveBeenCalled();
    await user.click(link);
    expect(link).toHaveFocus();
    await user.keyboard("a{Enter}");
    expect(onLink.mock.calls).toEqual([
      ["https://docs.example.com/guide"],
      ["https://docs.example.com/guide"],
    ]);
  });

  it("anything but a web address is no link", () => {
    const text = "[这里](file:///etc/passwd) [那里](javascript:void)";
    show(text);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
