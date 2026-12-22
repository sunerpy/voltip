import {
  Button,
  Card,
  Eyebrow,
  LiveCaption,
  PILL_STATES,
  Pill,
  type PillState,
  Toast,
  floatingTheme,
  isDarkTheme,
  overlayTheme,
  pillCaption,
  useBackend,
  useExampleLevels,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  type DictationPhase,
  type HomeAnswer,
  type TFunction,
  defaultOverlayStyle,
  homeAnswerCard,
} from "@voltip/shared";
import { useAppearance } from "../app/appearance";
import { useRouter } from "../app/router";
import { copyWithToast, useShell } from "../app/shell-context";
import { isPillState } from "./Overlay";
import { PAGE_MARGINS } from "../shell/page-margins";

type AnsweredPhase = Extract<DictationPhase, { phase: "answered" }>;

// `pnpm dev` only: `App` imports this module behind `import.meta.env.DEV`, so a release build
// carries neither the spec sheet nor its sample values (`scripts/check-web-bundle.sh`).

export interface OverlaySheetProps {
  /** A pill state (`/overlay?state=listening`) draws that one pill over sample values, chromeless,
   *  as the pill window would; anything else draws the whole sheet. */
  state?: string;
}

/** Failure causes: dictionary keys of the cause and its destination, plus the code. */
const FAILURE_CAUSES = [
  ["uipi", "uipi_denied"],
  ["secure", "secure_field"],
  ["focus", "focus_lost"],
  ["paste", "paste_timeout"],
  ["ax", "accessibility_denied"],
  ["wayland", "wayland_tool_missing"],
] as const;

/** Deterministic pseudo-waveform for the live caption, so tests and screenshots are stable. */
export function fakeLevels(tick: number, bars = 40): number[] {
  return Array.from({ length: bars }, (_, i) => {
    const phase = (i + tick) * 0.7;
    return 0.25 + 0.35 * Math.abs(Math.sin(phase)) + 0.2 * Math.abs(Math.sin(phase * 2.3));
  });
}

const READOUTS: Partial<Record<PillState, string>> = {
  listening: "00:07",
  locked: "01:24",
  processing: "0.9 s",
};

/** Sample targets of a home take's answer: entities by name. */
function sampleTargets(...names: string[]): HomeAnswer["success"] {
  return names.map((name) => ({ name, kind: "entity" }));
}

/** A sample home take's answer (docs/dictation.md §36) to `command`, heard as `raw`. */
function sampleAnswered(
  command: string,
  answer: Pick<HomeAnswer, "kind"> & Partial<HomeAnswer>,
  raw = command,
): AnsweredPhase {
  return {
    phase: "answered",
    text: command,
    raw_text: raw,
    duration_ms: 1620,
    asr_ms: 410,
    answer: { success: [], failed: [], continue_conversation: false, ...answer },
  };
}

/** The answer cards' sample answers, in the interface's language: a corrected command whose three
 *  targets were all done, some done, one Home Assistant did not handle, and a question back. */
function homeAnswerSamples(t: TFunction): { id: string; phase: AnsweredPhase }[] {
  return [
    {
      id: "done",
      phase: sampleAnswered(
        t("overlay.answer.doneCommand"),
        {
          kind: { type: "action_done" },
          speech: t("overlay.answer.doneSpeech"),
          success: sampleTargets(
            t("overlay.answer.livingRoom"),
            t("overlay.answer.ceilingLight"),
            t("overlay.answer.lightStrip"),
          ),
        },
        t("overlay.answer.doneRaw"),
      ),
    },
    {
      id: "partial",
      phase: sampleAnswered(t("overlay.answer.partialCommand"), {
        kind: { type: "action_done" },
        speech: t("overlay.answer.partialSpeech"),
        success: sampleTargets(t("overlay.answer.livingRoomLight")),
        failed: sampleTargets(t("overlay.answer.bedroomLight"), t("overlay.answer.study")),
      }),
    },
    {
      id: "error",
      phase: sampleAnswered(t("overlay.answer.errorCommand"), {
        kind: { type: "error", code: "no_valid_targets" },
        speech: t("overlay.answer.errorSpeech"),
      }),
    },
    {
      id: "question",
      phase: sampleAnswered(t("overlay.answer.askCommand"), {
        kind: { type: "query_answer" },
        speech: t("overlay.answer.askSpeech"),
        continue_conversation: true,
      }),
    },
  ];
}

/** The pill spec sheet: the eight pill states, live caption, a result card, the home take's
 *  answer cards, toasts, fallback card and failure causes. A component showcase over sample
 *  values: copying and navigation are real, the locked pill's 结束收音 is the real
 *  `dictation_stop`, and the demo toasts' undo buttons do nothing. */
