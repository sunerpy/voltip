// The phone's talk card (docs/dictation.md §20, §20.7):
// hold to talk, release to finish, slide well away from where the finger pressed before releasing
// to cancel; or, with 点按说话 chosen under the button, tap to start, tap
// again to finish, and a button below to cancel. With a paired
// computer online the take streams to it, and the computer recognises and inserts the text; the
// phone can recognise it itself instead (the 识别方式 segment), and does when no computer is
// online: the built-in service transcribes it and the result is copied. A take keeps its route
// until it ends.
import {
  type DeviceView,
  type DictationPhase,
  type PhoneTalkMode,
  type PhoneTakeState,
  type TFunction,
  type Translator,
  type UiState,
  coreMessageText,
  errorText,
  formatElapsed,
  phoneTakeFinal,
  sceneLabel,
  settingValues,
} from "@voltip/shared";
import { useIsFocused } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Animated, type GestureResponderEvent, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import { useBubble, useBubbleRunning } from "../backend/bubble";
import { useI18n } from "../backend/i18n";
import { useShell } from "../shell";
import { Button } from "../ui/Button";
import {
  Hint,
  Lamp,
  Mono,
  Segmented,
  StateLine,
  type Tone,
  cardShadow,
  useAppTheme,
} from "../ui/kit";
import { MicButton, type MicState } from "../ui/MicButton";
import { useReducedMotion } from "../ui/motion";
import { useOccupies } from "../ui/occupied";
import { SelectChip } from "../ui/Select";
import { TemporaryTranscript } from "./TemporaryTranscript";
import { Wave } from "../ui/Wave";
import { type LevelSample, WAVE_MEMORY_MS } from "../ui/waveBars";
import { RecognitionUsedUp, TalkUsageLine, UsageNotices, useRecognitionUsedUp } from "./Usage";

/** How often the listening timer redraws. */
const TICK_MS = 250;

/** What the line adds to the button's 正在识别 or 正在润色: which service or computer does it, and
 *  for how long. */
function workingLine(where: string | undefined, elapsedMs: number, t: TFunction): string {
  const time = t("mobile.mic.elapsed", { elapsed: formatElapsed(elapsedMs) });
  return where === undefined ? time : `${where} · ${time}`;
}

/** The line under the card's hint once a take sent to a computer (`computer`, by its name) is past
 *  listening. */
export function phoneTakeLine(
  state: PhoneTakeState,
  elapsedMs: number,
  t: TFunction,
  computer?: string,
): string {
  switch (state.state) {
    case "starting":
      return t("mobile.mic.starting");
    case "listening":
      return t("mobile.mic.listening", { elapsed: formatElapsed(elapsedMs) });
    case "processing":
      return workingLine(computer, elapsedMs, t);
    case "done":
      return t(state.pasted ? "mobile.mic.donePasted" : "mobile.mic.doneClipboard", {
        text: state.text,
      });
    case "failed":
      // Recognised on the computer and kept in its history, only not inserted: say so, with the
      // text, instead of the computer's technical reason (user report 2026-10-13).
      if (state.text !== undefined && state.text.trim() !== "")
        return t("mobile.mic.notInserted", { text: state.text });
      return t(`mobile.mic.failed.${state.code}`, { message: state.message });
    case "cancelled":
      return t("mobile.mic.cancelled");
  }
}

/** The line for a take the phone recognises itself (docs/dictation.md §20.7), with `service` at
 *  work on it. */
export function localTakeLine(
  phase: DictationPhase,
  elapsedMs: number,
  t: TFunction,
  service?: string,
): string {
  switch (phase.phase) {
    case "idle":
    // A home take's answer (docs/dictation.md §36) and a question's (§39.3) are a computer's: the
    // phone runs neither.
    case "answered":
    case "replied":
      return "";
    case "listening":
      return t("mobile.mic.listening", { elapsed: formatElapsed(elapsedMs) });
    case "processing":
      return workingLine(service, elapsedMs, t);
    case "done":
      return t("mobile.mic.local.copied", { text: phase.text });
    case "failed":
      return phase.code === "no_speech"
        ? t("mobile.mic.failed.no_speech")
        : t("mobile.mic.local.failed", { message: coreMessageText(phase.message) });
    case "cancelled":
      return t("mobile.mic.cancelled");
  }
}

/** The colour of a take's lamp: the talk button's own for each state, the computer's and the
 *  phone's takes alike. */
