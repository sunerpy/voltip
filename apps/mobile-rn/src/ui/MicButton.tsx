// The talk button (docs/mobile-rn.md §5), drawn like the desktop's `MicButton`: a glass ball that
// turns solid while it records, with rings that follow how loud it is; an arc runs around it while
// the text is recognised, a band of colour while it is polished, and it says how the take ended.
// With reduced motion the rings keep one size and nothing turns.
import { useEffect, useMemo, useState } from "react";
import { Animated, StyleSheet, View, type ViewProps } from "react-native";
import { Icon } from "react-native-paper";
import Svg, { Circle } from "react-native-svg";

import type { FunctionHue } from "../theme/functions";
import { useAppTheme } from "./kit";
import { liveBall, micBall } from "./mic";
import { useReducedMotion } from "./motion";
import { alpha, mix } from "./statTile";

export const MIC_STATES = [
  "idle",
  "recording",
  "transcribing",
  "polishing",
  "done",
  "error",
] as const;
export type MicState = (typeof MIC_STATES)[number];

const HUE: Readonly<Record<MicState, FunctionHue>> = {
  idle: "talk",
  recording: "talk",
  transcribing: "talk",
  polishing: "polish",
  done: "ok",
  error: "warn",
};

const GLYPH: Readonly<Record<MicState, string>> = {
  idle: "microphone-outline",
  recording: "microphone-outline",
  transcribing: "microphone-outline",
  polishing: "creation-outline",
  done: "check",
  error: "alert-outline",
};

/** How far the rings of a recording ball reach past it, in balls, and how strongly each is drawn. */
const RINGS = [
  { reach: 0.32, opacity: 0.46 },
  { reach: 0.63, opacity: 0.28 },
  { reach: 0.93, opacity: 0.16 },
] as const;
/** The rings never close on the ball, so recording shows in a pause too. */
const CLOSED = 0.35;
/** The level the rings stand at with reduced motion. */
const STILL_LEVEL = 0.5;
/** A resting ball's two halos: how far each reaches, its fill and its edge. */
const HALOS = [
  { reach: 0.26, fill: 0.05, edge: 0.1 },
  { reach: 0.108, fill: 0.08, edge: 0.2 },
] as const;

/** The band around a working ball: its box reaches this far past the ball, its stroke in the
 *  142-wide drawing. */
const BAND = { reach: 0.092, box: 142, r: 68.5, stroke: 5 } as const;
const AROUND = 2 * Math.PI * BAND.r;
/** Pieces the polishing band is drawn from: nothing here draws a gradient that runs around. */
const PIECES = 40;

export interface MicButtonProps extends Omit<ViewProps, "children"> {
  state: MicState;
  /** How loud the microphone is, 0 to 1; followed while it records. */
  level?: Animated.Value;
  /** The ball's diameter in dp. Its rings reach up to twice that, which the caller leaves room for. */
  size?: number;
  /** Letting go discards the recording: the ball says so in the danger shade. */
  discard?: boolean;
  /** Nothing can start now. */
  off?: boolean;
}

