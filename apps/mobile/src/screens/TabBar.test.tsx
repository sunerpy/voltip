import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { THEME_IDS } from "@voltip/shared";
import { screen } from "@testing-library/react";
import { renderApp } from "../test/render";

const tokens = readFileSync(
  resolve(import.meta.dirname, "../../../../packages/ui/src/tokens.css"),
  "utf8",
);

/** `--name` of `theme`, from its block in tokens.css. */
function token(theme: string, name: string): string {
  const block = tokens.slice(tokens.indexOf(`:root[data-theme="${theme}"]`));
  return new RegExp(`--${name}: ([^;]+);`).exec(block)?.[1] ?? "";
}

describe("the phone's tab bar", () => {
  // The desktop sidebar's shade for the current page is white in the light glass themes, as is this
  // bar: the tab in view was marked in white on white.
  it("regression: the tab in view is marked in a colour the bar does not have, in every theme", async () => {
    renderApp();
    const current = await screen.findByTestId("tab-talk");
    expect(current).toHaveAttribute("aria-current", "page");
    const mark = /bg-([a-z-]+)/.exec(current.querySelector("span")?.className ?? "")?.[1] ?? "";
    const clear = THEME_IDS.filter((theme) => {
      const [on, bar] = [token(theme, mark), token(theme, "surface")].map((hex) =>
        [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
      );
      // Apart by more than a rounding step or two in at least one channel.
      return (on ?? []).some((v, i) => Math.abs(v - (bar?.[i] ?? v)) >= 16);
    });
    expect(clear).toEqual([...THEME_IDS]);
  });
});
