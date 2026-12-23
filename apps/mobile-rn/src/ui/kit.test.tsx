// The kit's building blocks on their own (the screens' tests cover them in place).
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AccessibilityInfo, Animated, StyleSheet, View, type ViewStyle } from "react-native";
import { Provider as PaperProvider, Text } from "react-native-paper";

import { contrast } from "../test/contrast";
import { appTheme } from "../theme/themes";
import { TILE_ROW_TEXT } from "./IconTile";
import {
  FilterChips,
  Lamp,
  NavRow,
  Rows,
  Section,
  Segmented,
  StateLine,
  SwitchRow,
  floatShadow,
} from "./kit";

describe("the flat themes", () => {
  it("regression: the chosen segment is told from the others without a colour", async () => {
    // In 明亮 and 暗黑 the accent is the ink: the label lost the blue that marked the choice, on a
    // ground of 1.07:1.
    for (const id of ["light", "dark"] as const) {
      const theme = appTheme(id);
      const view = await render(
        <PaperProvider theme={theme}>
          <Segmented
            label="录音方式"
            value="tap"
            options={[
              { value: "hold", label: "按住", testID: "hold" },
              { value: "tap", label: "点按", testID: "tap" },
            ]}
            onChange={() => undefined}
          />
        </PaperProvider>,
      );
      const edge = theme.colors.outline;
      expect(contrast(edge, theme.voltip.track)).toBeGreaterThanOrEqual(3);
      expect(screen.getByTestId("tap")).toHaveStyle({ borderWidth: 1, borderColor: edge });
      expect(screen.getByTestId("hold")).toHaveStyle({
        borderWidth: 1,
        borderColor: "transparent",
      });
      expect(screen.getByText("点按")).toHaveStyle({ fontWeight: "600" });
      expect(screen.getByText("按住")).toHaveStyle({ fontWeight: "500" });
      await view.unmount();
    }
  });

  it("have no shadow under a card; what floats over the page keeps its own", async () => {
    for (const [id, flat] of [
      ["light", true],
      ["dark", true],
      ["glass", false],
      ["graphite", false],
    ] as const) {
      const theme = appTheme(id);
      expect(theme.voltip.flat).toBe(flat);
      const view = await render(
        <PaperProvider theme={theme}>
          <Section testID="card">
            <Text>row</Text>
          </Section>
        </PaperProvider>,
      );
      const shadows = JSON.stringify(view.toJSON()).includes('"boxShadow"');
      expect(shadows).toBe(!flat);
      expect(floatShadow(theme, 16, 40, 0.16)).toHaveProperty("boxShadow");
      await view.unmount();
    }
  });
});

describe("StateLine", () => {
  it("regression: beside a title that takes the rest of a row, it leaves the title its room", async () => {
    // Device Farm, Xiaomi 13, 2026-10-09 (user report 「配对后详情页和很多页面上方空白太多」): the
    // status line's text took the whole row (flex: 1), the computer's name beside it on the
    // device card got no width and wrapped one character per invisible line, and the card grew a
    // screen of blank space at its top; the history entry's header had the same row. The text
    // now takes its own width and shrinks (wrapping) only when the row needs the room.
    await render(
      <PaperProvider theme={appTheme("light")}>
        <View style={{ flexDirection: "row" }}>
          <Text style={{ flex: 1 }}>Device Farm 测试电脑</Text>
          <StateLine tone="ok" testID="line">
            在线 · 经中继
          </StateLine>
        </View>
      </PaperProvider>,
    );
    const text = screen.getByText("在线 · 经中继");
    expect(text).not.toHaveStyle({ flex: 1 });
    expect(text).toHaveStyle({ flexShrink: 1 });
    expect(screen.getByTestId("line")).toHaveStyle({ flexShrink: 1 });
  });
});

describe("a group's title", () => {
  it("regression: a button too wide to stand beside it goes under it", async () => {
    // 反馈 in English at 360 dp and 1.3 × text: the title took what the button left (flex: 1), and
    // "Attachments (optional)" ran down the page a letter or two a line. The row now breaks when
    // the title's own width and the button's do not fit, and the title has a line to itself.
    await render(
      <PaperProvider theme={appTheme("light")}>
        <Section title="Attachments (optional)" right={<Text>Add an image or a video</Text>}>
          <Text>row</Text>
        </Section>
      </PaperProvider>,
    );
    const title = screen.getByText("Attachments (optional)");
    expect(title.parent).toHaveStyle({ flexDirection: "row", flexWrap: "wrap" });
    const { flex, flexBasis, flexGrow, flexShrink } =
      StyleSheet.flatten(title.props.style as ViewStyle) ?? {};
    expect({ flex, flexBasis, flexGrow, flexShrink }).toEqual({
      flex: undefined,
      flexBasis: undefined,
      flexGrow: 1,
      flexShrink: 1,
    });
  });
});

describe("a filter row", () => {
  it("says which filter is chosen, asks for another, and leaves each 44 dp to touch", async () => {
    const change = jest.fn();
    await render(
      <PaperProvider theme={appTheme("light")}>
        <FilterChips
          label="筛选"
          value="all"
          onChange={change}
          options={[
            { value: "all", label: "全部", testID: "filter-all" },
            { value: "starred", label: "收藏", icon: "star-outline", testID: "filter-starred" },
          ]}
        />
      </PaperProvider>,
    );
    expect(screen.getByRole("button", { name: "全部" })).toBeSelected();
    const starred = screen.getByRole("button", { name: "收藏" });
    expect(starred).not.toBeSelected();
    await fireEvent.press(starred);
    expect(change).toHaveBeenCalledWith("starred");
    const { minHeight } = StyleSheet.flatten(starred.props.style as ViewStyle) ?? {};
    const { top, bottom } = starred.props.hitSlop as { top: number; bottom: number };
    expect(Number(minHeight) + top + bottom).toBeGreaterThanOrEqual(44);
  });
});

describe("a card's rows", () => {
  const rows = (children: ReactNode) =>
    render(
      <PaperProvider theme={appTheme("light")}>
        <Rows>{children}</Rows>
      </PaperProvider>,
    );

  it("start the line between them where their text starts, past an icon block", async () => {
    const view = await rows([
      <NavRow key="a" icon="translate" title="识别语言" onPress={jest.fn()} />,
      <SwitchRow
        key="b"
        icon="star"
        hue="polish"
        title="AI 润色"
        value
        onValueChange={jest.fn()}
      />,
    ]);
    expect(screen.getByTestId("row-divider")).toHaveStyle({ marginLeft: TILE_ROW_TEXT });
    await view.unmount();
    await rows([
      <NavRow key="a" title="识别语言" onPress={jest.fn()} />,
      <NavRow key="b" title="中文字形" onPress={jest.fn()} />,
    ]);
    expect(screen.getByTestId("row-divider")).toHaveStyle({ marginLeft: 16 });
  });
});

describe("a lamp", () => {
  it.each([false, true])(
    "breathes unless the system asks for less motion (%s)",
    async (reduced) => {
      jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(reduced);
      const loop = jest.spyOn(Animated, "loop");
      const { unmount } = await render(
        <PaperProvider theme={appTheme("light")}>
          <Lamp tone="accent" pulse />
        </PaperProvider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      loop.mockClear();
      await unmount();
      await render(
        <PaperProvider theme={appTheme("light")}>
          <Lamp tone="accent" pulse />
        </PaperProvider>,
      );
      expect(loop.mock.calls.length > 0).toBe(!reduced);
      jest.restoreAllMocks();
    },
  );
});
