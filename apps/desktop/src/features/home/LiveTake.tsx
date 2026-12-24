import {
  type KeyCaps as Caps,
  type DictationStatus,
  cancelKeyWorks,
  defaultOverlayStyle,
  liveCaptionParts,
  liveTextGap,
  takePhaseLabel,
} from "@voltip/shared";
import {
  Button,
  Icon,
  Keycap,
  Lamp,
  type LevelHistory,
  LevelWave,
  type WaveMode,
  cx,
  polishTint,
  useI18n,
  useUiState,
  waveColorOf,
} from "@voltip/ui";
import { useAppearance } from "../../app/appearance";
import { SOURCE_ICONS } from "../audio/RecordingSource";
import { takeTarget } from "../dictation/take-target";
import { KeyCaps } from "./KeyCaps";
import { MODE_LAMP, MODE_TEXT, POLISH_LAMP, POLISH_TEXT, takeMode } from "./take-modes";

export interface LiveTakeProps {
  status: DictationStatus;
  now: number;
  /** How loud what it records has been. */
  history: LevelHistory;
  /** The key that finishes the take, when a press of it does. */
  finishKey: Caps | undefined;
  onCancel: () => void;
  onFinish: () => void;
}

/** What a take is doing, in the place of the card's title: what it listens for and for how long,
 *  where it records from and writes to, its words as they come (the last two lines), the voice, and
 *  its two buttons; of one that is done, the text that went in. It takes up exactly the room the
 *  title had, so nothing below it moves. */
export function LiveTake({ status, now, history, finishKey, onCancel, onFinish }: LiveTakeProps) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const { resolvedTheme } = useAppearance();
  const { phase, kind } = status;
  const listening = phase.phase === "listening";
  const mode: WaveMode = takeMode(kind) ?? "talk";
  // A translation and a question keep their colour to the end; a dictation is polished in another.
  const polishing = phase.phase === "processing" && phase.stage === "refining" && mode === "talk";
  const label = takePhaseLabel(status, now, locale);
  const live = listening ? phase.live : undefined;
  const caption = live === undefined ? undefined : liveCaptionParts(live);
  const done = phase.phase === "done";
  const committed =
    caption?.committed ??
    (phase.phase === "processing" ? (phase.preview ?? "") : done ? phase.text : "");
  const current = caption?.current ?? "";
  // docs/dictation.md §39.6: grey while it is a preview, in the colour of the text once it is the
  // take's own.
  const previewed =
    live?.streaming === false ||
    (phase.phase === "processing" &&
      (phase.stage === "transcribing" || phase.stage === "finalizing"));
  // Nobody has to talk while the computer's sound alone is recorded.
  const words = status.source === "system" ? "home.guide.system" : "home.guide.voice";
  const waiting = !listening
    ? ""
    : !phase.ready
      ? t(`${words}.opening`)
      : t(state.engines.preview_source === undefined ? `${words}.later` : `${words}.live`);
  const target = takeTarget(status, state.engines.inject, t);
  const style = state.settings.overlay_style ?? defaultOverlayStyle();
  const icons = status.source === undefined ? undefined : SOURCE_ICONS[status.source];
  return (
    <div className="absolute inset-0 flex flex-col justify-between gap-2" data-testid="home-live">
      <div className="flex min-w-0 items-center gap-2.5 text-aux text-fg-muted">
        {/* What it does and for how long is never cut: in a narrow card the application and the note
            about the preview give way. */}
        <span className="inline-flex shrink-0 items-center gap-2">
          {done ? (
            <Icon name="check" size={14} strokeWidth={2.4} className="text-fn-ok-icon" />
          ) : (
            <Lamp size={8} pulse className={polishing ? POLISH_LAMP : MODE_LAMP[mode]} />
          )}
          <span
            className={cx(
              "shrink-0 text-body font-semibold whitespace-nowrap tabular-nums",
              done ? "text-fn-ok-text" : polishing ? POLISH_TEXT : MODE_TEXT[mode],
            )}
            title={label.text}
            data-testid="home-phase">
            {label.text}
          </span>
        </span>
        {status.remote !== undefined ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Icon name="phone" size={14} className="shrink-0" />
            <span className="truncate" data-user-text>
              {status.remote}
            </span>
          </span>
        ) : (
          status.source !== undefined && (
            <span
              className="inline-flex h-[1.9em] shrink-0 items-center gap-1.5 rounded-tag bg-accent-soft px-2 font-medium text-accent-text"
              data-testid="home-live-source">
              {(typeof icons === "string" ? [icons] : (icons ?? [])).map((icon) => (
                <Icon key={icon} name={icon} size={13} className="shrink-0" />
              ))}
              {t(`recordingSource.home.${status.source}`)}
            </span>
          )
        )}
        {target !== undefined && (
          <span className="min-w-0 truncate" data-testid="home-live-app" data-user-text>
            {target}
          </span>
        )}
        {live?.degraded !== undefined && (
          <span
            className="min-w-0 truncate text-warning"
            title={live.degraded}
            data-testid="home-live-degraded">
            {live.streaming
              ? t("home.engine.liveDegradedStreaming")
              : t("home.engine.liveDegraded")}
          </span>
        )}
      </div>
      <div
        className="flex h-[2.9em] flex-col justify-end overflow-hidden text-[calc(20px*var(--type-scale))] leading-[1.45] font-medium"
        data-testid="home-live-text">
        {committed === "" && current === "" ? (
          <p className="my-auto text-section font-normal text-fg-subtle">{waiting}</p>
        ) : (
          <p className={cx("break-words", previewed ? "text-fg-muted" : "text-fg")} data-user-text>
            {committed}
            {liveTextGap(committed, current)}
            {current !== "" && <span className="text-fg-muted">{current}</span>}
          </p>
        )}
      </div>
      <div className="flex min-h-control items-center gap-4">
        <LevelWave
          history={history}
          wave={style.wave}
          mode={mode}
          color={polishing ? polishTint(resolvedTheme) : waveColorOf(style.color)}
          theme={resolvedTheme}
          active={listening}
          height={36}
          label={null}
          className="min-w-0 flex-1"
        />
        {!done && (
          <Button data-testid="home-cancel" onClick={onCancel}>
            {t("common.cancel")}
            {cancelKeyWorks(state.hotkey) && <Keycap size="sm">Esc</Keycap>}
          </Button>
        )}
        {listening && (
          <Button variant="soft" data-testid="home-finish" onClick={onFinish}>
            {t("home.guide.complete")}
            {finishKey !== undefined && <KeyCaps caps={finishKey} size="sm" />}
          </Button>
        )}
      </div>
    </div>
  );
}