export function MicButton({
  state,
  level,
  size = 120,
  discard = false,
  off = false,
  style,
  ...rest
}: MicButtonProps) {
  const theme = useAppTheme();
  const still = useReducedMotion();
  const recording = state === "recording";
  const hue = discard ? "danger" : HUE[state];
  const { mark } = theme.voltip.fn[hue];
  const ball = recording && !discard ? liveBall(theme) : micBall(theme, hue);
  const shine = `radial-gradient(ellipse 32% 18% at 50% 20%, rgba(255, 255, 255, ${ball.shine}), rgba(255, 255, 255, 0))`;
  const body = `linear-gradient(180deg, ${ball.top} 0%, ${ball.mid} ${recording ? 42 : 45}%, ${ball.bottom} 100%)`;
  const at = (reach: number) => ({
    position: "absolute" as const,
    left: -size * reach,
    top: -size * reach,
    width: size * (1 + 2 * reach),
    height: size * (1 + 2 * reach),
    borderRadius: (size * (1 + 2 * reach)) / 2,
  });
  return (
    <View
      {...rest}
      style={[
        { width: size, height: size, alignItems: "center", justifyContent: "center" },
        off && { opacity: 0.45 },
        style,
      ]}>
      {recording
        ? RINGS.map(({ reach, opacity }) => (
            <Animated.View
              key={reach}
              pointerEvents="none"
              testID="phone-mic-halo"
              style={[
                at(0),
                {
                  borderWidth: 1.5,
                  borderColor: mark,
                  backgroundColor: alpha(mark, 0.22),
                  opacity,
                  transform: [{ scale: ringScale(reach, still ? undefined : level) }],
                },
              ]}
            />
          ))
        : HALOS.map(({ reach, fill, edge }) => (
            <View
              key={reach}
              pointerEvents="none"
              testID="phone-mic-halo"
              style={[
                at(reach),
                {
                  borderWidth: 1,
                  borderColor: alpha(mark, edge),
                  backgroundColor: alpha(mark, fill),
                },
              ]}
            />
          ))}
      {(state === "transcribing" || state === "polishing") && (
        <Turning still={still} ms={state === "polishing" ? 2400 : 1400} style={at(BAND.reach)}>
          {state === "polishing" ? <PolishBand /> : <Arc color={mark} />}
        </Turning>
      )}
      <View
        pointerEvents="none"
        testID="phone-mic-ball"
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: size / 2,
            borderWidth: recording ? 0 : Math.max(1, size * 0.0133),
            borderColor: ball.edge,
            backgroundColor: ball.mid,
            backgroundImage: ball.shine > 0 ? `${shine}, ${body}` : body,
            boxShadow: [
              `0 ${size * 0.1}px ${size * (recording ? 0.25 : 0.217)}px ${ball.glow}`,
              ...(recording ? [] : [`inset 0 ${-size * 0.066}px ${size * 0.133}px ${ball.rim}`]),
            ].join(", "),
          },
        ]}
      />
      <Icon
        source={discard ? "close" : GLYPH[state]}
        size={Math.round(size * 0.38)}
        color={ball.glyph}
      />
    </View>
  );
}

function ringScale(reach: number, level: Animated.Value | undefined) {
  const size = (at: number) => 1 + reach * (CLOSED + (1 - CLOSED) * at);
  if (level === undefined) return size(STILL_LEVEL);
  return level.interpolate({
    inputRange: [0, 1],
    outputRange: [size(0), size(1)],
    extrapolate: "clamp",
  });
}

function Turning({
  still,
  ms,
  style,
  children,
}: {
  still: boolean;
  ms: number;
  style: ViewProps["style"];
  children: React.ReactNode;
}) {
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (still) return;
    turn.setValue(0);
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: ms,
        easing: (at) => at,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [still, ms, turn]);
  return (
    <Animated.View
      pointerEvents="none"
      testID="phone-mic-band"
      style={[
        style,
        !still && {
          transform: [
            { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) },
          ],
        },
      ]}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${BAND.box} ${BAND.box}`}>
        {children}
      </Svg>
    </Animated.View>
  );
}

const ON_BAND = { cx: BAND.box / 2, cy: BAND.box / 2, r: BAND.r, fill: "none" } as const;

/** A third of the way around. */
function Arc({ color }: { color: string }) {
  return (
    <Circle
      {...ON_BAND}
      stroke={color}
      strokeWidth={BAND.stroke}
      strokeLinecap="round"
      strokeDasharray={[AROUND * 0.34, AROUND * 0.66]}
    />
  );
}

/** The whole way around, from the polish's colour through the translation's and back. */
function PolishBand() {
  const { fn } = useAppTheme().voltip;
  const colours = useMemo(() => {
    const stops = [
      fn.polish.mark,
      fn.translate.mark,
      mix("#ffffff", fn.polish.mark, 0.6),
      fn.polish.mark,
    ];
    return Array.from({ length: PIECES }, (_, i) => {
      const at = (i / PIECES) * (stops.length - 1);
      const from = Math.floor(at);
      return mix(stops[from] ?? fn.polish.mark, stops[from + 1] ?? fn.polish.mark, at - from);
    });
  }, [fn]);
  const piece = AROUND / PIECES;
  return colours.map((color, i) => (
    <Circle
      key={i}
      {...ON_BAND}
      stroke={color}
      strokeWidth={BAND.stroke}
      // A little over its share, so no gap shows between two pieces.
      strokeDasharray={[piece + 0.6, AROUND - piece - 0.6]}
      strokeDashoffset={-i * piece}
    />
  ));
}
