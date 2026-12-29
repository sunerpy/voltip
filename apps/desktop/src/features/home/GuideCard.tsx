import {
  livePreviewText,
  stopKeys,
  takeEndsOnPress,
  takeKeys,
  takePhaseLabel,
} from "@voltip/shared";
import { Button, Card, type LevelHistory, cx, useI18n, useUiState } from "@voltip/ui";
import { type ReactNode, useState } from "react";
import { useRouter } from "../../app/router";
import { resultCardFor } from "../../pages/Overlay";
import type { RecordingSourceState } from "../audio/RecordingSource";
import type { DictationControls } from "../dictation/useDictation";
import { HomeInputs } from "./HomeInputs";
import { KeyCaps } from "./KeyCaps";
import { LiveMicButton } from "./LiveMicButton";
import { LiveTake } from "./LiveTake";
import { ModeCards } from "./ModeCards";
import { micButtonState } from "./mic-state";
import { SLOT, Sentence } from "./Sentence";
import { takeMode } from "./take-modes";
import { VoiceSignature } from "./VoiceSignature";

/** Something that keeps a take from starting, or from being recognised, and the way out. */
export interface GuideProblem {
  title: string;
  text: string;
  /** Buttons that solve it. */
  actions?: ReactNode;
  /** A take cannot start at all. */
  blocking: boolean;
}

export interface GuideCardProps {
  dictation: DictationControls;
  now: number;
  source: RecordingSourceState;
  /** Whether the source can be switched now. */
  sourceLocked: boolean;
  history: LevelHistory;
  problem: GuideProblem | undefined;
  /** What the page is ready for, for a screen reader. */
  readiness: string;
  /** The window is narrow: smaller keys and a smaller microphone. */
  compact: boolean;
  /** The window is low: a smaller microphone, so that the page ends inside it. */
  short: boolean;
  /** The lone key is not heard before the user gives this Mac's permission. */
  keysWait: boolean;
}

const CAPTION =
  "flex min-h-[2em] flex-wrap items-center content-start justify-center gap-x-2 gap-y-1.5 text-center";

/** The microphone's size and the room around it, in px: the ring of a loud voice, 1.4 times as wide as
 *  the ball, stays inside the card, whose own padding comes on top of `above`, and clear of the
 *  caption `below` it. */
const BALL = {
  full: { size: 108, above: 14, below: 30 },
  small: { size: 88, above: 10, below: 24 },
} as const;

/** How a take starts, in one sentence with the key that starts it, what it records, the microphone,
 *  and what a take can be for. During a take the sentence gives way to the take itself, in the same
 *  room, and every line that a take changes keeps the room of the one it stands in for, so the page
 *  does not move. */
