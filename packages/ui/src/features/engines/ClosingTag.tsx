import { type ProviderId, builtinClosingTag } from "@voltip/shared";
import { useUiState } from "../../backend/BackendProvider";
import { Badge } from "../../components/Badge";
import { useI18n } from "../../i18n/I18nProvider";

/** When the built-in AI polish closes (docs/dictation.md §3.19), beside its name wherever it is
 *  shown: 「1 月 15 日关闭」, 「即将停止」 once the day has come. Nothing for another service, and
 *  nothing while no closing is known. */
export function ClosingTag({
  provider,
  className,
}: {
  /** The service named beside it. */
  provider: ProviderId | undefined;
  className?: string;
}) {
  const i18n = useI18n();
  const tag = builtinClosingTag(useUiState().refine_closing, provider, i18n);
  if (tag === undefined) return null;
  return (
    <span data-testid="closing-tag" className="inline-flex shrink-0">
      <Badge tone="warn" {...(className === undefined ? {} : { className })}>
        {tag}
      </Badge>
    </span>
  );
}
