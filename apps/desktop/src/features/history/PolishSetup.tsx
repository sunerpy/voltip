import { polishNeedsSetup, polishService, polishStatus, polishStatusText } from "@voltip/shared";
import { Button, useI18n, useUiState } from "@voltip/ui";
import { polishSetupRoute, useRouter } from "../../app/router";

/** 配置 AI 服务: the 润色与问答模型 page (`polishSetupRoute`), from where something was to be polished and no service can run
 *  it (docs/dictation.md §3.19). */
export function PolishSetupButton({ testId }: { testId: string }) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { engines } = useUiState();
  return (
    <Button
      size="sm"
      variant="outline"
      className="shrink-0"
      data-testid={testId}
      onClick={() => {
        navigate(polishSetupRoute(polishService(engines)));
      }}>
      {t("polish.configure")}
    </Button>
  );
}

/** Why a take recognised now would not be polished although the polish is on, in one line; nothing
 *  while it would be, or while the user has it off. */
export function usePolishGap(): string | undefined {
  const i18n = useI18n();
  const status = polishStatus(useUiState());
  return polishNeedsSetup(status) ? polishStatusText(status, i18n).detail : undefined;
}
