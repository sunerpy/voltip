import {
  type DictationPhase,
  type InjectPreflight,
  type Via,
  activationHint,
  cancelKeyWorks,
  defaultOverlayStyle,
  dictationPhaseLabel,
  isDarkTheme,
  takeKeys,
  viaLabel,
} from "@voltip/shared";
import {
  Button,
  Card,
  Icon,
  Keycap,
  Lamp,
  LevelWave,
  POLISH_TINT,
  Textarea,
  cx,
  useBackend,
  useI18n,
  useLevels,
  useUiState,
  waveColorOf,
} from "@voltip/ui";
import { useEffect, useState } from "react";
import { useAppearance } from "../app/appearance";
import type { DictationControls } from "../features/dictation/useDictation";
import { useTickingNow } from "../features/dictation/useDictation";
import { LiveMicButton } from "../features/home/LiveMicButton";
import { micButtonState } from "../features/home/mic-state";
import { MODE_LAMP, MODE_TEXT, POLISH_LAMP, POLISH_TEXT } from "../features/home/take-modes";
import { shortModel } from "../shell/page-meta";

/** What the last take of step 4 wrote. */
export interface TrialResult {
  text: string;
  via: Via;
  refined: boolean;
}

/** The last finished take of the guide: it stays once the core has gone back to idle. */
export function useTrialResult(phase: DictationPhase): TrialResult | undefined {
  const latest: TrialResult | undefined =
    phase.phase === "done"
      ? {
          text: phase.text,
          via: phase.via,
          refined: phase.refined,
        }
      : undefined;
  // Derived state adjusted during render, keyed on the phase object the core sent.
  const [trial, setTrial] = useState<{
    phase: unknown;
    result: TrialResult | undefined;
  }>({
    phase: undefined,
    result: undefined,
  });
  if (latest !== undefined && trial.phase !== phase) setTrial({ phase, result: latest });
  return latest ?? trial.result;
}

/** The colours of the phase line: the take's own, that of the polish, and how it ended. */
function phaseLook(phase: DictationPhase): {
  text: string;
  lamp: string | undefined;
} {
  switch (phase.phase) {
    case "listening":
      return { text: MODE_TEXT.talk, lamp: MODE_LAMP.talk };
    case "processing":
      return phase.stage === "refining"
        ? { text: POLISH_TEXT, lamp: POLISH_LAMP }
        : { text: MODE_TEXT.talk, lamp: MODE_LAMP.talk };
    case "done":
      return { text: "text-ok-text", lamp: undefined };
    case "failed":
      return { text: "text-fn-warn-text", lamp: "bg-fn-warn!" };
    default:
      return { text: "text-fg-muted", lamp: undefined };
  }
}

/** The microphone of the home page: a click starts and ends a real take, the rings and the wave
 *  follow the voice, and the line under it says where the take is. */
export function TrialStage({
  dictation,
  result,
}: {
  dictation: DictationControls;
  result: TrialResult | undefined;
}) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const { resolvedTheme } = useAppearance();
  const { phase, listening, processing } = dictation;
  const now = useTickingNow(listening);
  const history = useLevels(listening);
  const dark = isDarkTheme(resolvedTheme);
  const style = state.settings.overlay_style ?? defaultOverlayStyle();
  const polishing = phase.phase === "processing" && phase.stage === "refining";
  const look = phaseLook(phase);
  const name = listening
    ? t("onboarding.trial.stop")
    : processing
      ? t("onboarding.trial.processing")
      : t(result === undefined ? "onboarding.trial.start" : "onboarding.trial.again");
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 pt-6 pb-1 [@container_guide_(max-height:32rem)]:flex-row [@container_guide_(max-height:32rem)]:gap-5 [@container_guide_(max-height:32rem)]:py-1 [@container_guide_(max-height:32rem)]:pl-3">
      <LiveMicButton
        history={history}
        state={micButtonState(phase, false)}
        size={108}
        label={name}
        disabled={processing}
        className={processing ? "disabled:opacity-100!" : undefined}
        onClick={() => {
          if (listening) dictation.stop();
          else dictation.start();
        }}
      />
      <div className="mt-6 flex w-full min-w-0 max-w-[20rem] flex-col items-center gap-2 [@container_guide_(max-height:32rem)]:mt-0">
        <p
          role="status"
          data-testid="trial-status"
          data-phase={phase.phase}
          className={cx(
            "flex max-w-full items-center gap-2 text-center text-body font-semibold tabular-nums",
            look.text,
          )}>
          {look.lamp === undefined ? (
            <Lamp size={8} tone={phase.phase === "done" ? "ok" : "idle"} />
          ) : (
            <Lamp size={8} pulse={listening || processing} className={look.lamp} />
          )}
          <span>
            {phase.phase === "idle"
              ? t("onboarding.trial.idle")
              : dictationPhaseLabel(phase, now, locale).text}
          </span>
        </p>
        <div data-testid="trial-wave" data-active={listening} className="h-9 w-full">
          <LevelWave
            history={history}
            wave={style.wave}
            color={polishing ? POLISH_TINT[dark ? "dark" : "light"] : waveColorOf(style.color)}
            dark={dark}
            active={listening}
            height={36}
            label={null}
          />
        </div>
        {/* It keeps its room, so that nothing moves as the take begins and ends. */}
        <Button
          size="sm"
          onClick={dictation.cancel}
          className={listening ? undefined : "invisible"}
          tabIndex={listening ? undefined : -1}>
          {t("onboarding.trial.cancel")}
          {cancelKeyWorks(state.hotkey) && (
            <span aria-hidden>
              <Keycap size="sm">Esc</Keycap>
            </span>
          )}
        </Button>
      </div>
    </div>
  );
}

