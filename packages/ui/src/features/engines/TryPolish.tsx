import { useUiState } from "../../backend/BackendProvider";
import { Button } from "../../components/Button";
import { cx } from "../../cx";
import { useI18n } from "../../i18n/I18nProvider";
import { usePresetTrial } from "../presets/usePresetTrial";

/** 试润色 (docs/dictation.md §3.19): one fixed sentence through the user's own AI service and the
 *  preset in use, before and after side by side: what a service just chosen makes of a take. It runs
 *  only on a press and says whose quota it takes; none of the user's own text goes with it. Not
 *  shown without a service that is ready, nor for the built-in one. */
export function TryPolish({ className }: { className?: string }) {
  const { engines } = useUiState();
  const provider = engines.llm_provider;
  if (!engines.refine_ready || provider === undefined || provider === "builtin") return null;
  // Another service or model starts over: the result shown is the one it was asked for.
  return <Trial key={`${provider}:${engines.refine_model}`} className={className} />;
}

function Trial({ className }: { className: string | undefined }) {
  const { t } = useI18n();
  const { engines, settings } = useUiState();
  const trial = usePresetTrial();
  const { outcome } = trial;
  const sample = t("engines.tryPolish.sample");
  const provider = engines.llm_provider ?? "custom";
  const row = engines.providers.find((p) => p.id === provider);
  return (
    <div className={cx("flex flex-col gap-3 py-3", className)} data-testid="try-polish">
      <div className="flex items-center justify-between gap-4">
        <p className="min-w-0 flex-1 text-aux leading-normal text-fg-muted">
          {row?.on_device === true
            ? t("engines.tryPolish.helpLocal")
            : t("engines.tryPolish.help", { provider: t(`engines.provider.${provider}`) })}
        </p>
        <Button
          size="sm"
          variant="outline"
          loading={trial.pending}
          onClick={() => {
            trial.run({ preset: settings.engines.refine_preset }, sample);
          }}>
          {trial.pending ? t("engines.tryPolish.running") : t("engines.tryPolish.run")}
        </Button>
      </div>
      {outcome?.status === "ok" && (
        <dl
          className="grid grid-cols-1 gap-3 rounded-inner bg-inset px-3 py-2.5 text-body leading-normal sm:grid-cols-2"
          role="status"
          data-testid="try-polish-result">
          <Side label={t("engines.tryPolish.before")} text={sample} />
          <Side label={t("engines.tryPolish.after")} text={outcome.text} />
        </dl>
      )}
      {outcome?.status === "failed" && (
        <p
          className="text-aux leading-normal text-danger"
          role="alert"
          data-testid="try-polish-error">
          {t("engines.tryPolish.failed", { reason: outcome.reason })}
        </p>
      )}
    </div>
  );
}

function Side({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-fg-subtle">{label}</dt>
      <dd className="break-words whitespace-pre-wrap text-fg">{text}</dd>
    </div>
  );
}