export default function OverlaySheet({ state }: OverlaySheetProps) {
  const shell = useShell();
  const { backend } = useBackend();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const single = state !== undefined && isPillState(state) ? state : undefined;
  const levels = fakeLevels(0);
  const history = useExampleLevels(true);
  // The toasts float over other windows in the theme the real ones use (澄空 → 夜空); the pill is in
  // the page's own, or the light or dark one of its pair (docs/dictation.md §39.6).
  const { resolvedTheme } = useAppearance();
  const toastTheme = floatingTheme(resolvedTheme);
  const style = useUiState().settings.overlay_style ?? defaultOverlayStyle();
  const pillTheme = overlayTheme(resolvedTheme, style.surface);
  const look = { look: style, dark: isDarkTheme(pillTheme) };

  const fallbackText = t("overlay.fallbackText");
  // While AI polish runs the pill names the preset in use (docs/dictation.md §21), the default one here.
  const refineTag = t("presets.proofread.name");
  // A recording names what it records (docs/dictation.md §22): the default, the microphone.
  const source = (s: PillState) =>
    s === "listening" || s === "locked" ? t("recordingSource.home.microphone") : undefined;
  const sampleLabels: Partial<Record<PillState, string>> = {
    processing: t("overlay.label.processing"),
    inserted: t("overlay.label.inserted"),
    error: t("overlay.label.error"),
  };
  const copyFallback = () => {
    void copyWithToast(shell, fallbackText, t("overlay.copied", { n: fallbackText.length }));
  };
  const answerSamples = homeAnswerSamples(t);

  if (single !== undefined) {
    return (
      <div
        className="flex h-full flex-col items-center justify-end bg-transparent py-2.5"
        data-testid="overlay-window"
        data-theme={pillTheme}>
        <Pill
          {...look}
          state={single}
          history={history}
          readout={READOUTS[single]}
          label={sampleLabels[single]}
          via={single === "inserted" ? "VS Code" : undefined}
          mode={single === "processing" ? refineTag : undefined}
          source={source(single)}
          onCopy={copyFallback}
        />
      </div>
    );
  }

  return (
    <div
      className={`mx-auto flex w-full max-w-[1440px] flex-col gap-4 ${PAGE_MARGINS}`}
      data-testid="page-overlay">
      <Eyebrow>{t("overlay.heading")}</Eyebrow>
      {/* The 3×3 state grid: two columns below `lg`, three fluid columns above. The pills
          inside keep their real overlay widths, the tiles stretch. */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        {PILL_STATES.map((s) => (
          <div key={s} className="flex min-w-0 flex-col gap-1.5">
            <div className="flex h-[156px] flex-col items-center justify-between rounded-14 bg-desktop px-3 pt-3 pb-4">
              {/* The target application's text field the pill floats over (the card anatomy of the design). */}
              <span
                className="hairline flex h-6 w-full max-w-[240px] items-center rounded-6 bg-surface px-2"
                aria-hidden>
                <span className="h-3 w-px bg-fg-muted" />
              </span>
              <div data-theme={pillTheme} className="contents">
                <Pill
                  {...look}
                  state={s}
                  history={history}
                  readout={READOUTS[s]}
                  label={sampleLabels[s]}
                  via={s === "inserted" ? "VS Code" : undefined}
                  mode={s === "processing" ? refineTag : undefined}
                  source={source(s)}
                  onCopy={copyFallback}
                  onStop={() => {
                    void backend.invoke("dictation_stop");
                  }}
                />
              </div>
            </div>
            <span className="mono text-[11px] text-fg-subtle">{pillCaption(s, t)}</span>
          </div>
        ))}
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex h-[156px] items-center justify-center rounded-14 bg-desktop p-3">
            <div data-theme={toastTheme} className="contents">
              <LiveCaption
                committed={t("overlay.captionCommitted")}
                tail={t("overlay.captionTail")}
                tier="preview"
                elapsed="00:12"
                engine={t("overlay.captionEngine")}
                levels={levels}
              />
            </div>
          </div>
          <span className="mono text-[11px] text-fg-subtle">{t("overlay.expanded")}</span>
        </div>
      </div>

      {/* docs/dictation.md §28: the result card a paste the field never received leaves on screen,
          as the overlay draws it; its buttons do nothing here. docs/site's overlay-card captures
          are cut from this tile (`data-testid="overlay-card"`, docs/site/README.md). */}
      <Eyebrow>{t("insertCheck.sheet")}</Eyebrow>
      <div
        className="flex min-h-[156px] items-center justify-center rounded-14 bg-desktop p-3"
        data-testid="overlay-card">
        <div data-theme={pillTheme} className="contents">
          <Pill
            {...look}
            state="error"
            title={t("insertCheck.notWritten")}
            body={fallbackText}
            label={t("insertCheck.notWrittenHint")}
            actions={[
              { label: t("insertCheck.card.paste"), primary: true, onClick: () => undefined },
              { label: t("insertCheck.card.copy"), onClick: () => undefined },
            ]}
            onDismiss={() => undefined}
          />
        </div>
      </div>

      {/* docs/dictation.md §36: a home take's answer cards as the overlay draws them — a corrected command whose three targets were all done, some done,
          one Home Assistant did not handle, and a question back; their × does nothing here.
          docs/site's home-take captures are cut from these tiles
          (`data-testid="overlay-answer-card"`, docs/site/README.md). */}
      <section className="flex flex-col gap-4" data-testid="overlay-answer-cards">
        <Eyebrow>{t("overlay.answer.title")}</Eyebrow>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {answerSamples.map(({ id, phase }) => {
            const card = homeAnswerCard(phase, locale);
            return (
              <div
                key={id}
                className="flex min-h-[156px] items-center justify-center rounded-14 bg-desktop p-3"
                data-testid="overlay-answer-card"
                data-sample={id}>
                <div data-theme={pillTheme} className="contents">
                  <Pill
                    {...look}
                    state={card.outcome === "failed" ? "error" : "inserted"}
                    kind="home"
                    title={
                      card.outcome === "partial"
                        ? t("dictation.homeTake.partial")
                        : card.outcome === "asking"
                          ? t("dictation.homeTake.waiting")
                          : undefined
                    }
                    tag={t("overlay.live.homeTag")}
                    answer={card}
                    onDismiss={() => undefined}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <Eyebrow>{t("overlay.anatomy")}</Eyebrow>
      <p className="mono text-[11px] leading-5 text-fg-muted">{t("overlay.anatomyBody")}</p>

      {/* bottom band: TOAST stack and FALLBACK card share the left column (320–380 px, the
          toast's own width), FAILURE CAUSES takes the rest so its three columns stay single-line;
          below `lg` the two stack. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Eyebrow>{t("overlay.toastTitle")}</Eyebrow>
            <div data-theme={toastTheme} className="contents">
              <Toast
                toast={{
                  id: "t1",
                  message: t("overlay.toast.cancelled"),
                  duration: 5000,
                  action: {
                    label: t("overlay.toast.undo"),
                    keys: "Z",
                    onClick: () => undefined,
                  },
                }}
                onDismiss={() => undefined}
              />
              <Toast
                toast={{
                  id: "t2",
                  message: t("overlay.toast.theme"),
                  duration: 5000,
                  action: {
                    label: t("overlay.toast.undo"),
                    onClick: () => undefined,
                  },
                }}
                onDismiss={() => undefined}
              />
              <Toast
                toast={{
                  id: "t3",
                  message: t("overlay.toast.copied"),
                  duration: 2000,
                }}
                onDismiss={() => undefined}
              />
            </div>
          </div>
          <Card className="flex flex-col gap-2">
            <div className="eyebrow">{t("overlay.fallback.title")}</div>
            <div className="flex items-center gap-2 text-[14px] font-semibold text-fg">
              <span className="text-danger">⚠</span> {t("overlay.fallback.heading")}
            </div>
            <p className="text-[12px] text-fg-muted">{t("overlay.fallback.body")}</p>
            <div className="mono truncate rounded-6 bg-inset px-2 py-1.5 text-[12px] text-fg">
              {fallbackText}
            </div>
            <div className="flex items-center justify-between">
              <span className="mono text-[10px] text-fg-subtle">
                {t("overlay.fallback.stored")}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={copyFallback}>
                  {t("overlay.fallback.copy")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    navigate({ name: "history" });
                  }}>
                  {t("overlay.fallback.openHistory")}
                </Button>
              </div>
            </div>
          </Card>
        </div>
        <Card padding="sm" className="flex flex-col gap-1 self-start">
          <div className="eyebrow mb-1">{t("overlay.failures.title")}</div>
          <table className="w-full text-[12px]">
            <thead>
              <tr className="eyebrow text-left">
                <th className="pb-1 font-normal">{t("overlay.failures.cause")}</th>
                <th className="pb-1 font-normal">{t("overlay.failures.code")}</th>
                <th className="pb-1 text-right font-normal">{t("overlay.failures.dest")}</th>
              </tr>
            </thead>
            <tbody>
              {FAILURE_CAUSES.map(([key, code]) => (
                // one line per cause; the free-text column truncates, code and destination never wrap.
                <tr key={code} className="border-t border-border whitespace-nowrap">
                  <td className="w-full py-1 text-fg">{t(`overlay.causes.${key}`)}</td>
                  <td className="mono py-1 pr-3 text-fg-muted">{code}</td>
                  <td
                    className={`mono py-1 text-right ${key === "secure" ? "text-danger" : "text-fg-muted"}`}>
                    {t(`overlay.causes.${key}Dest`)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}
