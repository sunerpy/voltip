// The talk button (docs/mobile-rn.md §5): its states tell apart by more than their colour, its rings
// follow the microphone while it records, and with reduced motion nothing in it moves.
import { act, render, screen } from "@testing-library/react-native";
import { THEME_IDS } from "@voltip/shared";
import { AccessibilityInfo, Animated, StyleSheet, Text, type ViewStyle } from "react-native";
import { PaperProvider } from "react-native-paper";

import { appTheme } from "../theme/themes";
import { MIC_STATES, MicButton, type MicButtonProps } from "./MicButton";
import { micBall } from "./mic";

/** React Native's own readings: what it cannot read it draws as nothing. */
const { default: readImage } = jest.requireActual<{
  default: (css: string) => readonly { type: string; colorStops: readonly unknown[] }[];
}>("react-native/Libraries/StyleSheet/processBackgroundImage");
const { default: readShadow } = jest.requireActual<{
  default: (css: string) => readonly { inset?: boolean }[];
}>("react-native/Libraries/StyleSheet/processBoxShadow");

const button = (props: MicButtonProps, theme = appTheme("glass")) => (
  <PaperProvider
    theme={theme}
    settings={{
      icon: ({ name, color }) => (
        <Text testID="glyph" style={{ color }}>
          {name}
        </Text>
      ),
    }}>
    <MicButton testID="mic" {...props} />
  </PaperProvider>
);
const style = (testID: string, i = 0) =>
  StyleSheet.flatten(screen.getAllByTestId(testID)[i]?.props.style as ViewStyle) ?? {};
const scale = (i: number) =>
  (style("phone-mic-halo", i).transform as readonly { scale?: number }[] | undefined)?.[0]?.scale;

function reducedMotion(on: boolean) {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(on);
}

/** Renders it and lets the system's answer about reduced motion arrive. */
async function show(props: MicButtonProps, theme = appTheme("glass")) {
  const view = await render(button(props, theme));
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the talk button", () => {
  it("draws each state with a sign of its own, not with a colour alone", async () => {
    reducedMotion(true);
    const signs: string[] = [];
    for (const state of MIC_STATES) {
      const view = await show({ state });
      const band = screen.queryByTestId("phone-mic-band");
      signs.push(
        [
          screen.getByTestId("glyph").props.children as string,
          `${screen.getAllByTestId("phone-mic-halo").length} rings`,
          band === null ? "no band" : "band",
        ].join(", "),
      );
      await view.unmount();
    }
    expect(signs).toEqual([
      "microphone-outline, 2 rings, no band",
      "microphone-outline, 3 rings, no band",
      "microphone-outline, 2 rings, band",
      "creation-outline, 2 rings, band",
      "check, 2 rings, no band",
      "alert-outline, 2 rings, no band",
    ]);
  });

  it("is 120 dp across, and as large as it is told", async () => {
    reducedMotion(true);
    const view = await show({ state: "idle" });
    expect(screen.getByTestId("mic")).toHaveStyle({ width: 120, height: 120 });
    await view.unmount();
    await show({ state: "idle", size: 64 });
    expect(screen.getByTestId("mic")).toHaveStyle({ width: 64, height: 64 });
  });

  it("while it records its rings grow with the level and never close on the ball", async () => {
    reducedMotion(false);
    const level = new Animated.Value(0);
    await show({ state: "recording", level });
    const quiet = [scale(0), scale(1), scale(2)] as number[];
    for (const size of quiet) expect(size).toBeGreaterThan(1.05);
    await act(async () => {
      level.setValue(1);
      await Promise.resolve();
    });
    const loud = [scale(0), scale(1), scale(2)] as number[];
    loud.forEach((size, i) => {
      expect(size).toBeGreaterThan(quiet[i] ?? Infinity);
    });
    // The talk card leaves room for the widest of them (PhoneMic.tsx).
    expect(Math.max(...loud)).toBeLessThanOrEqual(2);
  });

  it("with reduced motion its rings keep one size and the band does not turn", async () => {
    reducedMotion(true);
    const level = new Animated.Value(0);
    const view = await show({ state: "recording", level });
    const before = [scale(0), scale(1), scale(2)];
    await act(async () => {
      level.setValue(1);
      await Promise.resolve();
    });
    expect([scale(0), scale(1), scale(2)]).toEqual(before);
    await view.unmount();
    for (const state of ["transcribing", "polishing"] as const) {
      const band = await show({ state });
      expect(style("phone-mic-band").transform).toBeUndefined();
      await band.unmount();
    }
  });

  it("turns the band while the text is recognised or polished", async () => {
    reducedMotion(false);
    const loop = jest.spyOn(Animated, "loop");
    await show({ state: "polishing" });
    expect(loop).toHaveBeenCalledTimes(1);
    expect(style("phone-mic-band").transform).toEqual([{ rotate: expect.any(String) as string }]);
  });

  it("says that letting go discards the recording, and pales while nothing can start", async () => {
    reducedMotion(true);
    const theme = appTheme("glass");
    const view = await show({ state: "recording", discard: true });
    expect(screen.getByTestId("glyph")).toHaveTextContent("close");
    expect(style("phone-mic-ball").backgroundColor).toBe(micBall(theme, "danger").mid);
    await view.unmount();
    await show({ state: "idle", off: true });
    expect(style("mic").opacity).toBeLessThan(1);
  });

  it.each(THEME_IDS)("%s: React Native reads its lights and shadows", async (id) => {
    reducedMotion(true);
    const theme = appTheme(id);
    for (const state of MIC_STATES) {
      const view = await show({ state }, theme);
      const ball = style("phone-mic-ball") as ViewStyle & { backgroundImage: string };
      const lights = readImage(ball.backgroundImage);
      expect(lights.map((l) => l.type)).toEqual(
        state === "recording" ? ["linear-gradient"] : ["radial-gradient", "linear-gradient"],
      );
      expect(lights.at(-1)?.colorStops).toHaveLength(3);
      // Under it a glow, and at rest a shade inside its lower rim.
      expect(readShadow(ball.boxShadow as string)).toHaveLength(state === "recording" ? 1 : 2);
      // The ball has a colour of its own under them.
      expect(ball.backgroundColor).toMatch(/^#[0-9a-f]{6}$/);
      await view.unmount();
    }
  });
});