/** Whether an injection would land, asked once as the step opens (Windows integrity levels, the
 *  secure desktop); other hosts answer unchecked and nothing is said. */
function usePreflight(): InjectPreflight | undefined {
  const { backend } = useBackend();
  const [preflight, setPreflight] = useState<InjectPreflight | undefined>(undefined);
  useEffect(() => {
    let disposed = false;
    backend.injectPreflight().then(
      (p) => {
        if (!disposed) setPreflight(p);
      },
      () => undefined,
    );
    return () => {
      disposed = true;
    };
  }, [backend]);
  return preflight?.checked === true ? preflight : undefined;
}

/** Step 4: the text of the take as it was written, by whom it was recognised, and, once something
 *  was, that the guide is through. */
export function OnboardingTrial({ result }: { result: TrialResult | undefined }) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const { engines, settings } = state;
  const { activation, hotkey } = settings;
  const preflight = usePreflight();
  const talkText = takeKeys(state, t).talk?.join("+") ?? hotkey;
  return (
    <>
      <Textarea
        label={t("onboarding.trial.label")}
        rows={4}
        readOnly
        value={result?.text ?? ""}
        placeholder={t(`onboarding.trial.placeholder.${activation}`, {
          hotkey: talkText,
          sentence: t("onboarding.trial.sentence"),
        })}
      />
      {preflight !== undefined && (
        <p
          className="text-aux leading-normal text-fg-muted"
          data-testid="trial-preflight"
          data-decision={preflight.decision}>
          {t(`onboarding.trial.preflight.${preflight.decision}`, {
            process: preflight.target_process ?? t("onboarding.trial.preflight.unknownProcess"),
          })}
        </p>
      )}
      <p className="text-aux leading-normal text-fg-muted" data-testid="trial-note">
        {result !== undefined
          ? t("onboarding.trial.heard", {
              refined: t(
                result.refined ? "onboarding.trial.refined" : "onboarding.trial.notRefined",
              ),
              via: viaLabel(result.via, locale),
            })
          : t("onboarding.trial.pending", {
              model: shortModel(engines.asr_model),
              provider: t(`engines.provider.${engines.asr_provider}`),
              refine:
                engines.refine_enabled && engines.refine_ready
                  ? t("onboarding.trial.pendingRefine", {
                      model: shortModel(engines.refine_model),
                    })
                  : t("onboarding.trial.pendingNoRefine"),
            })}
      </p>
      {result !== undefined && (
        <Card level="inner" padding="none">
          <div role="status" data-testid="trial-done" className="flex items-center gap-3.5 p-4">
            <span
              aria-hidden
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok-text">
              <Icon name="check" size={21} strokeWidth={2.4} />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-section font-semibold text-fg">
                {t("onboarding.trial.done")}
              </span>
              <span className="text-aux leading-normal text-fg-muted">
                {t("onboarding.trial.doneBody", {
                  how: activationHint(activation, talkText, locale),
                })}
              </span>
            </span>
          </div>
        </Card>
      )}
    </>
  );
}
