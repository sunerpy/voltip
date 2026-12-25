import { type PresetId, formatMs, sampleProblem } from "@voltip/shared";
import { useState } from "react";
import { useUiState } from "../../backend/BackendProvider";
import { Button } from "../../components/Button";
import { Textarea } from "../../components/Input";
import { useI18n } from "../../i18n/I18nProvider";
import { usePresetTrial } from "./usePresetTrial";

export interface PresetTrialFormProps {
  /** What runs: a saved preset, or an instruction being edited. */
  source: { preset: PresetId } | { prompt: string };
  /** The instruction cannot run as it is (the core would refuse it). */
  blocked?: boolean;
  "data-testid"?: string;
}

/** 试运行: a sample text through the current clean-up (`presets_try`, docs/dictation.md §21.4);
 *  nothing is saved, pasted or copied. In the preset editor with the instruction being edited, on
 *  the AI 润色 page with the preset in use. */
export function PresetTrialForm({ source, blocked = false, ...rest }: PresetTrialFormProps) {
  const { t } = useI18n();
  const ready = useUiState().engines.refine_ready;
  // The sample follows the interface's language until it is edited.
  const [edited, setSample] = useState<string>();
  const sample = edited ?? t("presets.editor.trial.sampleText");
  const trial = usePresetTrial();
  // Another preset's answer says nothing about this one.
  const preset = "preset" in source ? source.preset : undefined;
  const [ran, setRan] = useState(preset);
  const outcome = ran === preset ? trial.outcome : undefined;
  const sampleIssue = sampleProblem(sample, t);
  const canTry = ready && !trial.pending && !blocked && sampleIssue === undefined;
  return (
    <section
      className="flex flex-col gap-2 rounded-inner bg-inset p-3"
      aria-label={t("presets.editor.trial.title")}
      data-testid={rest["data-testid"]}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-body font-medium text-fg">{t("presets.editor.trial.title")}</span>
        <Button
          size="sm"
          variant="outline"
          icon="play"
          disabled={!canTry}
          loading={trial.pending}
          onClick={() => {
            setRan(preset);
            trial.run(source, sample.trim());
          }}>
          {trial.pending ? t("presets.editor.trial.running") : t("presets.editor.trial.run")}
        </Button>
      </div>
      <p className="text-aux text-fg-muted">
        {ready ? t("presets.editor.trial.help") : t("presets.editor.trial.unavailable")}
      </p>
      <Textarea
        label={t("presets.editor.trial.sample")}
        rows={3}
        value={sample}
        onChange={(e) => {
          setSample(e.target.value);
          trial.reset();
        }}
      />
      {sampleIssue !== undefined && sample.trim().length > 0 && (
        <span className="text-aux text-danger">{sampleIssue}</span>
      )}
      {outcome?.status === "ok" && (
        <div className="flex flex-col gap-1" data-testid="preset-trial-result">
          <span className="tabular-nums text-caption text-fg-subtle">
            {t("presets.editor.trial.result", {
              model: outcome.model,
              time: formatMs(outcome.latency_ms),
            })}
          </span>
          <div
            className="rounded-control bg-surface p-3 text-body leading-normal whitespace-pre-wrap text-fg hairline"
            data-user-text>
            {outcome.text}
          </div>
        </div>
      )}
      {outcome?.status === "failed" && (
        <p className="text-aux text-danger" role="alert" data-testid="preset-trial-error">
          {t("presets.editor.trial.failed", { reason: outcome.reason })}
        </p>
      )}
    </section>
  );
}
