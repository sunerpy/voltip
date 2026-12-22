import {
  configuredPolishServices,
  polishNeedsSetup,
  polishService,
  polishStatusText,
} from "@voltip/shared";
import {
  Button,
  LampText,
  StatusRow,
  TryPolish,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useRouter } from "../../../app/router";

/** The AI service behind the polish and voice edit, as one row of the AI 模型 page
 *  (docs/dictation.md §3.19): which one it is and whether it can run, the reason when it cannot
 *  (the stopped built-in service, a missing key) with the form that puts it right, and 试润色 once
 *  it can. The switch above it is the user's own and is not looked at: voice edit and the presets
 *  use the service with the polish off as well. */
export function PolishService() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { navigate } = useRouter();
  const { engines } = useUiState();
  const status = polishService(engines);
  const text = polishStatusText(status, i18n);
  const setup = polishNeedsSetup(status);
  // That 边说边输入 polishes nothing is said beside the switch; the service itself is fine.
  const ready = status.state === "ready" || status.state === "live_inject";
  const provider = status.provider ?? configuredPolishServices(engines)[0]?.provider ?? "groq";
  return (
    <>
      <StatusRow
        label={t("polish.service")}
        help={
          <span data-testid="polish-service-detail">
            {ready && status.provider !== undefined
              ? t("polish.detail.ready", {
                  provider: t(`engines.provider.${status.provider}`),
                  model: status.model ?? "",
                })
              : text.detail}
          </span>
        }
        data-testid="polish-service">
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
          <LampText tone={ready ? "ok" : "warn"} size="sm">
            {ready ? t("polish.state.ready") : text.label}
          </LampText>
          {setup && (
            <>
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
            </>
          )}
        </div>
      </StatusRow>
      <TryPolish className="border-b border-border" />
    </>
  );
}
