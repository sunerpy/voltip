import { describe, expect, it } from "vitest";
import { entryPreview, parseInline, parseRichText, plainText, webLink } from "./rich-text";

const item = (text: string, ...children: ReturnType<typeof parseRichText>) => ({ text, children });

describe("an answer's formatting, read into data (docs/dictation.md §39.3)", () => {
  it("knows headings, lists, numbered lists, code blocks and paragraphs that keep their lines", () => {
    expect(
      parseRichText(
        [
          "**8080 端口被占用了**",
          "",
          "## 怎么办 ##",
          "- 查出占用的程序：`lsof -i :8080`",
          "- 结束它",
          "",
          "3. 换一个端口",
          "4) 重新启动",
          "```bash",
          "kill -9 1234",
          "  # done",
          "```",
          "第一行",
          "第二行",
        ].join("\r\n"),
      ),
    ).toEqual([
      { kind: "paragraph", text: "**8080 端口被占用了**" },
      { kind: "heading", level: 2, text: "怎么办" },
      {
        kind: "list",
        start: undefined,
        items: [item("查出占用的程序：`lsof -i :8080`"), item("结束它")],
      },
      { kind: "list", start: 3, items: [item("换一个端口"), item("重新启动")] },
      { kind: "code", text: "kill -9 1234\n  # done" },
      { kind: "paragraph", text: "第一行\n第二行" },
    ]);
  });

  it("puts what is indented under its item: more lines, another list, code; a gap does not end the list", () => {
    expect(
      parseRichText(
        [
          "1. 安装",
          "   先装依赖",
          "",
          "   ```",
          "   pnpm i",
          "   ```",
          "",
          "2. 启动",
          "\t- 开发",
          "\t- 发布",
          "",
          "完。",
        ].join("\n"),
      ),
    ).toEqual([
      {
        kind: "list",
        start: 1,
        items: [
          item("安装\n先装依赖", { kind: "code", text: "pnpm i" }),
          item("启动", { kind: "list", start: undefined, items: [item("开发"), item("发布")] }),
        ],
      },
      { kind: "paragraph", text: "完。" },
    ]);
  });

  it("a code block that is never closed runs to the end; signs that start nothing are text", () => {
    expect(parseRichText("```\na\n\nb")).toEqual([{ kind: "code", text: "a\n\nb" }]);
    for (const text of [
      "#标签",
      "-5 度",
      "3.5 万",
      "* ",
      "| a | b |",
      "> 引用",
      "<b>粗</b>",
      "---",
    ])
      expect(parseRichText(text)).toEqual([{ kind: "paragraph", text }]);
    expect(parseRichText("  \n\n")).toEqual([]);
  });

  it("always comes to an end, whatever the indents are", () => {
    const text = "  - a\n - b\n- c\n      - d\n   1. e\n- f\n\n\n  - g";
    const words = JSON.stringify(parseRichText(text));
    for (const letter of "abcdefg") expect(words).toContain(`"${letter}"`);
  });

  it("knows bold, inline code and links inside a line, one inside another", () => {
    expect(
      parseInline('把 **`a` 和 b** 改成 ``x`y``，见 [文档 **二**](https://e.com/a_(b)?q=1 "t")。'),
    ).toEqual([
      { kind: "text", text: "把 " },
      {
        kind: "bold",
        children: [
          { kind: "code", text: "a" },
          { kind: "text", text: " 和 b" },
        ],
      },
      { kind: "text", text: " 改成 " },
      { kind: "code", text: "x`y" },
      { kind: "text", text: "，见 " },
      {
        kind: "link",
        url: "https://e.com/a_(b)?q=1",
        children: [
          { kind: "text", text: "文档 " },
          { kind: "bold", children: [{ kind: "text", text: "二" }] },
        ],
      },
      { kind: "text", text: "。" },
    ]);
    // Signs that stand for themselves.
    for (const text of ["2 ** 3 ** 4", "a*b*c", "`", "[x]", "[x](y z)", "**"])
      expect(parseInline(text)).toEqual([{ kind: "text", text }]);
  });

  it("only a web address is a link; anything else stays in the text, address and all", () => {
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ms-settings:privacy",
      "data:text/html,x",
      "/history",
      "example.com",
      "https://",
    ]) {
      const text = `点 [这里](${url})`;
      expect({ url, link: webLink(url) }).toEqual({ url, link: undefined });
      expect(parseInline(text)).toEqual([{ kind: "text", text }]);
    }
    expect(webLink("HTTPS://E.com")).toBe("https://e.com/");
    expect(webLink("http://127.0.0.1:8080/a b")).toBe("http://127.0.0.1:8080/a%20b");
  });
});

describe("an answer on one line (docs/dictation.md §39.3)", () => {
  it("regression: a list of takes shows an answer's words, not the marks that format it", () => {
    // The history and the home page wrote 「## 结论 **可以**，见 [文档](https://…)」 in a row.
    expect(
      plainText(
        [
          "## 结论",
          "",
          "**可以**，见 [文档](https://example.com/a) 与 `cargo test`。",
          "第二行",
          "",
          "- 一",
          "  - **一之一**",
          "- 二",
          "",
          "3. 先",
          "4. 后",
          "",
          "```sh",
          "make",
          "  verify",
          "```",
        ].join("\n"),
      ),
    ).toBe("结论 可以，见 文档 与 cargo test。 第二行 一 一之一 二 3. 先 4. 后 make verify");
  });

  it("keeps what is no formatting", () => {
    for (const text of ["2 * 3 * 4 = 24", "a_b_c", "# ", "价格 [见附件]", "**未闭合"])
      expect(plainText(text)).toBe(text.trim());
    expect(plainText("  \n ")).toBe("");
  });

  it("only an answer is read that way: what was written into an application stays as it was", () => {
    const text = "**kwargs 和 `x`";
    expect(entryPreview({ kind: "ask", text })).toBe("**kwargs 和 x");
    expect(entryPreview({ kind: "dictation", text })).toBe(text);
    expect(
      entryPreview({ kind: "ask", text, edit: { instruction: "改写", selection: "旧" } }),
    ).toBe(text);
  });
});