function takeTone(state: PhoneTakeState): Tone {
  switch (state.state) {
    case "starting":
    case "listening":
    case "processing":
      return "talk";
    case "done":
      return "ok";
    case "failed":
      return "warning";
    case "cancelled":
      return "idle";
  }
}

function localTone(phase: DictationPhase): Tone {
  switch (phase.phase) {
    case "listening":
      return "talk";
    case "processing":
      return phase.stage === "refining" ? "polish" : "talk";
    case "done":
      return "ok";
    case "failed":
      return "warning";
    default:
      return "idle";
  }
}

/** dBFS → 0…1 for the wave (−60 dBFS is silence, 0 dBFS full scale). */
export function levelFraction(dbfs: number): number {
  return Math.min(1, Math.max(0, (dbfs + 60) / 60));
}

/** How loud the phone's own take is while it records: `level` for the rings around the button, and
 *  the last seconds for the wave. The take's capture feeds it, so the meter never opens the
 *  microphone by itself. Neither draws the card anew: a level comes 30 times a second. */
interface TakeLevel {
  level: Animated.Value;
  samples: () => readonly LevelSample[];
}

function useTakeLevel(active: boolean): TakeLevel {
  const { backend } = useBackend();
  const samples = useRef<LevelSample[]>([]);
  const [level] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let stop: (() => void) | undefined;
    backend
      .meter(undefined, (f) => {
        if (!alive) return;
        const at = { t: Date.now(), level: levelFraction(f.rms_dbfs) };
        samples.current = [...samples.current.filter((s) => s.t > at.t - WAVE_MEMORY_MS), at];
        Animated.timing(level, {
          toValue: at.level,
          duration: 90,
          useNativeDriver: true,
        }).start();
      })
      .then(
        (unsubscribe) => {
          if (alive) stop = unsubscribe;
          else unsubscribe();
        },
        // No meter is no reason to stop the take; the card still follows it.
        () => undefined,
      );
    return () => {
      alive = false;
      stop?.();
      samples.current = [];
      level.stopAnimation();
      level.setValue(0);
    };
  }, [backend, active, level]);
  return useMemo(() => ({ level, samples: () => samples.current }), [level]);
}

/** How long the button shows how a take ended before it is ready for the next one. The line under
 *  it stays. */
const OUTCOME_MS = 2500;

/** Whether a take ended a moment ago, on this page. */
function useJustEnded(busy: boolean): boolean {
  const [ended, setEnded] = useState(false);
  const was = useRef(busy);
  useEffect(() => {
    const before = was.current;
    was.current = busy;
    if (busy || !before) return;
    setEnded(true);
    const id = setTimeout(() => {
      setEnded(false);
    }, OUTCOME_MS);
    return () => {
      clearTimeout(id);
    };
  }, [busy]);
  return ended && !busy;
}

function useTicking(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(id);
    };
  }, [active]);
  return now;
}

/** How long `active` has been so; 0 while it is not. */
function useElapsed(active: boolean): number {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (!active) return;
    const from = Date.now();
    const id = setInterval(() => {
      setMs(Date.now() - from);
    }, TICK_MS);
    return () => {
      clearInterval(id);
      setMs(0);
    };
  }, [active]);
  return ms;
}

/** A start the app refused before the core saw it (the microphone permission was denied): a
 *  toast, and the button lets go. */
function useStart(): (run: () => Promise<void>) => Promise<boolean> {
  const shell = useShell();
  const { t } = useI18n();
  return (run) =>
    run().then(
      () => true,
      (e: unknown) => {
        shell.toast(
          t("mobile.toast.error", {
            message: coreMessageText(e instanceof Error ? e.message : String(e)),
          }),
          "danger",
        );
        return false;
      },
    );
}

/** The talk button: 120 dp. */
const BUTTON = 120;
/** How far the finger may move from where it pressed before letting go cancels (dp): the button's
 *  own width, past its edge and its rings from the middle, so a finger that slips while holding
 *  does not cancel the take. */
export const CANCEL_DISTANCE = BUTTON;

/** Where a touch is on the page. `locationX` is relative to whichever child the finger is over
 *  (the icon in the button's middle), which made a small slip to the left or up read as leaving
 *  the button; a test's synthetic event may carry only it. */
