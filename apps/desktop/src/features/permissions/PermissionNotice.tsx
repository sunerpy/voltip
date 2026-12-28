import { type Permission, silentKeys } from "@voltip/shared";
import { Banner, Button, useI18n, useUiState } from "@voltip/ui";
import { useRouter } from "../../app/router";

/** Home's notice for a permission a take waits for (docs/dictation.md §15.1, `usePermissionGate`):
 *  the setup guide opens by itself on a new install alone, so a grant that is missing later, or was
 *  left for later there, surfaces here. */
export function PermissionNotice({
  permission,
  onRequest,
}: {
  permission: Permission;
  onRequest: () => void;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  // The lone key waits for the same permission as the paste.
  const key = silentKeys(useUiState(), t).lone?.join(" + ");
  return (
    <Banner
      tone="warn"
      marker="bar"
      title={t("home.permission.title")}
      actions={
        <>
          <Button size="sm" variant="primary" onClick={onRequest}>
            {t("home.permission.request")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              navigate({ name: "onboarding", step: 1 });
            }}>
            {t("home.permission.guide")}
          </Button>
        </>
      }>
      <span data-testid="permission-notice">
        {permission === "accessibility" && key !== undefined
          ? t("home.permission.accessibilityKey", { key })
          : t(`home.permission.${permission}`)}
      </span>
    </Banner>
  );
}
