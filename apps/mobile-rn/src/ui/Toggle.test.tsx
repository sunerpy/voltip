// The app's switch (docs/mobile-rn.md §5): 44 dp to touch, on or off to a screen reader, and seen on
// every theme's card in both positions.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { THEME_IDS } from "@voltip/shared";
import { AccessibilityInfo, StyleSheet, type ViewStyle } from "react-native";
import { PaperProvider } from "react-native-paper";

import { contrast } from "../test/contrast";
import { appTheme } from "../theme/themes";
import { Toggle, toggleColours } from "./Toggle";

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the switch", () => {
  it.each([false, true])(
    "asks for the other position when pressed (reduced motion: %s)",
    async (still) => {
      jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(still);
      const change = jest.fn();
      const ui = (value: boolean) => (
        <PaperProvider theme={appTheme("glass")}>
          <Toggle label="启用 飞书" value={value} onValueChange={change} />
        </PaperProvider>
      );
      const { rerender } = await render(ui(false));
      await act(async () => {
        await Promise.resolve();
      });
      const it = () => screen.getByRole("switch", { name: "启用 飞书" });
      expect(it()).not.toBeChecked();
      const box = StyleSheet.flatten(it().props.style as ViewStyle) ?? {};
      expect(box.minWidth).toBeGreaterThanOrEqual(44);
      expect(box.minHeight).toBeGreaterThanOrEqual(44);
      await fireEvent.press(it());
      expect(change).toHaveBeenLastCalledWith(true);
      await rerender(ui(true));
      expect(it()).toBeChecked();
      await fireEvent.press(it());
      expect(change).toHaveBeenLastCalledWith(false);
    },
  );

  it.each(THEME_IDS)(
    "%s: track and knob can be told apart, and the on track from the card",
    (id) => {
      const theme = appTheme(id);
      const [on, off] = [toggleColours(theme, true), toggleColours(theme, false)];
      expect(contrast(on.track, theme.colors.surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(on.knob, on.track)).toBeGreaterThanOrEqual(3);
      expect(contrast(off.knob, off.track)).toBeGreaterThanOrEqual(1.8);
      expect(on.track).not.toBe(off.track);
    },
  );
});