function touchPoint(e: GestureResponderEvent): { x: number; y: number } {
  const { pageX, pageY, locationX, locationY } = e.nativeEvent;
  return {
    x: Number.isFinite(pageX) ? pageX : locationX,
    y: Number.isFinite(pageY) ? pageY : locationY,
  };
}
/** The stage the button sits on: room for its rings at speech; the outermost may reach past it. */
const STAGE = 204;

/** Where a take stands once it is past listening: a status line that wraps. */
function TakeState({ state, tone, line }: { state: string; tone: Tone; line: string }) {
  return (
    <View testID="phone-mic-state" accessibilityLabel={state} style={{ alignSelf: "center" }}>
      <StateLine tone={tone} numberOfLines={3} testID="phone-mic-line">
        {line}
      </StateLine>
    </View>
  );
}

/** The talk card both routes share: its eyebrow (用手机说话, or the recording's
 *  time), the talk button, the wave while it records, what releasing does and how to
 *  cancel, and under it the choice between holding and tapping (`Settings.phone_talk`). `start`
 *  resolves whether the take started; a release waits for it, so a quick tap still stops the take
 *  it started. Held: the button keeps the gesture while held (neither the page's scroll view nor
 *  another view takes it), and a release [CANCEL_DISTANCE] away from the press cancels. Tapped:
 *  the first tap starts, the next one finishes, 取消录音 discards. Either way the button lets go of a
 *  take that stops recording on its own, and while it cannot be pressed it says what goes on. */
