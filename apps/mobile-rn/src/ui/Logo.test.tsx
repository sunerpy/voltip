import { render } from "@testing-library/react-native";
import { LOGO_COLORS, LOGO_PATHS } from "@voltip/shared";
import { PaperProvider } from "react-native-paper";
import { processColor } from "react-native";

import { appTheme } from "../theme/themes";
import { Logo } from "./Logo";

type Node = { type: string; props: Record<string, unknown>; children: Node[] | null };

/** Every host element of the rendered tree, depth first. */
function nodes(tree: unknown): Node[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  const node = tree as Node;
  return [node, ...(node.children ?? []).flatMap(nodes)];
}

describe("Logo", () => {
  it.each([
    ["glass", LOGO_COLORS.light],
    ["glass_dark", LOGO_COLORS.dark],
  ] as const)("draws the app mark in the colours of the %s theme", async (theme, colors) => {
    const view = await render(
      <PaperProvider theme={appTheme(theme)}>
        <Logo size={26} />
      </PaperProvider>,
    );
    const all = nodes(view.toJSON());
    // react-native-svg hands the view box to the native view as vbWidth / vbHeight.
    const svg = all.find((node) => node.props.vbWidth !== undefined);
    expect(svg?.props).toEqual(expect.objectContaining({ vbWidth: 1024, vbHeight: 1024 }));
    const fill = (kind: string) =>
      all.filter((node) => node.type.includes(kind)).map((node) => node.props.fill);
    expect(fill("Rect")).toEqual([{ type: 0, payload: processColor(colors.tile) }]);
    expect(fill("Group")).toContainEqual({ type: 0, payload: processColor(colors.mark) });
    const paths = all.filter((node) => node.type.includes("Path")).map((node) => node.props.d);
    expect(paths).toEqual([...LOGO_PATHS]);
  });
});
