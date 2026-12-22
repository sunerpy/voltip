import { polishNeedsSetup, polishStatus, polishStatusText } from "@voltip/shared";
import { Button, useI18n, useUiState } from "@voltip/ui";
import { AI_ROUTE, useRouter } from "../../app/router";

/** 配置 AI 服务: the AI 模型 page, from where something was to be polished and no service can run
 *  it (docs/dictation.md §3.19). */
export function PolishSetupButton({ testId }: { testId: string }) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  return (
    <Button
      size="sm"
      variant="outline"
      className="shrink-0"
      data-testid={testId}
      onClick={() => {
        navigate(AI_ROUTE);
      }}>
      {t("polish.configure")}
    </Button>
  );
}

/** Why a take recognised now would not be polished although the polish is on, in one line; nothing
 *  while it would be, or while the user has it off. */
export function usePolishGap(): string | undefined {
  const { t } = useI18n();
  const { engines } = useUiState();
  const status = polishStatus(engines);
  return polishNeedsSetup(status) ? polishStatusText(status, t).detail : undefined;
}
