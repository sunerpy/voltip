// The wave on the talk card (docs/mobile-rn.md §5): it reads the levels at every frame, says how
// loud it is to a screen reader, and stands still with reduced motion.
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { AccessibilityInfo, StyleSheet, View, type ViewStyle } from "react-native";
import { PaperProvider } from "react-native-paper";

import { appTheme } from "../theme/themes";
import { Wave } from "./Wave";
import { type LevelSample, WAVE } from "./waveBars";

const bars = () =>
  screen
    .getByTestId("wave")
    .children.map((bar) =>
      typeof bar === "string" ? {} : (StyleSheet.flatten(bar.props.style as ViewStyle) ?? {}),
    );
const middle = () => bars()[(WAVE.bars - 1) / 2];

async function show(samples: () => readonly LevelSample[], reduced: boolean) {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(reduced);
  const view = await render(
    <PaperProvider theme={appTheme("glass")}>
      <View>
        <Wave testID="wave" label="音量" samples={samples} />
      </View>
    </PaperProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the wave on the talk card", () => {
  it("draws the levels as they come and says how loud it is", async () => {
    let samples: LevelSample[] = [];
    const view = await show(() => samples, false);
    expect(bars()).toHaveLength(WAVE.bars);
    const low = middle();
    expect(screen.getByLabelText("音量")).toHaveAccessibilityValue({ min: 0, max: 100, now: 0 });
    samples = [{ t: Date.now(), level: 0.9 }];
    await waitFor(() => {
      expect(Number(middle()?.height)).toBeGreaterThan(Number(low?.height) * 3);
      expect(middle()?.backgroundColor).not.toBe(low?.backgroundColor);
    });
    expect(screen.getByLabelText("音量")).toHaveAccessibilityValue({ now: 90 });
    await view.unmount();
  });

  it("with reduced motion only the level it says changes", async () => {
    let samples: LevelSample[] = [];
    const view = await show(() => samples, true);
    const still = bars();
    samples = [{ t: Date.now(), level: 1 }];
    await waitFor(() => {
      expect(screen.getByLabelText("音量")).toHaveAccessibilityValue({ now: 100 });
    });
    expect(bars()).toEqual(still);
    await view.unmount();
  });
});
