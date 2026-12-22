// The switch of the app (docs/mobile-rn.md §5), drawn like the desktop's: the accent when on, a quiet
// track when off, and a knob that reads on both. Android's own looks different on every maker's
// phone, and its thin track is hard to see on the glass cards.
import { useEffect, useState } from "react";
import { Animated, Pressable, StyleSheet, View } from "react-native";

import type { AppTheme } from "../theme/themes";
import { useAppTheme } from "../theme/useAppTheme";
import { useReducedMotion } from "./motion";
import { mix } from "./statTile";

const WIDTH = 46;
const HEIGHT = 27;
const KNOB = 21;
const INSET = (HEIGHT - KNOB) / 2;
const TRAVEL = WIDTH - KNOB - 2 * INSET;

export function toggleColours(theme: AppTheme, on: boolean): { track: string; knob: string } {
  return on
    ? { track: theme.colors.primary, knob: theme.colors.onPrimary }
    : { track: mix(theme.colors.surface, theme.voltip.subtle, 0.45), knob: "#ffffff" };
}

/** The switch alone: part of a row that is one switch as a whole. */
export function ToggleMark({ value, disabled = false }: { value: boolean; disabled?: boolean }) {
  const colours = toggleColours(useAppTheme(), value);
  const still = useReducedMotion();
  const [at] = useState(() => new Animated.Value(value ? 1 : 0));
  useEffect(() => {
    if (still) {
      at.setValue(value ? 1 : 0);
      return;
    }
    const slide = Animated.timing(at, {
      toValue: value ? 1 : 0,
      duration: 140,
      useNativeDriver: true,
    });
    slide.start();
    return () => {
      slide.stop();
    };
  }, [value, still, at]);
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.track, { backgroundColor: colours.track }, disabled && { opacity: 0.45 }]}>
      <Animated.View
        style={[
          styles.knob,
          {
            backgroundColor: colours.knob,
            transform: [
              { translateX: at.interpolate({ inputRange: [0, 1], outputRange: [0, TRAVEL] }) },
            ],
          },
        ]}
      />
    </View>
  );
}

/** A switch of its own, 44 dp to touch. */
export function Toggle({
  value,
  onValueChange,
  label,
}: {
  value: boolean;
  onValueChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => {
        onValueChange(!value);
      }}
      style={styles.touch}>
      <ToggleMark value={value} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  touch: { minWidth: 48, minHeight: 44, alignItems: "center", justifyContent: "center" },
  track: { width: WIDTH, height: HEIGHT, borderRadius: HEIGHT / 2, padding: INSET },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.25)",
  },
});
