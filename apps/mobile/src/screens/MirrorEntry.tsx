import {
  MAX_PASTE_TEXT_CHARS,
  type MirrorEntry as Entry,
  dayLabel,
  errorText,
  formatCount,
  formatDuration,
  historyTextLabels,
  isBuiltinPreset,
  outcomeLabel,
  outputLanguageName,
  presetRefLabel,
  replacedSelection,
  sceneLabel,
  shortClockLabel,
  takeKindLabel,
  textChars,
  llmWork,
  refineModelText,
  wasSpoken,
} from "@voltip/shared";
import {
  Button,
  Card,
  EmptyState,
  Segmented,
  useBackend,
  useI18n,
  useNow,
  useUiState,
} from "@voltip/ui";
import { useEffect, useState } from "react";
import { Fact, Facts, PAGE, TOUCH } from "../app/phone-ui";
import { useMobileShell } from "../app/shell";
import { EntryHeader, EntryText } from "./HistoryEntry";

type View = "polished" | "raw" | "processed";

/** `desktop/id`, as the 记录 tab opens this screen. */
export function mirrorEntryParam(desktop: string, id: string): string {
  return `${desktop}/${id}`;
}

function parseParam(param: string | undefined): { desktop: string; id: string } {
  const [desktop = "", id = ""] = (param ?? "").split("/");
  return { desktop, id };
}

/** The entry `id` of the copy of `desktop` (`mirror_history_entry`), asked again whenever the copy
 *  changes: `undefined` until the answer, `null` once it is gone. */