export function GuideCard({
  dictation,
  now,
  source,
  sourceLocked,
  history,
  problem,
  readiness,
  compact,
  short,
  keysWait,
}: GuideCardProps) {
  const ball = BALL[compact || short ? "small" : "full"];
  const state = useUiState();
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const { phase, status, listening, processing } = dictation;
  const { activation } = state.settings;
  const { talk } = takeKeys(state, t);
  const busy = listening || processing;
  const blocked = problem?.blocking === true;
  // A take the microphone button started ends with it, whatever the key's own way is, and so does
  // one of a phone here.
  const clicked = dictation.clicked || status.remote !== undefined;
  // Only a key that is down can be let go: the tray, the command line and another window start a
  // take without one. The microphone may stay open a moment after the release.
  const down = state.hotkey.pressed || state.hotkey.solo_pressed === true;
  const [heldIn, setHeldIn] = useState<number | undefined>(undefined);
  if (listening && down && heldIn !== status.session) setHeldIn(status.session);
  const held = status.kind !== "dictation" || heldIn === status.session;
  const target = t(`home.guide.target.${state.engines.inject === "paste" ? "paste" : "clipboard"}`);
  const label = takePhaseLabel(status, now, locale);
  // A take whose words were here ends with the text that went in. One that did not arrive has its
  // text on the overlay's card, which may stay for as long as nobody closes it.
  const worded =
    phase.phase === "listening"
      ? phase.live !== undefined && livePreviewText(phase.live) !== ""
      : phase.phase === "processing" && (phase.preview ?? "") !== "";
  const [wordedIn, setWordedIn] = useState<number | undefined>(undefined);
  if (worded && wordedIn !== status.session) setWordedIn(status.session);
  const covered =
    busy ||
    (phase.phase === "done" && resultCardFor(status) === undefined && wordedIn === status.session);
  // The end of a take (`已写入 12 字`) takes the explanation's place for as long as it stands.
  const ended = !busy && phase.phase !== "idle";
  const how =
    problem?.text ?? t(`home.guide.how.${talk === undefined ? "noKey" : activation}`, { target });
  const start =
    talk === undefined ? (
      t("home.guide.click")
    ) : (
      <Sentence text={t("home.guide.press", { key: SLOT })}>
        <KeyCaps caps={talk} size={compact || talk.length > 1 ? "sm" : "md"} />
      </Sentence>
    );
  const caption = listening
    ? t(
        `home.guide.finish.${
          clicked || talk === undefined
            ? "click"
            : takeEndsOnPress(state)
              ? "again"
              : held
                ? "release"
                : "click"
        }`,
      )
    : processing
      ? // What it does, and the button that gives it up, are beside the wave.
        ""
      : blocked
        ? t("home.guide.unavailable")
        : undefined;
  return (
    <Card
      padding="none"
      className="desktop-card home-hero relative z-30 shrink-0 has-[button[aria-expanded=true]]:z-50"
      data-testid="home-hero">
      <p role="status" className="sr-only" data-testid="home-readiness">
        {readiness}
      </p>
      <div className="home-guide-head">
        {!covered && !problem && <VoiceSignature />}
        <div
          className="home-mic relative flex shrink-0 flex-col items-center"
          style={{ paddingTop: ball.above, gap: ball.below }}>
          <LiveMicButton
            pulse="soft"
            history={history}
            state={micButtonState(phase, blocked)}
            mode={(busy ? takeMode(status.kind) : undefined) ?? "talk"}
            size={ball.size}
            label={blocked && !busy ? t("ui.mic.idle") : undefined}
            title={
              blocked && !busy
                ? problem.text
                : processing
                  ? t("home.button.processingTitle")
                  : undefined
            }
            disabled={(blocked && !listening) || processing}
            className={processing ? "disabled:opacity-100!" : undefined}
            data-testid={listening ? "home-stop" : "home-start"}
            onClick={() => {
              if (listening) {
                dictation.stop();
                return;
              }
              dictation.start();
            }}
          />
          <div
            className={cx(
              "home-mic-note grid text-aux text-fg-muted [&>*]:[grid-area:1/1]",
              caption === undefined && "home-mic-hint",
            )}>
            {caption !== undefined && (
              <span data-room aria-hidden className={cx(CAPTION, "invisible")}>
                {start}
              </span>
            )}
            <span
              key="caption"
              data-room={caption === undefined || undefined}
              className={CAPTION}
              data-testid="home-mic-caption">
              {caption ?? start}
            </span>
          </div>
        </div>
        <div className="home-guide-body relative min-w-0 flex-1">
          {/* It keeps its room while a take covers it. */}
          <div
            inert={covered}
            className={cx("home-guide flex min-w-0 flex-col", covered && "invisible")}
            data-testid="home-guide">
            <div className="home-instructions">
              <h2 className="flex min-w-0 flex-wrap items-center gap-x-[0.4em] gap-y-1 text-fg">
                {problem !== undefined ? (
                  problem.title
                ) : talk === undefined ? (
                  t("home.guide.title.noKey")
                ) : (
                  <Sentence text={t(`home.guide.title.${activation}`, { key: SLOT })}>
                    <span
                      className="inline-flex min-w-0 text-[0.8em]"
                      data-testid="home-hotkey"
                      aria-label={talk.join(" ")}>
                      <KeyCaps caps={talk} size="lg" tone="accent" wrap />
                    </span>
                  </Sentence>
                )}
              </h2>
              {problem === undefined && (
                <Button
                  variant="text"
                  size="sm"
                  icon="keyboard"
                  className="home-change px-0!"
                  data-testid="home-activation"
                  onClick={() => {
                    navigate({
                      name: "settings",
                      section: "speak",
                      anchor: talk === undefined ? "keys" : "activation",
                    });
                  }}>
                  {t(talk === undefined ? "home.guide.setKey" : "home.guide.changeActivation")}
                </Button>
              )}
            </div>
            <div className="home-description relative leading-normal">
              <div
                data-room
                inert={ended}
                className={cx("flex flex-wrap items-center gap-x-3 gap-y-1", ended && "invisible")}>
                <span
                  className={cx(
                    "min-w-0 wrap-anywhere",
                    blocked ? "text-fn-warn-text" : "text-fg-muted",
                  )}
                  title={how}
                  data-testid={busy || ended ? undefined : "home-phase"}>
                  {how}
                </span>
                {problem?.actions}
              </div>
              {ended && !covered && (
                <p
                  className={cx(
                    "absolute inset-x-0 top-0 line-clamp-2",
                    label.tone === "danger" || label.tone === "warn"
                      ? "text-fn-warn-text"
                      : "font-medium text-fg",
                  )}
                  title={label.text}
                  data-testid="home-phase">
                  {label.text}
                </p>
              )}
            </div>
          </div>
          {/* Input devices are fixed for the take. The dictionary can still be chosen for the next
              one, even if a system shortcut started this take with the chooser already open. */}
          <HomeInputs source={source} locked={sourceLocked || covered} live={covered} />
          {covered && (
            <LiveTake
              status={status}
              now={now}
              history={history}
              finishKey={stopKeys(state, t)}
              onCancel={dictation.cancel}
              onFinish={dictation.stop}
            />
          )}
        </div>
      </div>
      <ModeCards
        take={busy ? status.kind : undefined}
        idle={blocked && !busy}
        compact={compact}
        keysWait={keysWait}
      />
    </Card>
  );
}
