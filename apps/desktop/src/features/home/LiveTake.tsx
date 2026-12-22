import {
  type KeyCaps as Caps,
  type DictationStatus,
  isDarkTheme,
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
  WAVE_COLORS,
  type WaveColor,
  type WaveMode,
  cx,
  isOwnColor,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useAppearance } from "../../app/appearance";
import { SOURCE_ICONS } from "../audio/RecordingSource";
import { KeyCaps } from "./KeyCaps";
import { MODE_LAMP, MODE_TEXT, takeMode } from "./take-modes";

/** The overlay's colour setting for the waveform; the mode's own for one that is not a colour. */
function waveColor(color: string | undefined): WaveColor {
  if (color === undefined) return "mode";
  return WAVE_COLORS.find((known) => known === color) ?? (isOwnColor(color) ? color : "mode");
}

export interface LiveTakeProps {
  status: DictationStatus;
  now: number;
  /** How loud the voice has been. */
  history: LevelHistory;
  /** Whether the levels are metered: they are not for a take of the computer's sound alone. */
  metered: boolean;
  /** The key that finishes the take, when a press of it does. */
  finishKey: Caps | undefined;
  onCancel: () => void;
  onFinish: () => void;
}

/** What a take is doing, in the place of the card's title: what it listens for and for how long,
 *  where it records from and writes to, its words as they come (the last two lines), the voice, and
 *  its two buttons. It takes up exactly the room the title had, so nothing below it moves. */
export function LiveTake({
  status,
  now,
  history,
  metered,
  finishKey,
  onCancel,
  onFinish,
}: LiveTakeProps) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const { resolvedTheme } = useAppearance();
  const { phase, kind } = status;
  const listening = phase.phase === "listening";
  const mode: WaveMode = takeMode(kind) ?? "talk";
  const label = takePhaseLabel(status, now, locale);
  const live = listening ? phase.live : undefined;
  const caption = live === undefined ? undefined : liveCaptionParts(live);
  const committed =
    caption?.committed ?? (phase.phase === "processing" ? (phase.preview ?? "") : "");
  const current = caption?.current ?? "";
  const waiting = !listening
    ? ""
    : !phase.ready
      ? t("home.guide.opening")
      : t(
          state.engines.preview_source === undefined ? "home.guide.speakLater" : "home.guide.speak",
        );
  const app = status.context?.app;
  const style = state.settings.overlay_style;
  const icons = status.source === undefined ? undefined : SOURCE_ICONS[status.source];
  return (
    <div className="absolute inset-0 flex flex-col justify-between gap-2" data-testid="home-live">
      <div className="flex min-w-0 items-center gap-2.5 text-aux text-fg-muted">
        <span className="inline-flex min-w-0 items-center gap-2">
          <Lamp size={8} pulse className={MODE_LAMP[mode]} />
          <span
            className={cx("truncate text-body font-semibold", MODE_TEXT[mode])}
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
        {app !== undefined && state.engines.inject === "paste" && kind !== "home" && (
          <span className="min-w-0 truncate" data-testid="home-live-app" data-user-text>
            {t("home.guide.writesTo", { app: app.name })}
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
          <p className="break-words text-fg" data-user-text>
            {committed}
            {liveTextGap(committed, current)}
            {current !== "" && <span className="text-fg-muted">{current}</span>}
          </p>
        )}
      </div>
      <div className="flex min-h-control items-center gap-4">
        <LevelWave
          history={history}
          wave={style?.wave}
          mode={mode}
          color={waveColor(style?.color)}
          dark={isDarkTheme(resolvedTheme)}
          active={listening && metered}
          height={36}
          label={null}
          className="min-w-0 flex-1"
        />
        {listening && (
          <>
            <Button data-testid="home-cancel" onClick={onCancel}>
              {t("common.cancel")}
              <Keycap size="sm">Esc</Keycap>
            </Button>
            <Button variant="soft" data-testid="home-finish" onClick={onFinish}>
              {t("home.guide.complete")}
              {finishKey !== undefined && <KeyCaps caps={finishKey} size="sm" />}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