function useMirrorEntry(desktop: string, id: string): Entry | null | undefined {
  const { backend } = useBackend();
  const copy = useUiState().mirrors.find((m) => m.desktop === desktop);
  const revision = `${copy?.state}:${copy?.entries}:${copy?.synced_at_ms}`;
  const [answer, setAnswer] = useState<{ key: string; entry: Entry | null } | undefined>(undefined);
  const key = `${desktop}/${id}`;
  useEffect(() => {
    let live = true;
    backend.mirrorHistoryEntry(desktop, id).then(
      (entry) => {
        if (live) setAnswer({ key, entry });
      },
      () => {
        if (live) setAnswer({ key, entry: null });
      },
    );
    return () => {
      live = false;
    };
    // The copy changed (a batch arrived, the computer deleted it): ask again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [backend, desktop, id, key, revision]);
  return answer?.key === key ? answer.entry : undefined;
}

/** One entry of a computer's history on the phone (docs/dictation.md §20.8; user decision
 *  2026-10-02): read-only — the text as polished, as recognised and as processed, when and how it
 *  was made and where it came from; copy and share, which a text over `MAX_PASTE_TEXT_CHARS` cannot
 *  take whole. An entry that arrived shortened says so. */
export function MirrorEntry() {
  const shell = useMobileShell();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  // Milliseconds for `dayLabel` (`useNow` is Unix seconds).
  const now = useNow() * 1000;
  const { desktop, id } = parseParam(shell.param);
  const found = useMirrorEntry(desktop, id);
  const [view, setView] = useState<View>("polished");

  if (found === undefined) return null;
  if (found === null)
    return (
      <div className={PAGE}>
        <Card padding="none">
          <EmptyState compact title={t("history.long.exportFailed.gone")}>
            {t("mobile.entry.goneBody")}
          </EmptyState>
        </Card>
      </div>
    );

  const { entry, shortened } = found;
  const processed = entry.processed;
  const shown: View = view === "processed" && processed === undefined ? "polished" : view;
  const text =
    shown === "raw" ? entry.raw_text : shown === "processed" ? (processed?.text ?? "") : entry.text;
  const tooLong = textChars(text) > MAX_PASTE_TEXT_CHARS;
  const outcome = outcomeLabel(entry.outcome, locale);
  const fail = (e: unknown) => {
    shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
  };
  const copy = () => {
    void backend.pasteText(text).then(
      (answer) => {
        if (answer.kind === "failed") shell.toast(t("mobile.recent.copyFailed"), "danger");
        else shell.toast(t("history.detail.copied", { n: textChars(text) }));
      },
      () => {
        shell.toast(t("mobile.recent.copyFailed"), "danger");
      },
    );
  };
  // docs/dictation.md §39: a question and its answer, a translation and its original.
  const labels = historyTextLabels(entry, locale);
  const spoken = wasSpoken(entry);
  const views: { value: View; label: string }[] = [
    {
      value: "polished",
      label: entry.kind === "dictation" ? t("history.view.polished") : labels.text,
    },
    { value: "raw", label: labels.raw },
    ...(processed === undefined
      ? []
      : [{ value: "processed" as const, label: t("history.view.processed") }]),
  ];

  return (
    <div className={PAGE} data-testid="phone-mirror-entry">
      <EntryHeader
        when={`${dayLabel(entry.at_ms, now, locale)} ${shortClockLabel(entry.at_ms)}`}
        outcome={outcome}
      />
      {(entry.refined || processed !== undefined) && (
        <Segmented
          label={t("history.view.label")}
          value={shown}
          onChange={setView}
          options={views}
          className="h-11 w-full [&>button]:flex-1"
        />
      )}
      {shown === "processed" && processed !== undefined && (
        <p className="px-1 text-aux leading-normal text-fg-muted" data-user-text>
          {t("history.view.processedBy", { preset: processed.preset.name })}
        </p>
      )}
      {shortened && (
        <p
          role="note"
          className="rounded-control bg-inset px-3 py-2 text-aux leading-normal text-fg-muted"
          data-testid="phone-mirror-entry-shortened">
          {t("mirror.shortened")}
        </p>
      )}
      <EntryText text={text} testId="phone-mirror-entry-text" />
      {entry.kind === "translate" && !entry.refined && (
        // docs/dictation.md §39.2: the text is what was recognised.
        <p className="px-1 text-aux leading-normal text-fg-muted">
          {t("history.refineNote.translation")}
        </p>
      )}
      {replacedSelection(entry) && (
        <p className="px-1 text-aux leading-normal text-fg-muted">{t("history.ask.replaced")}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button icon="copy" className={TOUCH} disabled={tooLong} onClick={copy}>
          {t("mobile.recent.copy")}
        </Button>
        <Button
          icon="share"
          className={TOUCH}
          disabled={tooLong}
          onClick={() => {
            backend.invoke("phone_share_text", { text }).catch(fail);
          }}>
          {t("mobile.recent.share")}
        </Button>
      </div>
      {tooLong && (
        <p
          className="px-1 text-aux leading-normal text-fg-muted"
          data-testid="phone-mirror-entry-too-long">
          {t("mirror.tooLong")}
        </p>
      )}
      <p className="px-1 text-aux leading-normal text-fg-subtle">{t("mirror.readOnly")}</p>
      <Facts>
        {entry.kind !== "dictation" && (
          <Fact label={t("history.detail.kind")}>
            <span data-testid="phone-mirror-entry-kind" data-kind={entry.kind}>
              {takeKindLabel(entry.kind, locale)}
            </span>
          </Fact>
        )}
        {entry.origin !== undefined && (
          <Fact label={t("history.detail.origin")}>
            <span data-user-text data-origin={entry.origin.kind}>
              {t(`history.origin.${entry.origin.kind}`, { device: entry.origin.device })}
            </span>
          </Fact>
        )}
        {spoken && (
          <Fact label={t("history.detail.duration")}>
            {formatDuration(entry.duration_ms, locale)}
          </Fact>
        )}
        <Fact label={t("history.detail.chars")}>
          <span className="mono">{textChars(entry.text)}</span>
        </Fact>
        {spoken && (
          <Fact label={t("history.detail.asrModel")}>
            <span className="mono">{entry.asr_model}</span>
          </Fact>
        )}
        <Fact label={t(`history.llm.${llmWork(entry.kind)}.model`)}>
          {entry.refine_model === undefined ? (
            refineModelText(entry, locale)
          ) : (
            <span className="mono">{entry.refine_model}</span>
          )}
        </Fact>
        {entry.preset !== undefined && (
          <Fact label={t("history.detail.preset")}>
            <span {...(isBuiltinPreset(entry.preset.id) ? {} : { "data-user-text": "" })}>
              {presetRefLabel(entry.preset, locale)}
            </span>
          </Fact>
        )}
        {/* docs/dictation.md §21.7: the polish wrote the take in this language. */}
        {entry.output_language !== undefined && (
          <Fact label={t("history.detail.outputLanguage")}>
            <span data-endonyms="">{outputLanguageName(entry.output_language, t)}</span>
          </Fact>
        )}
        {entry.app !== undefined && (
          <Fact label={t("history.context.app")}>
            <span data-user-text>{entry.app.name}</span>
          </Fact>
        )}
        {entry.scene !== undefined && (
          <Fact label={t("history.context.scene")}>
            <span data-user-text>{sceneLabel(entry.scene, locale)}</span>
          </Fact>
        )}
        <Fact label={t("mobile.entry.time")}>
          {t("history.timing.total", { n: formatCount(entry.asr_ms + (entry.refine_ms ?? 0)) })}
        </Fact>
      </Facts>
    </div>
  );
}
