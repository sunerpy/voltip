// The recording's wave on the talk card (waveBars.ts).
import { memo, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppTheme } from "./kit";
import { useReducedMotion } from "./motion";
import { type LevelSample, WAVE, stillBars, waveBars } from "./waveBars";

/** 30 a second, as often as the microphone's level comes. */
const FRAME_MS = 32;
/** With reduced motion only the level the screen reader reads out changes. */
const STILL_MS = 500;
/** The phone draws it larger than the desktop's floating panel does. */
const SCALE = 1.5;

/** The time, on the screen's own clock and at most every `ms`; it stands while `paused`. */
function useFrame(ms: number, paused: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (paused) return;
    let id = requestAnimationFrame(function frame() {
      const at = Date.now();
      setNow((last) => (at - last >= ms ? at : last));
      id = requestAnimationFrame(frame);
    });
    return () => {
      cancelAnimationFrame(id);
    };
  }, [ms, paused]);
  return now;
}

/** `samples` is read at every frame: the levels come faster than the page around it should draw.
 *  `paused` while nothing shows it: another tab or page is in front. Only its own frames draw it, not
 *  the card's: paused, it stands. */
export const Wave = memo(function Wave({
  samples,
  label,
  paused = false,
  testID,
}: {
  samples: () => readonly LevelSample[];
  label: string;
  paused?: boolean;
  testID?: string;
}) {
  const theme = useAppTheme();
  const still = useReducedMotion();
  const now = useFrame(still ? STILL_MS : FRAME_MS, paused);
  const history = samples();
  const bars = still ? stillBars(theme.dark) : waveBars(history, now, theme.dark);
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{
        min: 0,
        max: 100,
        now: Math.round((history.at(-1)?.level ?? 0) * 100),
      }}
      style={styles.wave}>
      {bars.map(({ height, color }, i) => (
        <View
          key={i}
          style={{
            width: WAVE.bar * SCALE,
            height: height * SCALE,
            borderRadius: (WAVE.bar * SCALE) / 2,
            backgroundColor: color,
          }}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  wave: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: WAVE.gap * SCALE,
    height: (WAVE.max + 1) * SCALE,
  },
});
