import {
  engineReady as engineReadiness,
  enginesReported,
  joinSentences,
  missingField,
  resetLabel,
  takeKeys,
  usableFallback,
} from "@voltip/shared";
import {
  Button,
  cx,
  useBackend,
  useI18n,
  useLevels,
  useServiceUsage,
  useUiState,
  useUsageNow,
} from "@voltip/ui";
import { useEffect } from "react";
import { useAppearance } from "../app/appearance";
import { SPEECH_ROUTE, speechSetupRoute, useRouter } from "../app/router";
import { useRecordingSource, useTakeSource } from "../features/audio/RecordingSource";
import { useAudioMeter } from "../features/audio/useAudioMeter";
import { useChosenMicrophone } from "../features/audio/useMicrophoneTest";
import { useDictation, useTickingNow } from "../features/dictation/useDictation";
import { HomeRecordings } from "../features/history/Recordings";
import { GuideCard, type GuideProblem } from "../features/home/GuideCard";
import { HomeNotices } from "../features/home/HomeNotices";
import { RecentCard } from "../features/home/RecentCard";
import { ServicesCard } from "../features/home/ServicesCard";
import { StatsCard } from "../features/home/StatsCard";
import { usePermissionGate } from "../features/permissions/usePermissionGate";
import { installedLocalModel, useSwitchToLocal } from "../features/usage/UsageNotices";
import {
  narrowWindowWidth,
  shortWindowHeight,
  useNarrowWindow,
  useShortWindow,
} from "../shell/sidebar-layout";
import { DESKTOP_PAGE } from "../shell/page-margins";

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
  const short = useShortWindow(shortWindowHeight(appearance.fontSizePx));
  const gap = short ? "gap-3" : "gap-4";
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
  const { source: input } = useTakeSource();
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
  // docs/dictation.md §15.1: without it nothing is recorded, so the card says it, and a missing
  // service before it.
  const permissions = usePermissionGate(usesMicrophone);
  const refused = engineReady && permissions.blocking.includes("microphone");
  const ready = engineReady && !refused && micError === undefined && unavailable === undefined;

  // docs/dictation.md §27: used up with nothing to stand in for it: the card says so and offers the
  // way out; the shortcut and the button still record, and the recording is kept to recognise again.
  const usageNow = useUsageNow();
  const usage = useServiceUsage("asr");
  const usedUp =
    ready &&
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
  // What the chosen service lacks is a press away; the page with all of them stays beside it.
  const lacks = missingField({ issue: engines.asr_issue });
  const fixSpeech =
    lacks === undefined ? (
      openSpeech
    ) : (
      <span className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          data-testid="home-fix-speech"
          onClick={() => {
            navigate(speechSetupRoute(engines.asr_provider));
          }}>
          {t(`engines.fill.${lacks}`)}
        </Button>
        {openSpeech}
      </span>
    );
  const problem: GuideProblem | undefined = refused
    ? {
        title: t("home.blocked.permission"),
        text: t("home.permission.microphone"),
        actions: (
          <span className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              data-testid="home-open-permission"
              onClick={() => {
                permissions.request("microphone");
              }}>
              {t("home.blocked.openSystem")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                navigate({ name: "onboarding", step: 1 });
              }}>
              {t("home.permission.guide")}
            </Button>
          </span>
        ),
        blocking: true,
      }
    : !ready
      ? {
          title: t("home.status.notReady"),
          text: !engineReady
            ? !reported
              ? t(
                  stateError === undefined
                    ? "home.blocked.waitingCore"
                    : "home.blocked.retryingCore",
                )
              : engines.asr_issue === "model_not_installed"
                ? t("home.blocked.noModel")
                : t("home.blocked.issue", {
                    issue: t(`engines.issue.${engines.asr_issue ?? "unavailable"}`),
                  })
            : (unavailable ?? t("home.blocked.mic", { error: micError ?? "" })),
          actions: !engineReady && reported ? fixSpeech : undefined,
          blocking: true,
        }
      : usedUp && !busy
        ? {
            title: t("usage.hero.title"),
            text: joinSentences(
              t("usage.hero.body", {
                reset: resetLabel(usage.resetAtMs ?? usageNow, usageNow, locale),
              }),
              t("usage.hero.note"),
            ),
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

  return (
    <div
      className={cx(
        "home-page @container/home flex min-h-full flex-col pt-0",
        DESKTOP_PAGE,
        gap,
        short ? "pb-3" : "pb-4",
        // The compact density has less already.
        short && appearance.density === "default" && "[--card-pad:18px]",
      )}
      data-testid="page-home">
      <HomeNotices
        permissions={permissions.blocking.filter((p) => !(refused && p === "microphone"))}
        speechUsedUp={usedUp}
        onRequest={permissions.request}
      />
      <GuideCard
        dictation={dictation}
        now={now}
        source={source}
        sourceLocked={!reported || busy}
        history={history}
        problem={problem}
        readiness={readiness}
        compact={compact}
        short={short}
        keysWait={permissions.blocking.includes("accessibility")}
      />
      {/* In the wide layout the recent list and the services end on the same line. */}
      <div className={cx("home-columns grid grid-cols-1", gap)}>
        <div className={cx("home-records flex min-w-0 flex-col", gap)}>
          {/* docs/dictation.md §26: the recordings no text came from, for 重新识别 in place. */}
          <HomeRecordings />
          <RecentCard now={now} />
        </div>
        <div
          data-testid="home-aside"
          className={cx(
            "home-aside grid min-w-0 grid-cols-1 @min-[42rem]:grid-cols-2 @min-[48rem]:flex @min-[48rem]:flex-col",
            gap,
          )}>
          <StatsCard now={now} />
          <ServicesCard
            source={source}
            usesMicrophone={usesMicrophone}
            meter={meter}
            busy={busy}
            recording={listening}
            refused={permissions.blocking.includes("microphone")}
          />
        </div>
      </div>
    </div>
  );
}
