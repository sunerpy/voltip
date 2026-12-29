import {
  activeDictionary,
  type ExportFormat,
  type HistoryEntry,
  SEGMENT_TEXTS,
  type SegmentText,
  hasPolishedSegments,
  presetLabel,
  stem,
  listedPresets,
} from "@voltip/shared";
import {
  Button,
  Progress,
  Select,
  exportName,
  type useHistoryProcess,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useState } from "react";
import { useShell } from "../../app/shell-context";
import { PolishSetupButton } from "./PolishSetup";

// Moved to `@voltip/ui` (packages/ui/src/features/history/useHistoryProcess.ts), shared with the
// phone's history.
export { type ProcessView, exportName, isLongEntry, useHistoryProcess } from "@voltip/ui";

/** 用润色预设处理 and the two exports of a long entry (docs/dictation.md §22). An imported file's
 *  exports take its name, and its subtitles carry the polished text or what was recognised (§31). */
export function LongEntryTools({
  entry,
  process,
}: {
  entry: HistoryEntry;
  process: ReturnType<typeof useHistoryProcess>;
}) {
  const shell = useShell();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const { settings, presets, engines } = state;
  const [preset, setPreset] = useState<string>(settings.engines.refine_preset);
  const [subtitles, setSubtitles] = useState<SegmentText>("refined");
  const polished = hasPolishedSegments(entry);
  const view = process.view;
  const processed = view.state === "done" ? view.processed : entry.processed;
  const running = view.state === "running";
  const hasSegments = (entry.segments ?? []).some((s) => s.text.trim().length > 0);
  const options = [
    ...listedPresets(settings.engines.refine_preset, preset).map((id) => ({
      value: id,
      label: presetLabel(id, presets, locale),
    })),
    ...presets.map((p) => ({ value: p.id, label: p.name })),
  ];
  const save = async (format: ExportFormat) => {
    const name = entry.file === undefined ? exportName(entry.at_ms) : stem(entry.file.name);
    // Only an entry with polished segments has the choice; the core's default is the same.
    const text = format === "srt" && polished ? subtitles : undefined;
    const outcome = await backend.historyExport(entry.id, format, name, text);
    // `shared` is the phone's answer.
    if (outcome.kind === "cancelled" || outcome.kind === "shared") return;
    shell.toast(
      outcome.kind === "saved"
        ? { message: t("history.long.saved", { path: outcome.path }), duration: 4000 }
        : {
            message: t(`history.long.exportFailed.${outcome.code}`, { detail: outcome.detail }),
            duration: 4000,
            tone: "danger",
          },
    );
  };
  return (
    <div
      className="flex flex-col gap-3 rounded-inner hairline p-3"
      data-testid="history-long-tools">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body font-medium text-fg">{t("history.long.title")}</span>
        <Select
          aria-label={t("history.long.preset")}
          size="sm"
          value={preset}
          options={options}
          disabled={running}
          data-testid="history-long-preset"
          onChange={setPreset}
        />
        {running ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="history-long-cancel"
            onClick={process.cancel}>
            {t("common.cancel")}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            data-testid="history-long-start"
            onClick={() => {
              process.start(preset);
            }}>
            {processed === undefined ? t("history.long.start") : t("history.long.again")}
          </Button>
        )}
      </div>
      {state.dictionary_profiles && !running && (
        <p className="text-aux text-fg-muted wrap-anywhere">
          {t("dictionary.profiles.process", { name: activeDictionary(state, t) })}
        </p>
      )}
      {running && (
        <div className="flex items-center gap-3" data-testid="history-long-progress">
          <Progress
            value={view.total === 0 ? 0 : view.done / view.total}
            indeterminate={view.total === 0}
            size={2}
            className="w-[160px]"
          />
          <span className="tabular-nums text-caption text-fg-muted">
            {t("history.long.running", { done: view.done, total: view.total })}
          </span>
        </div>
      )}
      {view.state === "failed" && (
        <p className="text-aux text-danger" data-testid="history-long-failed">
          {t("history.long.failed", { reason: view.reason })}
        </p>
      )}
      {view.state === "cancelled" && (
        <p className="text-aux text-fg-muted" data-testid="history-long-cancelled">
          {t("history.long.cancelled")}
        </p>
      )}
      {!engines.refine_ready && (
        // docs/dictation.md §3.19: every preset is an AI service's work, whether the takes are
        // polished or not.
        <div
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-control bg-warning-soft px-3 py-2 text-aux leading-normal text-warning"
          data-testid="history-long-setup">
          <span className="min-w-0 flex-1">{t("history.long.needsService")}</span>
          <PolishSetupButton testId="history-long-configure" />
        </div>
      )}
      <p className="text-caption leading-normal text-fg-subtle">
        {t("history.long.note")}
        {engines.llm_provider === "builtin" && ` ${t("history.long.builtinNote")}`}
      </p>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {polished && (
          <Select
            aria-label={t("history.imports.subtitles.label")}
            size="sm"
            value={subtitles}
            options={SEGMENT_TEXTS.map((value) => ({
              value,
              label: t(`history.imports.subtitles.${value}`),
            }))}
            data-testid="history-export-subtitles"
            onChange={setSubtitles}
          />
        )}
        <Button
          size="sm"
          icon="download"
          disabled={!hasSegments}
          title={hasSegments ? undefined : t("history.long.exportFailed.empty")}
          data-testid="history-export-srt"
          onClick={() => {
            void save("srt");
          }}>
          {t("history.long.exportSrt")}
        </Button>
        <Button
          size="sm"
          icon="download"
          data-testid="history-export-txt"
          onClick={() => {
            void save("txt");
          }}>
          {t("history.long.exportTxt")}
        </Button>
        {processed !== undefined && (
          <span className="text-caption text-fg-muted" data-testid="history-export-txt-note">
            {t("history.long.txtUsesProcessed")}
          </span>
        )}
      </div>
    </div>
  );
}
