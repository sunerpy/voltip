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
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useAppearance } from "../app/appearance";
import { SPEECH_ROUTE, speechSetupRoute, useRouter } from "../app/router";
import { useRecordingSource, useTakeSource } from "../features/audio/RecordingSource";
import { useAudioMeter } from "../features/audio/useAudioMeter";
import { useChosenMicrophone } from "../features/audio/useMicrophoneTest";
import { useDictation, useTickingNow } from "../features/dictation/useDictation";
import { HomeRecordings } from "../features/history/Recordings";
import { dayStarts, useRowsThatFit } from "../features/history/recent-rows";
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
import { PAGE_MARGINS } from "../shell/page-margins";

/** The fewest recent rows; a taller window, or a taller column beside them, has more. */
const ROWS_MIN = 4;

function heldHeight(height: number | undefined) {
  if (height === undefined) return undefined;
  const style: CSSProperties & Record<"--held-h", string> = { "--held-h": `${height}px` };
  return style;
}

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

  const page = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // The column beside the list as tall as it was before an entry was opened: the entry's text makes
  // the list longer, and the statistics must not stretch along with it.
  const [held, setHeld] = useState<number | undefined>(undefined);
  const rows = useRowsThatFit(
    { page, card, list, aside },
    ROWS_MIN,
    dayStarts(state.history_recent),
  );
  return (
    <div
      ref={page}
      className={cx(
        "@container mx-auto flex min-h-full w-full max-w-[1600px] flex-col pt-0",
        PAGE_MARGINS,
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
      {/* Side by side, the two columns end on one line, whichever has more, and no higher than the
          window. */}
      <div
        className={cx(
          "grid grid-cols-1 @min-[60rem]:flex-1 @min-[60rem]:grid-cols-[minmax(0,1.72fr)_minmax(0,1fr)]",
          gap,
        )}>
        <div className={cx("flex min-w-0 flex-col", gap)}>
          {/* docs/dictation.md §26: the recordings no text came from, for 重新识别 in place. */}
          <HomeRecordings />
          <RecentCard
            card={card}
            list={list}
            rows={rows}
            now={now}
            onOpenChange={(open) => {
              const height = aside.current?.getBoundingClientRect().height;
              setHeld((was) => (open ? (was ?? height) : undefined));
            }}
          />
        </div>
        <div
          ref={aside}
          data-testid="home-aside"
          className={cx(
            "grid min-w-0 grid-cols-1 @min-[44rem]:grid-cols-2 @min-[60rem]:flex @min-[60rem]:flex-col",
            gap,
            held !== undefined && "@min-[60rem]:min-h-(--held-h) @min-[60rem]:self-start",
          )}
          style={heldHeight(held)}>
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