function TalkCard({
  busy,
  recording,
  starting,
  working,
  outcome,
  sound,
  after,
  afterNote,
  releaseLabel,
  tapLabel,
  elsewhere,
  codec,
  start,
  stop,
  cancel,
  children,
  blocked,
  footer,
}: {
  busy: boolean;
  /** The recording's time while it records. */
  recording: string | undefined;
  starting: boolean;
  /** What the app does with the take once it is past listening. */
  working: "transcribing" | "polishing" | undefined;
  /** How the last take ended; the button shows it for a moment. */
  outcome: "done" | "error" | undefined;
  sound: TakeLevel;
  /** What releasing does: the first line of the hint. */
  after: string;
  /** A line under it: whose settings apply to a take sent to a computer. */
  afterNote?: string;
  releaseLabel: string;
  /** What the next tap does while a tapped take records. */
  tapLabel: string;
  /** What records when a take runs that this button did not start. */
  elsewhere?: string | undefined;
  codec?: string | undefined;
  start: () => Promise<boolean>;
  stop: () => void;
  cancel: () => void;
  /** The take's state line once it is past listening. */
  children?: ReactNode;
  /** Why no take can start now and the ways on, in place of the label and the hint (the built-in
   *  recognition used up); the button stays greyed. */
  blocked?: ReactNode;
  /** The card's last line (today's usage of the built-in recognition). */
  footer?: ReactNode;
}) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const { backend } = useBackend();
  const shell = useShell();
  const { settings } = useUiState();
  const mode: PhoneTalkMode = settings.phone_talk;
  const tap = mode === "tap";
  const [held, setHeld] = useState(false);
  // From the press on, before a take runs: Android may ask for the microphone first.
  useOccupies(held);
  const [offButton, setOffButton] = useState(false);
  const started = useRef<Promise<boolean> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const running = useRef(false);
  const [scale] = useState(() => new Animated.Value(1));
  const still = useReducedMotion();
  const ended = useJustEnded(busy);
  const focused = useIsFocused();
  const capturing = recording !== undefined || starting;

  useEffect(() => {
    if (still) {
      scale.setValue(1);
      return;
    }
    Animated.spring(scale, {
      toValue: held ? 1.06 : 1,
      useNativeDriver: true,
      speed: 30,
      bounciness: 6,
    }).start();
  }, [held, scale, still]);

  // A take that stops recording on its own (the longest recording was reached, the computer went
  // offline) lets go of the button: no tap will, and a finger still on it has nothing left to end.
  useEffect(() => {
    if (capturing) {
      running.current = true;
      return;
    }
    if (held && (running.current || busy)) {
      started.current = null;
      setHeld(false);
      setOffButton(false);
    }
    running.current = false;
  }, [capturing, busy, held]);

  const outside = (e: GestureResponderEvent) => {
    const from = origin.current;
    if (from === null) return false;
    const at = touchPoint(e);
    return Math.hypot(at.x - from.x, at.y - from.y) > CANCEL_DISTANCE;
  };
  const begin = (e: GestureResponderEvent) => {
    if (busy || started.current !== null) return;
    origin.current = touchPoint(e);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setHeld(true);
    setOffButton(false);
    const pending = start().then((ok) => {
      if (!ok) {
        // Refused: the next tap starts again rather than finishing a take that never began.
        if (started.current === pending) started.current = null;
        setHeld(false);
        setOffButton(false);
      }
      return ok;
    });
    started.current = pending;
  };
  const finish = (cancelled: boolean) => {
    const pending = started.current;
    started.current = null;
    setHeld(false);
    setOffButton(false);
    if (pending === null) return;
    void (cancelled
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      : Haptics.selectionAsync());
    void pending.then((ok) => {
      if (ok) (cancelled ? cancel : stop)();
    });
  };

  const choose = (next: PhoneTalkMode) => {
    backend.invoke("settings_set_phone_talk", { mode: next }).catch((e: unknown) => {
      shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
    });
  };

  const ready = tap ? t("mobile.mic.tap") : t("mobile.mic.hold");
  const talking = tap ? tapLabel : offButton ? t("mobile.mic.releaseCancel") : releaseLabel;
  const label =
    working !== undefined
      ? t(`mobile.mic.${working}`)
      : held
        ? talking
        : capturing
          ? (elsewhere ?? ready)
          : ready;
  const disabled = blocked !== undefined || (busy && !held);
  const mic: MicState =
    blocked !== undefined
      ? "idle"
      : (working ??
        (held || capturing ? "recording" : ended && outcome !== undefined ? outcome : "idle"));
  return (
    <View
      testID="phone-mic"
      style={[
        styles.card,
        {
          backgroundColor: theme.voltip.card,
          borderColor: theme.voltip.cardEdge,
          borderRadius: theme.voltip.radius.hero,
        },
        cardShadow(theme, 16, 40, 0.1),
      ]}>
      <View style={styles.eyebrow}>
        {recording !== undefined || starting ? (
          <>
            <Lamp tone="talk" pulse testID="phone-mic-recording" />
            <Text
              testID="phone-mic-eyebrow"
              style={[styles.eyebrowText, { color: theme.colors.onSurface }]}>
              {recording !== undefined
                ? t("mobile.mic.listening", { elapsed: recording })
                : t("mobile.mic.starting")}
            </Text>
          </>
        ) : (
          <Text
            testID="phone-mic-eyebrow"
            style={[styles.eyebrowText, { color: theme.voltip.subtle }]}>
            {t("mobile.mic.title")}
          </Text>
        )}
      </View>
      <View style={styles.stage}>
        <Animated.View style={{ transform: [{ scale }] }}>
          <MicButton
            testID="phone-mic-hold"
            state={mic}
            level={sound.level}
            size={BUTTON}
            discard={offButton}
            off={disabled && working === undefined}
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={
              disabled
                ? undefined
                : held
                  ? tap
                    ? tapLabel
                    : t("mobile.mic.slideCancel")
                  : afterNote === undefined
                    ? after
                    : `${after}\n${afterNote}`
            }
            accessibilityState={{ disabled, selected: held, busy: working !== undefined }}
            onStartShouldSetResponder={() => !disabled}
            onResponderTerminationRequest={() => false}
            onResponderGrant={(e) => {
              // Tapped: the first tap starts the take and the next one finishes it.
              if (tap && started.current !== null) finish(false);
              else begin(e);
              // `true` keeps native responders off the gesture (Android). Without it the page's
              // scroll view, once the page can scroll, takes a finger that moves up or down while
              // holding: the page scrolls, the button's gesture is terminated, and the take is
              // cancelled (2026-10-13).
              return true;
            }}
            onResponderMove={(e) => {
              if (held && !tap) setOffButton(outside(e));
            }}
            onResponderRelease={(e) => {
              if (!tap) finish(outside(e));
            }}
            onResponderTerminate={() => {
              if (!tap) finish(true);
            }}
          />
        </Animated.View>
      </View>
      {held && recording !== undefined && (
        <Wave
          testID="phone-mic-wave"
          label={t("mobile.mic.level")}
          samples={sound.samples}
          paused={!focused}
        />
      )}
      {blocked ?? (
        <>
          <Text
            testID="phone-mic-label"
            style={[
              styles.label,
              {
                color: offButton
                  ? theme.voltip.danger
                  : disabled
                    ? theme.colors.onSurfaceVariant
                    : theme.colors.onSurface,
              },
            ]}
            numberOfLines={2}>
            {label}
          </Text>
          <View style={styles.hint}>
            {!held && !disabled && (
              <Text
                testID="phone-mic-route"
                style={[styles.hintText, { color: theme.voltip.subtle }]}>
                {after}
              </Text>
            )}
            {!held && !disabled && afterNote !== undefined && (
              <Text
                testID="phone-mic-config"
                style={[styles.hintText, { color: theme.voltip.subtle }]}>
                {afterNote}
              </Text>
            )}
            {!disabled && (
              <Text style={[styles.hintText, { color: theme.voltip.subtle }]}>
                {tap ? t("mobile.mic.tapHint") : t("mobile.mic.slideCancel")}
              </Text>
            )}
            {codec !== undefined && <Mono style={{ textAlign: "center" }}>{codec}</Mono>}
          </View>
          {tap && held && (
            <Button
              compact
              icon="close"
              style={{ alignSelf: "center" }}
              testID="phone-mic-cancel"
              onPress={() => {
                finish(true);
              }}>
              {t("mobile.mic.tapCancel")}
            </Button>
          )}
          {children}
          {/* The segments share the width they are given: centred on their own they had none and
          collapsed to a sliver (Device Farm, 2026-10-13). */}
          <View style={styles.mode}>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.modeLabel, { color: theme.voltip.subtle }]}>
              {t("mobile.mic.mode")}
            </Text>
            <View style={styles.modeChoice}>
              <Segmented<PhoneTalkMode>
                testID="phone-talk-mode"
                label={t("mobile.mic.mode")}
                value={mode}
                disabled={held || busy}
                onChange={choose}
                options={[
                  {
                    value: "hold",
                    icon: "gesture-tap-hold",
                    label: t("mobile.mic.modeHold"),
                    testID: "phone-talk-mode-hold",
                  },
                  {
                    value: "tap",
                    icon: "gesture-tap",
                    label: t("mobile.mic.modeTap"),
                    testID: "phone-talk-mode-tap",
                  },
                ]}
              />
            </View>
          </View>
        </>
      )}
      {footer}
    </View>
  );
}

