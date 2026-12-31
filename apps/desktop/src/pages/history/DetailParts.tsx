// Parts of the history detail moved out of `History.tsx` unchanged: a voice edit's detail, the
// dictionary corrections and rules that fired, and the timing bar; and the user's correction of a
// take (docs/dictation.md §35).
import {
  type DictionaryEntry,
  type HistoryEntry,
  type LlmWork,
  type TakeTiming,
  type TFunction,
  type VocabularyHit,
  formatCount,
  formatDateTime,
  formatMs,
  shortModel,
  historyTextLabels,
  isAnswer,
  isImported,
  llmWork,
  replacedSelection,
  wasSpoken,
} from "@voltip/shared";
import { useId, useState } from "react";
import {
  Button,
  FunctionIcon,
  FUNCTION_ICONS,
  Icon,
  RichText,
  cx,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { textChars } from "../../features/history/stats";

/** The detail of a voice edit (docs/dictation.md §19.5), of a question (§39.3) and of a selection's
 *  translation (§39.11): what was said as sent to the LLM, or the text selected; the rewrite that
 *  was pasted, the answer or the translation; and the selection an instruction was about behind a
 *  disclosure. A question about no selection, or only answered, keeps none. */
export function EditDetail({ entry }: { entry: HistoryEntry }) {
  const { t, locale } = useI18n();
  const { backend } = useBackend();
  const labels = historyTextLabels(entry, locale);
  const edit = entry.edit;
  // An answer is read here as on the pill's card. A text written for the selection's place shows
  // as it is.
  const answer = isAnswer(entry);
  return (
    <div className="history-edit-text flex flex-col gap-3" data-testid={`history-${entry.kind}`}>
      <div>
        <div className="eyebrow mb-1">{labels.raw}</div>
        <div
          className={cx(
            "rounded-inner bg-inset px-4 py-2 text-body leading-normal text-fg",
            !wasSpoken(entry) && "whitespace-pre-wrap",
          )}
          data-testid="history-edit-instruction"
          data-user-text>
          {edit?.instruction ?? entry.raw_text}
        </div>
      </div>
      <div>
        <div className="eyebrow mb-1">{labels.text}</div>
        <div
          className={cx(
            "min-h-[96px] rounded-inner bg-inset p-4 text-body leading-7 text-fg",
            !answer && "whitespace-pre-wrap",
          )}
          data-testid="entry-text"
          data-user-text>
          {answer ? (
            <RichText
              className="[&_pre]:bg-surface"
              text={entry.text}
              onLink={(url) => {
                void backend.openLink(url).catch(() => undefined);
              }}
            />
          ) : (
            entry.text
          )}
        </div>
      </div>
      {replacedSelection(entry) && (
        <p className="text-aux text-fg-muted" data-testid="history-ask-replaced">
          {t("history.ask.replaced")}
        </p>
      )}
      {edit === undefined ? null : edit.selection ? (
        <details className="hairline rounded-inner px-3 py-2" data-testid="history-edit-selection">
          <summary className="cursor-pointer text-aux text-fg-muted">
            {t("history.edit.selection", { n: textChars(edit.selection) })}
          </summary>
          <div
            className="mt-2 text-body leading-normal whitespace-pre-wrap text-fg-muted"
            data-user-text>
            {edit.selection}
          </div>
        </details>
      ) : (
        <p className="text-aux text-fg-muted">{t("history.edit.selectionOmitted")}</p>
      )}
    </div>
  );
}

/** Which dictionary entries and rules fired in this take, named from the current lists. */
export function VocabularyHits({
  hits,
  dictionary,
  unresolved,
  t,
}: {
  hits: NonNullable<HistoryEntry["vocabulary"]>;
  dictionary: readonly DictionaryEntry[];
  unresolved: boolean;
  t: TFunction;
}) {
  const state = useUiState();
  const named = (
    list: readonly VocabularyHit[],
    name: (id: string) => string | undefined,
    gone: string,
  ) =>
    list
      .map((hit) => t("history.vocabulary.hit", { name: name(hit.id) ?? gone, n: hit.count }))
      .join("、");
  const rows = [
    {
      label: t("history.vocabulary.corrections"),
      list: hits.corrections,
      text: named(
        hits.corrections,
        (id) => dictionary.find((e) => e.id === id)?.term,
        unresolved ? t("dictionary.entry.unresolved") : t("history.vocabulary.deletedEntry"),
      ),
    },
    {
      label: t("history.vocabulary.rules"),
      list: hits.rules,
      text: named(
        hits.rules,
        (id) => state.rules.find((r) => r.id === id)?.name,
        t("history.vocabulary.deletedRule"),
      ),
    },
  ].filter((row) => row.list.length > 0);
  return (
    <div data-testid="history-vocabulary">
      <div className="eyebrow">{t("history.vocabulary.title")}</div>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-aux">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-fg-subtle">{row.label}</dt>
            <dd className="text-fg" data-user-text>
              {row.text}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** One step of a take's timeline: its words, how long it took, its colour in the bar and
 *  beside its words. */
interface TimelineStep {
  key: "open" | "wait" | "record" | "tail" | "asr" | "refine" | "insert";
  ms: number;
  bar: string;
}

/** The steps of a take's timeline in order (docs/dictation.md §30.1): the microphone's opening,
 *  the wait for its first sound, the recording and the extra recording after the release (a take
 *  that recorded), then recognition, the clean-up when it ran and the hand-over. The recording's
 *  steps end where the next begins, never before the previous one ended: they never overlap, and
 *  a device that delivered while it opened counts as open by its first samples. */
export function timelineSteps(timing: TakeTiming): TimelineStep[] {
  const steps: TimelineStep[] = [];
  const add = (key: TimelineStep["key"], ms: number, bar: string) => {
    steps.push({ key, ms: Math.max(0, ms), bar });
  };
  let at = 0;
  const until = (end: number) => {
    const ms = end - at;
    at = Math.max(at, end);
    return ms;
  };
  const { device_open_ms: open, first_audio_ms: audio, released_ms: released } = timing;
  if (open !== undefined)
    add("open", until(audio === undefined ? open : Math.min(open, audio)), "bg-fg-subtle");
  if (open !== undefined && audio !== undefined) add("wait", until(audio), "bg-led-off");
  if (released !== undefined) {
    add("record", until(released), "bg-fn-ok");
    add("tail", until(released + timing.tail_ms), "bg-fn-ok/45");
  }
  add("asr", timing.asr_ms, "bg-fn-talk");
  if (timing.refine_ms !== undefined) add("refine", timing.refine_ms, "bg-fn-polish");
  add("insert", timing.insert_ms, "bg-warning-fill");
  return steps;
}

function Swatch({ color }: { color: string }) {
  return <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", color)} />;
}

const BAR = "mt-2 flex h-3 w-full gap-0.5 overflow-hidden rounded-pill bg-inset";

/** 时间线 (docs/dictation.md §30.1): where a take's time went, from the key press (or a 重新识别's
 *  start) to the result, as a bar and the steps' milliseconds. */
function Timeline({
  timing,
  work,
  answered,
  spoken,
  t,
}: {
  timing: TakeTiming;
  work: LlmWork;
  /** Something was recognised: the other takes have no such step. */
  spoken: boolean;
  /** The answer was shown and written nowhere: there is no writing step. */
  answered: boolean;
  t: TFunction;
}) {
  const steps = timelineSteps(timing).filter(
    (step) => !(answered && step.key === "insert") && (spoken || step.key !== "asr"),
  );
  const span = Math.max(
    timing.done_ms,
    steps.reduce((sum, step) => sum + step.ms, 0),
    1,
  );
  const pct = (n: number) => `${(n / span) * 100}%`;
  return (
    <div data-testid="history-timeline">
      <div className="eyebrow">
        {t(
          timing.released_ms === undefined && spoken
            ? "history.timing.timelineNoCapture"
            : "history.timing.timeline",
        )}
      </div>
      <div className={BAR} role="img" aria-label={t("history.timing.label")}>
        {steps.map((step) => (
          <span key={step.key} className={step.bar} style={{ width: pct(step.ms) }} />
        ))}
      </div>
      <div className="mt-1.5 tabular-nums flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-fg-muted">
        {steps.map((step) => (
          <span key={step.key} className="flex items-center gap-1.5">
            <Swatch color={step.bar} />
            {t(
              step.key === "refine"
                ? `history.llm.${work}.took`
                : `history.timing.step.${step.key}`,
              { n: formatCount(step.ms) },
            )}
          </span>
        ))}
        {timing.first_text_ms !== undefined && (
          <span>{t("history.timing.firstText", { n: formatCount(timing.first_text_ms) })}</span>
        )}
        <span className="ml-auto text-fg">
          {t("history.timing.total", { n: formatCount(timing.done_ms) })}
        </span>
      </div>
    </div>
  );
}

/** In the processing bar, only the timed recognition and AI work count.
 *  Capture, hand-over and preview remain on the complete timeline, if recorded. */
export function TimingBar({ entry, t }: { entry: HistoryEntry; t: TFunction }) {
  const { locale } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const details = useId();
  const spoken = wasSpoken(entry);
  const timing = entry.timing;
  const work = llmWork(entry.kind);
  const asr = spoken ? (timing?.asr_ms ?? entry.asr_ms) : 0;
  const refine = timing?.refine_ms ?? entry.refine_ms ?? 0;
  const total = asr + refine;
  if (total === 0 && timing === undefined) {
    return <p className="history-processing-empty">{t("history.timing.none")}</p>;
  }
  const refining = entry.kind === "edit" ? "edit" : work === "answer" ? "ask" : work;
  const label = t(
    refining === "edit"
      ? "takeKind.edit"
      : refining === "translate"
        ? "takeKind.translate"
        : refining === "ask"
          ? "history.timing.answer"
          : "history.timing.polish",
  );
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  // Round once so that the printed shares agree even at an exact half-tenth.
  const share = total > 0 ? Math.round((asr * 1000) / total) : 0;
  const stages = (
    [
      {
        kind: "talk",
        name: t("history.timing.recognition"),
        model: entry.asr_model,
        ms: asr,
        share,
        description: t("history.timing.asr", { n: formatCount(asr) }),
      },
      {
        kind: refining,
        name: label,
        model: entry.refine_model,
        ms: refine,
        share: 1000 - share,
        description: t(`history.llm.${work}.took`, { n: formatCount(refine) }),
      },
    ] as const
  ).filter((stage) => stage.ms > 0);
  const note =
    !entry.refined && timing === undefined
      ? entry.refine_failure !== undefined
        ? t(`history.llm.${work}.tookFailed`, {
            reason: t(`dictation.refineFailure.${entry.refine_failure}`),
          })
        : t(`history.llm.${work}.tookOff`)
      : undefined;
  return (
    <section className="history-processing" data-testid="history-processing">
      <button
        className="history-disclosure"
        type="button"
        aria-expanded={expanded}
        aria-controls={details}
        onClick={() => setExpanded((open) => !open)}>
        <strong>{t("history.timing.processing")}</strong>
        <span>
          {total > 0
            ? t("history.timing.total", { n: formatCount(total) })
            : t("history.timing.none")}
        </span>
        <Icon name="chevronDown" />
      </button>
      <div id={details} hidden={!expanded}>
        {expanded && (
          <div key={entry.id} className="history-costs">
            {timing === undefined && (
              <p className="sr-only">
                {t(
                  isImported(entry)
                    ? "history.timing.titleImport"
                    : spoken
                      ? "history.timing.title"
                      : "history.timing.titleNoRecording",
                )}
              </p>
            )}
            {total > 0 && (
              <div
                className="history-timebar"
                role="img"
                aria-label={t(timing ? "history.timing.processing" : "history.timing.label")}>
                {stages.map((stage) => (
                  <span
                    key={stage.kind}
                    data-cost={stage.kind}
                    style={{ flexGrow: stage.ms }}
                    title={stage.description + " · " + percent.format(stage.share / 1000)}
                  />
                ))}
              </div>
            )}
            {stages.map((stage) => (
              <div key={stage.kind} className="history-stage" data-stage={stage.kind}>
                <FunctionIcon
                  kind={stage.kind}
                  icon={
                    stage.kind === "talk"
                      ? "wave"
                      : stage.kind === "polish"
                        ? "wand"
                        : FUNCTION_ICONS[stage.kind]
                  }
                  size={28}
                />
                <span>{stage.name}</span>
                <span className="history-model" title={stage.model}>
                  {stage.model ? shortModel(stage.model) : undefined}
                </span>
                <span className="history-share">{percent.format(stage.share / 1000)}</span>
                <span className="history-time">
                  {timing === undefined && <span className="sr-only">{stage.description}</span>}
                  <span aria-hidden={timing === undefined}>{formatMs(stage.ms)}</span>
                </span>
              </div>
            ))}
            {note && <span className="text-aux text-fg-muted">{note}</span>}
            {timing && (
              <Timeline
                timing={timing}
                work={work}
                spoken={spoken}
                answered={entry.outcome.kind === "answered"}
                t={t}
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** What the user corrected the take to in the application it went to (docs/dictation.md §35): the
 *  corrected text, when and how it was read, and 移除, which forgets it (the learning suggestions
 *  then leave its pairs out). The take's own text stays what was inserted. */
export function CorrectedDetail({ entry }: { entry: HistoryEntry }) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const corrected = entry.corrected;
  if (corrected === undefined) return null;
  return (
    <div
      className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-inner hairline px-3 py-2"
      data-testid="history-corrected">
      <div className="min-w-0 flex-1">
        <p className="text-caption text-fg-subtle">{t("learn.history.corrected")}</p>
        <p data-user-text className="whitespace-pre-wrap text-body leading-normal text-fg">
          {corrected.text}
        </p>
        <p className="mt-1 text-caption text-fg-subtle">
          {t(corrected.via === "follow" ? "learn.history.viaFollow" : "learn.history.via", {
            time: formatDateTime(locale, corrected.at_ms, {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })}
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("learn.history.removeLabel")}
        onClick={() => {
          void backend.invoke("history_clear_corrected", { id: entry.id });
        }}>
        {t("learn.history.remove")}
      </Button>
    </div>
  );
}
