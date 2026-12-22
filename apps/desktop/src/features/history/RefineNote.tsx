import { type HistoryEntry, serviceReasonText } from "@voltip/shared";
import { Button, cx, useI18n } from "@voltip/ui";
import { PolishSetupButton } from "./PolishSetup";

/** The kinds of failure whose entry keeps the service's explanation (docs/dictation.md §3.6). */
type RequestFailure = "rate_limited" | "quota" | "failed" | "truncated";

function requestFailure(entry: HistoryEntry): RequestFailure | undefined {
  const failure = entry.refine_failure;
  return failure === "rate_limited" ||
    failure === "quota" ||
    failure === "failed" ||
    failure === "truncated"
    ? failure
    : undefined;
}

/** Under an entry that was to be polished and was not (docs/dictation.md §3.6): one sentence for the
 *  kind of failure and what to do about it, then why, with what the service said (§3.12); an entry
 *  with no AI service set up (§3.19) has no request to explain. Nothing for an entry written before
 *  the reason was kept. With `onRetry` it offers 重新润色 (docs/dictation.md §26): the clean-up
 *  again, kept as the processed text; with `setup`, while no service can run it, 配置 AI 服务. */
export function RefineNote({
  entry,
  onRetry,
  retrying = false,
  setup = false,
}: {
  entry: HistoryEntry;
  onRetry?: () => void;
  retrying?: boolean;
  setup?: boolean;
}) {
  const { t, locale } = useI18n();
  const request = entry.refine_error === undefined ? undefined : requestFailure(entry);
  const failure = entry.refine_failure === "unconfigured" ? entry.refine_failure : request;
  if (failure === undefined) return null;
  return (
    <div
      className={cx(
        "flex flex-wrap gap-x-3 gap-y-2 rounded-6 bg-warning-soft px-3 py-2 text-[12px] leading-5 text-warning",
        request === undefined ? "items-center" : "items-start",
      )}
      data-testid="history-refine-note"
      data-failure={failure}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p>
          {/* §39.2: a translation that failed used nothing in its place. */}
          {t(`history.refineNote.${entry.kind === "translate" ? "translation" : failure}`)}
        </p>
        {request !== undefined && entry.refine_error !== undefined && (
          <p className="break-words text-fg-muted" data-testid="history-refine-detail">
            {t("history.refineNote.reason")}
            <span className="mono" data-user-text>
              {serviceReasonText(entry.refine_error, locale)}
            </span>
          </p>
        )}
      </div>
      {onRetry !== undefined && (
        <Button
          size="sm"
          icon="wand"
          disabled={retrying}
          data-testid="history-refine-retry"
          onClick={onRetry}>
          {retrying ? t("history.refineNote.retrying") : t("history.refineNote.retry")}
        </Button>
      )}
      {setup && <PolishSetupButton testId="history-refine-setup" />}
    </div>
  );
}