/** The take streams to a paired computer, which recognises and inserts the text. */
function ComputerTalk({ target }: { target: DeviceView }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { phone_take: take } = useUiState();
  const begin = useStart();
  const listening = take?.state.state === "listening";
  const now = useTicking(listening);
  const sound = useTakeLevel(listening);
  const mine = take !== undefined && take.device === target.device.public_key ? take : undefined;
  const streaming = mine !== undefined && !phoneTakeFinal(mine.state);
  const working = useElapsed(mine?.state.state === "processing");
  return (
    <TalkCard
      busy={take !== undefined && !phoneTakeFinal(take.state)}
      recording={
        mine?.state.state === "listening" ? formatElapsed(now - mine.started_at) : undefined
      }
      starting={mine?.state.state === "starting"}
      working={mine?.state.state === "processing" ? "transcribing" : undefined}
      outcome={
        mine?.state.state === "done" ? "done" : mine?.state.state === "failed" ? "error" : undefined
      }
      sound={sound}
      after={t("mobile.mic.afterComputer")}
      afterNote={t("mobile.mic.computerConfig")}
      releaseLabel={t("mobile.mic.releaseTo", { name: target.device.name })}
      tapLabel={t("mobile.mic.tapTo", { name: target.device.name })}
      codec={streaming && mine.opus === true ? t("mobile.mic.codecOpus") : undefined}
      start={() =>
        begin(() => backend.invoke("phone_take_start", { publicKey: target.device.public_key }))
      }
      stop={() => void backend.invoke("phone_take_stop")}
      cancel={() => void backend.invoke("phone_take_cancel")}>
      {mine !== undefined &&
        mine.state.state !== "listening" &&
        mine.state.state !== "starting" && (
          <TakeState
            state={mine.state.state}
            tone={takeTone(mine.state)}
            line={phoneTakeLine(mine.state, working, t, target.device.name)}
          />
        )}
    </TalkCard>
  );
}

/** Whether the phone's next take is polished: the scene chosen may turn it on or off over the
 *  switch, and a service that cannot run leaves the text as it was recognised (§3.19). */
export function polishesPhoneTakes({ engines, scenes, settings }: UiState): boolean {
  const scene = scenes.find((s) => s.id === settings.pinned_scene);
  return (
    engines.refine_ready && (scene?.overrides.refine_enabled ?? settings.engines.refine_enabled)
  );
}

