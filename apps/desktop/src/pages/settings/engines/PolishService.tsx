import {
  aiServiceMissing,
  configuredPolishServices,
  polishService,
  polishStatusText,
  refineClosingText,
} from "@voltip/shared";
import {
  Button,
  ClosingTag,
  LampText,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useRouter } from "../../../app/router";

/** What is wrong with the AI service behind the polish, the questions and voice edit, as one row of
 *  its page (docs/dictation.md §3.19): the stopped built-in service, a missing key, with the form
 *  that puts it right; and that the built-in service in use is going to close. Any other service that
 *  runs has no row: it is the card marked 使用中. The polish's switch is the user's own and is not
 *  looked at: voice edit and the presets use the service with the polish off as well. */
export function PolishService() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { navigate } = useRouter();
  const { engines, refine_closing: closing } = useUiState();
  // That 边说边输入 polishes nothing is said beside the switch; a model standing in is said over the
  // cards (`Providers`).
  const missing = aiServiceMissing(engines);
  const ending = !missing && engines.llm_provider === "builtin" ? closing : undefined;
  if (!missing && ending === undefined) return null;
  const status = polishService(engines);
  const text = polishStatusText(status, i18n);
  const closingBody = ending === undefined ? undefined : refineClosingText(ending, i18n).cardBody;
  const provider =
    (missing ? status.provider : undefined) ??
    configuredPolishServices(engines)[0]?.provider ??
    "groq";
  return (
    <StatusRow
      label={t("polish.service")}
      help={
        <span data-testid="polish-service-detail">
          {closingBody === undefined ? (
            text.detail
          ) : (
            <>
              <span className="flex flex-wrap items-center gap-1.5">
                {t("usage.service.llm")}
                <ClosingTag provider="builtin" />
              </span>
              {closingBody}
            </>
          )}
        </span>
      }
      data-testid="polish-service">
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
        {ending === undefined && (
          <LampText tone="warn" size="sm">
            {text.label}
          </LampText>
        )}
        <Button
          size="sm"
          variant="text"
          icon="external"
          onClick={() => {
            backend.guideOpen("groq", locale).catch(() => undefined);
          }}>
          {t("refineRetired.guide")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            navigate({ name: "ai", provider });
          }}>
          {provider === "groq" ? t("refineRetired.configureGroq") : t("polish.configure")}
        </Button>
      </div>
    </StatusRow>
  );
}
