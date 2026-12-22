import {
  engineReady as engineReadiness,
  enginesReported,
  resetLabel,
  takeKeys,
  usableFallback,
} from "@voltip/shared";
import {
  Button,
  useBackend,
  useI18n,
  useLevels,
  useServiceUsage,
  useUiState,
  useUsageNow,
} from "@voltip/ui";
import { useEffect, useRef } from "react";
import { useAppearance } from "../app/appearance";
import { SPEECH_ROUTE, useRouter } from "../app/router";
import { useRecordingSource } from "../features/audio/RecordingSource";
import { useAudioMeter } from "../features/audio/useAudioMeter";
import { useChosenMicrophone } from "../features/audio/useMicrophoneTest";
import { useDictation, useTickingNow } from "../features/dictation/useDictation";
import { HomeRecordings } from "../features/history/Recordings";
import { GuideCard, type GuideProblem } from "../features/home/GuideCard";
import { HomeNotices } from "../features/home/HomeNotices";
import { RecentCard } from "../features/home/RecentCard";
import { ServicesCard } from "../features/home/ServicesCard";
import { StatsCard } from "../features/home/StatsCard";
import { installedLocalModel, useSwitchToLocal } from "../features/usage/UsageNotices";
import { narrowWindowWidth, useNarrowWindow } from "../shell/sidebar-layout";

/** Home: the guide card (how a take starts, what it records, the take itself while it runs), then
 *  the recent entries beside the statistics and the services at work, which move under them in a
 *  narrow window. Every number and state comes from the core: `state.dictation`, `state.engines`,
 *  `state.history_recent` and `history_stats` (docs/dictation.md §4.5). */
export function Home() {
  const { navigate } = useRouter();
  const state = useUiState();
  const { error: stateError } = useBackend();
  const { t, locale } = useI18n();
  const { local: appearance } = useAppearance();
  const compact = useNarrowWindow(narrowWindowWidth(appearance.fontSizePx));
  const dictation = useDictation();
  const { listening, processing } = dictation;
  const now = useTickingNow(listening);
  const source = useRecordingSource();
  const busy = listening || processing;
  // With this window in front Esc cancels a take also where the system's own Esc is out of reach
  // (docs/dictation.md §13). A dialog, a menu or a panel over the page takes its own Esc first.
  const { cancel } = dictation;
  useEffect(() => {
    if (!busy) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.repeat) return;
      e.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [busy, cancel]);
  const input = busy
    ? (dictation.status.source ?? source.recording.source)
    : source.recording.source;
  const usesMicrophone = input !== "system";
  // What the take hears comes from its recorder, whichever source it records. The page opens no
  // microphone: only the test in the services' panel does.
  const history = useLevels(listening);
  const meter = useAudioMeter(false, useChosenMicrophone());
  const engines = state.engines;
  const reported = enginesReported(engines);

  // docs/dictation.md §3 / §10: the core says whether recognition can run (a local model installed,
  // a provider with its key and endpoint).
  const engineReady = engineReadiness(engines);
  const unavailable = input === "microphone" ? undefined : source.unavailable;
  const micError = usesMicrophone ? meter.error : undefined;
  const ready = engineReady && micError === undefined && unavailable === undefined;

  // docs/dictation.md §27: used up with nothing to stand in for it: the card says so and offers the
  // way out; the shortcut and the button still record, and the recording is kept to recognise again.
  const usageNow = useUsageNow();
  const usage = useServiceUsage("asr");
  const usedUp =
    ready &&
    !busy &&
    state.usage.builtin &&
    engines.asr_provider === "builtin" &&
    usage.tone === "out" &&
    usableFallback(engines.asr_fallback, usageNow) === undefined;
  const localModel = installedLocalModel(state.models, state.settings.engines);
  const switchToLocal = useSwitchToLocal();

  const openSpeech = (
    <Button
      size="sm"
      data-testid="home-open-speech"
      onClick={() => {
        navigate(SPEECH_ROUTE);
      }}>
      {t("home.guide.openSpeech")}
    </Button>
  );
  const problem: GuideProblem | undefined = !ready
    ? {
        title: t("home.status.notReady"),
        text: !engineReady
          ? !reported
            ? t(stateError === undefined ? "home.blocked.waitingCore" : "home.blocked.retryingCore")
            : engines.asr_issue === "model_not_installed"
              ? t("home.blocked.noModel")
              : t("home.blocked.issue", {
                  issue: t(`engines.issue.${engines.asr_issue ?? "unavailable"}`),
                })
          : (unavailable ?? t("home.blocked.mic", { error: micError ?? "" })),
        actions: !engineReady && reported ? openSpeech : undefined,
        blocking: true,
      }
    : usedUp
      ? {
          title: t("usage.hero.title"),
          text: `${t("usage.hero.body", {
            reset: resetLabel(usage.resetAtMs ?? usageNow, usageNow, locale),
          })} ${t("usage.hero.note")}`,
          actions: (
            <span className="flex flex-wrap items-center gap-2" data-testid="home-usage-out">
              <Button
                size="sm"
                variant="primary"
                data-testid="home-use-local"
                onClick={() => {
                  if (localModel === undefined) navigate({ name: "speech", section: "local" });
                  else switchToLocal(localModel);
                }}>
                {localModel === undefined
                  ? t("usage.notice.downloadLocal")
                  : t("usage.notice.useLocal")}
              </Button>
              {openSpeech}
            </span>
          ),
          blocking: false,
        }
      : undefined;
  const readiness = listening
    ? t("home.status.listening")
    : processing
      ? t("home.status.processing")
      : (problem?.title ??
        [
          t("home.status.ready"),
          ...(takeKeys(state, t).talk === undefined
            ? []
            : [
                t(
                  engines.asr_provider === "local"
                    ? "home.status.readyDetailLocal"
                    : "home.status.readyDetail",
                  { source: t(`recordingSource.home.${input}`) },
                ),
              ]),
        ].join(" · "));

  const page = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={page}
      className="@container mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-6 pt-0 pb-4"
      data-testid="page-home">
      <HomeNotices usesMicrophone={usesMicrophone} />
      <GuideCard
        dictation={dictation}
        now={now}
        source={source}
        sourceLocked={!reported || busy}
        history={history}
        problem={problem}
        readiness={readiness}
        compact={compact}
      />
      <div className="grid grid-cols-1 items-start gap-4 @min-[60rem]:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          {/* docs/dictation.md §26: the recordings no text came from, for 重新识别 in place. */}
          <HomeRecordings />
          <RecentCard page={page} aside={aside} now={now} />
        </div>
        <div
          ref={aside}
          data-testid="home-aside"
          className="grid min-w-0 grid-cols-1 items-start gap-4 @min-[44rem]:grid-cols-2 @min-[60rem]:grid-cols-1">
          <StatsCard now={now} />
          <ServicesCard
            source={source}
            usesMicrophone={usesMicrophone}
            meter={meter}
            busy={busy}
            recording={listening}
          />
        </div>
      </div>
    </div>
  );
}