/** The phone recognises the take itself (docs/dictation.md §20.7): the recognition service
 *  transcribes it, the AI polish cleans it up when it can (the card says which), and the result
 *  lands on the phone's clipboard. While the built-in
 *  recognition is used up and nothing stands in, no take starts (the phone keeps no recordings to
 *  recognise again); the card says when the day starts again and offers `desktop`, the computer
 *  online, and another model (docs/dictation.md §27). */
function PhoneTalk({ desktop }: { desktop?: { name: string; choose: () => void } | undefined }) {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { dictation } = state;
  const begin = useStart();
  const phase = dictation.phase;
  const running = phase.phase === "listening" || phase.phase === "processing";
  const listening = phase.phase === "listening";
  const now = useTicking(running);
  const sound = useTakeLevel(listening);
  const elapsed = listening && phase.ready ? now - phase.started_at : 0;
  const line = takeStep(state, now, i18n);
  const [working, setWorking] = useState<string>();
  const [privateResult, setPrivateResult] = useState("");
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused || state.settings.history.enabled) return;
    return backend.on((event) => {
      if (event.type !== "dictation") return;
      if (event.phase.phase === "done") setPrivateResult(event.phase.text);
      else if (event.phase.phase !== "idle") setPrivateResult("");
    });
  }, [backend, focused, state.settings.history.enabled]);
  // A temporary result must not survive leaving this screen or enabling history.
  if ((!focused || state.settings.history.enabled) && privateResult) setPrivateResult("");
  const usedUp = useRecognitionUsedUp();
  const bubble = useBubbleRunning(useBubble());
  return (
    <>
      <TalkCard
        blocked={
          usedUp !== undefined && !running ? (
            <RecognitionUsedUp usage={usedUp} desktop={desktop} />
          ) : undefined
        }
        footer={<TalkUsageLine />}
        busy={running}
        recording={listening ? formatElapsed(elapsed) : undefined}
        starting={false}
        working={
          phase.phase !== "processing"
            ? undefined
            : phase.stage === "refining"
              ? "polishing"
              : "transcribing"
        }
        outcome={phase.phase === "done" ? "done" : phase.phase === "failed" ? "error" : undefined}
        sound={sound}
        after={
          polishesPhoneTakes(state) ? t("mobile.mic.afterPhone") : t("mobile.mic.afterPhoneRaw")
        }
        releaseLabel={t("mobile.mic.releaseLocal")}
        tapLabel={t("mobile.mic.tapLocal")}
        elsewhere={bubble ? t("mobile.mic.bubble") : undefined}
        start={() => begin(() => backend.invoke("dictation_start"))}
        stop={() => void backend.invoke("dictation_stop")}
        cancel={() => void backend.invoke("dictation_cancel")}>
        {line !== "" && !listening && (
          <TakeState state={phase.phase} tone={localTone(phase)} line={line} />
        )}
      </TalkCard>
      {!!privateResult.trim() && !running && !state.settings.history.enabled && (
        <Button
          mode="outlined"
          icon="pencil-outline"
          testID="private-edit"
          onPress={() => setWorking(privateResult)}>
          {t("mobile.entry.editText")}
        </Button>
      )}
      {working !== undefined && (
        <TemporaryTranscript text={working} onClose={() => setWorking(undefined)} />
      )}
    </>
  );
}

/** The line under the button for the phone's own take: the step it is in counts its own time. */
function takeStep(state: UiState, now: number, i18n: Translator): string {
  const { phase } = state.dictation;
  if (phase.phase !== "processing") return localTakeLine(phase, 0, i18n.t);
  const service =
    phase.stage === "refining"
      ? settingValues.refineService(state, i18n)
      : phase.stage === "inserting"
        ? undefined
        : settingValues.speechService(state, i18n);
  // Absent or 0 from a core that does not send it.
  const began = phase.stage_started_at;
  const from = began === undefined || began === 0 ? phase.started_at : began;
  return localTakeLine(phase, now - from, i18n.t, service);
}

/** The scene the phone's takes run with (docs/dictation.md §18; user decision 2026-10-01): the
 *  phone cannot tell which app the text goes to, so the user picks one, or none. A take sent to a
 *  computer runs with the computer's scene for its front app, so the chip is the phone's only. */
