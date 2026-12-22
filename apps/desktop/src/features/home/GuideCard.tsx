import {
  type DictationPhase,
  type HomeOutcome,
  cancelKeyWorks,
  homeAnswerOutcome,
  stopKeys,
  takeEndsOnPress,
  takeKeys,
  takePhaseLabel,
} from "@voltip/shared";
import {
  Button,
  Card,
  Keycap,
  type LevelHistory,
  MicButton,
  type MicButtonProps,
  type MicButtonState,
  cx,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useEffect, useState } from "react";
import { useRouter } from "../../app/router";
import { type RecordingSourceState, SourceSwitch } from "../audio/RecordingSource";
import type { DictationControls } from "../dictation/useDictation";
import { KeyCaps } from "./KeyCaps";
import { LiveTake } from "./LiveTake";
import { ModeCards } from "./ModeCards";
import { SLOT, Sentence } from "./Sentence";
import { takeMode } from "./take-modes";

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
}

/** Home Assistant did a part of it or none: the alert, never the check. It asked something back: the
 *  microphone, for the answer. */
const HOME_BUTTON: Readonly<Record<HomeOutcome, MicButtonState>> = {
  done: "done",
  partial: "error",
  asking: "idle",
  failed: "error",
};

function buttonState(phase: DictationPhase, blocked: boolean): MicButtonState {
  switch (phase.phase) {
    case "listening":
      return "recording";
    case "processing":
      return phase.stage === "refining" ? "polishing" : "transcribing";
    case "done":
      return "done";
    case "answered":
      return HOME_BUTTON[homeAnswerOutcome(phase.answer)];
    case "failed":
      return "error";
    default:
      return blocked ? "error" : "idle";
  }
}

const CAPTION =
  "flex min-h-[2em] flex-wrap items-center content-start justify-center gap-x-2 gap-y-1.5 text-center";

/** The microphone with the rings that follow `history`: only it renders with the levels. */
function LiveMicButton({
  history,
  ...props
}: Omit<MicButtonProps, "level"> & { history: LevelHistory }) {
  const [level, setLevel] = useState(0);
  useEffect(
    () =>
      history.subscribe(() => {
        setLevel(history.points.at(-1)?.level ?? 0);
      }),
    [history],
  );
  return <MicButton level={level} {...props} />;
}

/** The microphone's size and the room around it, in px: the ring of a loud voice, 1.4 times as wide as
 *  the ball, stays inside the card, whose own padding comes on top of `ABOVE`, and clear of the
 *  caption. */
const BALL = { wide: 108, compact: 88 } as const;
const ABOVE = 14;
const BELOW = 30;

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
}: GuideCardProps) {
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
  // The end of a take (`已插入 12 字`) takes the explanation's place for as long as it stands.
  const ended = !busy && phase.phase !== "idle";
  const how =
    problem?.text ?? t(`home.guide.how.${talk === undefined ? "noKey" : activation}`, { target });
  const cancelled = cancelKeyWorks(state.hotkey);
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
      ? // What it does is said beside the wave; here is what can be done about it.
        cancelled && (
          <Sentence text={t("home.guide.cancel", { key: SLOT })}>
            <Keycap size="sm">Esc</Keycap>
          </Sentence>
        )
      : blocked
        ? t("home.guide.unavailable")
        : undefined;
  return (
    <Card
      className="relative z-30 flex flex-col gap-4 has-[button[aria-expanded=true]]:z-50"
      data-testid="home-hero">
      <p role="status" className="sr-only" data-testid="home-readiness">
        {readiness}
      </p>
      <div className="flex items-stretch gap-6">
        <div className="relative flex min-h-[12rem] min-w-0 flex-1 flex-col">
          {/* It keeps its room while a take covers it. */}
          <div
            inert={busy}
            className={cx("flex flex-1 flex-col gap-3", busy && "invisible")}
            data-testid="home-guide">
            <h2 className="flex min-h-[1.5em] flex-wrap items-center gap-x-[0.4em] gap-y-1 pt-1 text-title leading-tight font-bold text-fg">
              {problem !== undefined ? (
                problem.title
              ) : talk === undefined ? (
                t("home.guide.title.noKey")
              ) : (
                <Sentence text={t(`home.guide.title.${activation}`, { key: SLOT })}>
                  <span
                    className="inline-flex text-[0.8em]"
                    data-testid="home-hotkey"
                    aria-label={talk.join(" ")}>
                    <KeyCaps caps={talk} size="lg" tone="talk" />
                  </span>
                </Sentence>
              )}
            </h2>
            <div className="relative text-body leading-normal">
              <div
                data-room
                inert={ended}
                className={cx("flex flex-wrap items-center gap-x-3 gap-y-1", ended && "invisible")}>
                <span
                  className={cx("min-w-0", blocked ? "text-fn-warn-text" : "text-fg-muted")}
                  title={how}
                  data-testid={busy || ended ? undefined : "home-phase"}>
                  {how}
                </span>
                {problem !== undefined ? (
                  problem.actions
                ) : (
                  <Button
                    variant="text"
                    size="sm"
                    className="px-0!"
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
              {ended && (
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
            <div className="mt-auto flex min-w-0 items-center gap-3">
              <span className="shrink-0 text-aux text-fg-muted">{t("home.guide.source")}</span>
              <SourceSwitch
                state={source}
                testId="home-recording-source"
                home
                disabled={sourceLocked}
              />
            </div>
          </div>
          {busy && (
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
        <div
          className="flex w-[13rem] shrink-0 flex-col items-center @max-[60rem]:w-[10.5rem]"
          style={{ paddingTop: ABOVE, gap: BELOW }}>
          <LiveMicButton
            history={history}
            state={buttonState(phase, blocked)}
            mode={(busy ? takeMode(status.kind) : undefined) ?? "talk"}
            size={compact ? BALL.compact : BALL.wide}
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
          <div className="grid max-w-full text-aux text-fg-muted [&>*]:[grid-area:1/1]">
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
      </div>
      <ModeCards take={busy ? status.kind : undefined} idle={blocked && !busy} compact={compact} />
    </Card>
  );
}
