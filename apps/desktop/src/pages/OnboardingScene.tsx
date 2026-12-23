import { defaultOverlayStyle } from "@voltip/shared";
import {
  Pill,
  type PillState,
  cx,
  isDarkTheme,
  overlayTheme,
  useExampleLevels,
  useI18n,
  useReducedMotion,
  useUiState,
} from "@voltip/ui";
import { useEffect, useState } from "react";
import { useAppearance } from "../app/appearance";

/** The picture's beats, a second each: talking, the recognition, and the text that has come. */
const BEAT_MS = 1000;
const TALKS = 4;
const WORKS = 1;
const STANDS = 5;

type ScenePhase = Extract<PillState, "listening" | "processing" | "inserted">;

function phaseAt(beat: number): ScenePhase {
  if (beat < TALKS) return "listening";
  return beat < TALKS + WORKS ? "processing" : "inserted";
}

/** What the app is for, in a picture: a document with the text cursor in it and the pill over it.
 *  The pill listens to an example voice, then the text stands at the cursor, and it begins again.
 *  With less motion it shows the end of it and stands still. It is one image to a screen reader, and
 *  nothing in it can be pressed. */
export function OnboardingScene() {
  const { t } = useI18n();
  const { settings } = useUiState();
  const { resolvedTheme } = useAppearance();
  const still = useReducedMotion();
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (still) return undefined;
    const timer = setInterval(() => {
      setBeat((b) => (b + 1) % (TALKS + WORKS + STANDS));
    }, BEAT_MS);
    return () => {
      clearInterval(timer);
    };
  }, [still]);
  const phase = still ? "inserted" : phaseAt(beat);
  const history = useExampleLevels(phase === "listening");
  const style = settings.overlay_style ?? defaultOverlayStyle();
  const theme = overlayTheme(resolvedTheme, style.surface);
  const written = phase === "inserted";
  return (
    <div
      role="img"
      aria-label={t("onboarding.scene.label")}
      data-phase={phase}
      className="relative isolate flex min-h-[13rem] flex-1 [@container_guide_(max-height:32rem)]:min-h-0 items-center justify-center">
      <div
        inert
        aria-hidden
        className="flex h-full max-h-[21rem] w-full max-w-[27rem] flex-col rounded-inner border border-raised-edge bg-raised pb-20 shadow-row [@container_guide_(max-height:32rem)]:pb-13">
        <div className="flex items-center gap-1.5 border-b border-line px-3.5 py-2.5 [@container_guide_(max-height:32rem)]:hidden">
          {[0, 1, 2].map((dot) => (
            <span key={dot} className="size-2 rounded-full bg-border-strong" />
          ))}
          <span className="ml-1.5 text-aux font-medium text-fg-muted">
            {t("onboarding.scene.title")}
          </span>
        </div>
        <div className="flex flex-col gap-2 px-5 py-4 text-body [@container_guide_(max-height:32rem)]:px-3 [@container_guide_(max-height:32rem)]:py-2 leading-relaxed text-fg">
          <p className="[@container_guide_(max-height:32rem)]:hidden">
            {t("onboarding.scene.line")}
          </p>
          <p>
            {written && (
              <span className="rounded-[0.3em] bg-fn-talk-soft box-decoration-clone px-[0.15em] motion-safe:[animation:vt-appear_260ms_ease-out]">
                {t("settings.appearance.overlayStyle.preview.dictation.committed")}
              </span>
            )}
            <span
              className={cx(
                "ml-0.5 inline-block h-[1.2em] w-0.5 rounded-pill bg-fn-talk align-[-0.22em]",
                !still && "[animation:vt-pulse_1.2s_ease-in-out_infinite]",
              )}
            />
          </p>
        </div>
      </div>
      <div
        inert
        aria-hidden
        data-theme={theme}
        className="absolute inset-x-0 bottom-[max(1rem,calc(50%-9rem))] flex justify-center [@container_guide_(max-height:32rem)]:bottom-1.5">
        <Pill
          state={phase}
          look={{ ...style, layout: "minimal", size: "medium" }}
          dark={isDarkTheme(theme)}
          readout={phase === "listening" ? `00:0${beat + 1}` : undefined}
          history={history}
          onStop={nothing}
          onCancel={nothing}
        />
      </div>
    </div>
  );
}

const nothing = (): void => undefined;