function ScenePicker({ disabled }: { disabled: boolean }) {
  const { backend } = useBackend();
  const shell = useShell();
  const { t, locale } = useI18n();
  const { scenes, settings } = useUiState();
  if (scenes.length === 0) return null;
  return (
    <SelectChip
      icon="creation-outline"
      label={t("mobile.mic.scene")}
      value={settings.pinned_scene ?? ""}
      disabled={disabled}
      testID="phone-scene"
      options={[
        { value: "", label: t("mobile.mic.noScene") },
        ...scenes.map((scene) => ({ value: scene.id, label: sceneLabel(scene, locale) })),
      ]}
      onChange={(id) => {
        backend
          .invoke("settings_set_pinned_scene", { id: id === "" ? null : id })
          .catch((e: unknown) => {
            shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
          });
      }}
    />
  );
}

export type TakeRoute = "computer" | "phone";

/** Where takes go (board 03): to a computer when one is online and the user did not pick the
 *  phone, the phone's own recognition otherwise; a running take keeps its route. Above the card,
 *  the 识别方式 segment once a computer is paired, the computer picker when more than one is
 *  online, and the scene chip for the phone's own takes. */
export function PhoneMic({ desktops }: { desktops: readonly DeviceView[] }) {
  const { t } = useI18n();
  const { phone_take: take, dictation } = useUiState();
  const [choice, setChoice] = useState<TakeRoute>("computer");
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const online = desktops.filter((d) => d.connection.state === "online");
  const toComputer = take !== undefined && !phoneTakeFinal(take.state);
  const onPhone = dictation.phase.phase === "listening" || dictation.phase.phase === "processing";
  const route: TakeRoute = toComputer
    ? "computer"
    : onPhone || online.length === 0
      ? "phone"
      : choice;
  // A running take stays with its computer even when that one went offline meanwhile.
  const target =
    (toComputer ? desktops.find((d) => d.device.public_key === take.device) : undefined) ??
    online.find((d) => d.device.public_key === picked) ??
    online[0];
  const running = toComputer || onPhone;
  // What the used-up card offers instead: the computer a take would go to.
  const desktop =
    target === undefined || online.length === 0 || target.connection.state !== "online"
      ? undefined
      : {
          name: target.device.name,
          choose: () => {
            setChoice("computer");
          },
        };
  return (
    <View style={{ gap: 12 }}>
      {desktops.length > 0 && (
        <Segmented<TakeRoute>
          oneLine
          testID="phone-route"
          label={t("mobile.mic.route")}
          value={route}
          disabled={running}
          onChange={setChoice}
          options={[
            {
              value: "computer",
              icon: "monitor",
              label:
                target === undefined
                  ? t("mobile.mic.toComputer")
                  : t("mobile.mic.toDesktop", { name: target.device.name }),
              disabled: online.length === 0,
              testID: "phone-route-computer",
            },
            {
              value: "phone",
              icon: "cellphone",
              label: t("mobile.mic.onPhone"),
              testID: "phone-route-phone",
            },
          ]}
        />
      )}
      {desktops.length > 0 && online.length === 0 && (
        <View testID="phone-mic-offline">
          <Hint>{t("mobile.mic.offline")}</Hint>
        </View>
      )}
      {route === "computer" && target !== undefined && online.length > 1 && (
        <SelectChip
          icon="monitor"
          label={t("mobile.mic.target")}
          value={target.device.public_key}
          disabled={running}
          options={online.map((d) => ({ value: d.device.public_key, label: d.device.name }))}
          onChange={setPicked}
          testID="phone-mic-target"
        />
      )}
      {route === "phone" && <ScenePicker disabled={running} />}
      {route === "computer" && target !== undefined ? (
        <ComputerTalk target={target} />
      ) : (
        <>
          <PhoneTalk desktop={desktop} />
          <UsageNotices online={online.length > 0} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, paddingTop: 20, paddingBottom: 24, paddingHorizontal: 20, gap: 8 },
  eyebrow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 18 },
  eyebrowText: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  stage: { height: STAGE, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 17, lineHeight: 23, fontWeight: "500", textAlign: "center" },
  hint: { gap: 2, alignItems: "center" },
  hintText: { fontSize: 12, lineHeight: 18, textAlign: "center" },
  /** 说话方式 under the hint: its caption, then the two choices at a fixed width. */
  mode: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    marginTop: 8,
  },
  modeLabel: { fontSize: 12, lineHeight: 18 },
  modeChoice: { width: 200, flexShrink: 1 },
});
