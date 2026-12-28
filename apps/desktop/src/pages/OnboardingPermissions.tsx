import {
  PERMISSIONS,
  PERMISSION_POLL_MAX_ERRORS,
  type Permission,
  type PermissionState,
  type Platform,
  nothingToGrant,
  onboardingGate,
  platformLabel,
} from "@voltip/shared";
import {
  Badge,
  Banner,
  Button,
  Card,
  Icon,
  IconButton,
  type IconName,
  cx,
  useI18n,
} from "@voltip/ui";
import { copyWithToast, useShell } from "../app/shell-context";
import type { PermissionsPoll } from "../features/permissions/usePermissions";

/** The bundle identifier of `src-tauri/tauri.conf.json` (a test keeps them equal). */
export const MACOS_BUNDLE_ID = "dev.voltip.desktop";
/** Forget this app's Accessibility grant so macOS asks again (the remedy for a grant that does not
 *  stick after an upgrade from an ad-hoc signed build, or a re-install). */
export const MACOS_TCC_RESET = `tccutil reset Accessibility ${MACOS_BUNDLE_ID}`;
/** The same for the microphone grant (the update from an ad-hoc signed build loses both). */
export const MACOS_TCC_RESET_MICROPHONE = `tccutil reset Microphone ${MACOS_BUNDLE_ID}`;

const ICONS: Readonly<Record<Permission, { icon: IconName; tile: string }>> = {
  microphone: { icon: "mic", tile: "bg-fn-talk-soft text-fn-talk-icon" },
  accessibility: { icon: "text", tile: "bg-accent-soft text-accent-text" },
};

function tone(state: PermissionState): "ok" | "danger" | "neutral" {
  if (state === "granted") return "ok";
  return state === "denied" ? "danger" : "neutral";
}

/** What the permissions come to: `later` is a microphone the system only asks about at the first
 *  recording, which holds nothing up. */
type Summary = "reading" | "ready" | "later" | "waiting";
const SUMMARY: Readonly<Record<Summary, { icon: IconName; tile: string }>> = {
  reading: { icon: "clock", tile: "bg-accent-soft text-accent-text" },
  ready: { icon: "check", tile: "bg-ok-soft text-ok-text" },
  later: { icon: "check", tile: "bg-ok-soft text-ok-text" },
  waiting: { icon: "lock", tile: "bg-warning-soft text-warning" },
};

/** Step 1: only what this system asks for, each permission with what the system says about it and
 *  the button that asks for it; what they come to; and on macOS the way out when a grant does not
 *  take. */
export function OnboardingPermissions({
  permissions,
  platform,
}: {
  permissions: PermissionsPoll;
  platform: Platform | undefined;
}) {
  const { t, locale } = useI18n();
  const { report } = permissions;
  const gate = report === undefined ? [] : onboardingGate(report);
  // A permission this system does not have is no row, before its report too.
  const rows = PERMISSIONS.filter((id) =>
    report === undefined
      ? id !== "accessibility" || platform === "macos"
      : report[id] !== "not_applicable",
  ).map((id) => ({ id, state: report?.[id] }));
  const toGrant = rows.some((r) => r.state === "denied" || r.state === "not_determined");
  const none = report !== undefined && nothingToGrant(report);
  const summary: Summary =
    report === undefined ? "reading" : gate.length > 0 ? "waiting" : toGrant ? "later" : "ready";
  const { icon, tile } = SUMMARY[summary];
  return (
    <>
      {permissions.stopped && (
        <Banner
          tone="danger"
          marker="bar"
          title={t("onboarding.permission.readErrorTitle")}
          actions={
            <Button size="sm" variant="ghost" onClick={permissions.recheck}>
              {t("onboarding.permission.recheck")}
            </Button>
          }>
          {t("onboarding.permission.readError", {
            message: permissions.error ?? "",
          })}
        </Banner>
      )}
      {rows.length > 0 && (
        <Card level="inner" padding="none">
          <table className="w-full text-left" aria-label={t("onboarding.permission.table")}>
            <thead className="sr-only">
              <tr>
                <th scope="col">{t("onboarding.permission.column.permission")}</th>
                <th scope="col">{t("onboarding.permission.column.status")}</th>
                {toGrant && <th scope="col">{t("onboarding.permission.column.action")}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, state }) => (
                <tr key={id} className="border-b border-line last:border-b-0">
                  <td className="py-4 pr-3 pl-4">
                    <span className="flex items-center gap-3.5">
                      <span
                        aria-hidden
                        className={cx(
                          "flex size-11 shrink-0 items-center justify-center rounded-row",
                          ICONS[id].tile,
                        )}>
                        <Icon name={ICONS[id].icon} size={21} />
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-section font-semibold text-fg">
                          {t(`onboarding.permission.row.${id}.name`)}
                        </span>
                        <span className="text-aux leading-normal whitespace-normal text-fg-muted">
                          {t(`onboarding.permission.row.${id}.purpose`)}
                        </span>
                      </span>
                    </span>
                  </td>
                  {/* As wide as the words in it, whatever the language; the purpose gives way. */}
                  <td className="py-4 pr-4 whitespace-nowrap" style={{ width: "1%" }}>
                    {state === undefined ? (
                      <span className="text-aux text-fg-subtle">
                        {t("onboarding.permission.status.reading")}
                      </span>
                    ) : (
                      state !== "not_applicable" && (
                        <span data-testid={`permission-${id}`} data-state={state}>
                          <Badge tone={tone(state)}>
                            {t(`onboarding.permission.status.${state}`)}
                          </Badge>
                        </span>
                      )
                    )}
                  </td>
                  {toGrant && (
                    <td className="py-4 pr-4 text-right whitespace-nowrap" style={{ width: "1%" }}>
                      {(state === "denied" || state === "not_determined") && (
                        <Button
                          size="sm"
                          variant={gate.includes(id) ? "soft" : "outline"}
                          onClick={() => {
                            void permissions.request(id);
                          }}>
                          {t("onboarding.permission.request")}
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {!(permissions.stopped && report === undefined) && (
        <Card level="inner" padding="none">
          <div
            role="status"
            data-testid="permission-summary"
            data-state={summary}
            className="flex items-center gap-3.5 p-4">
            <span
              aria-hidden
              className={cx(
                "flex size-11 shrink-0 items-center justify-center rounded-full",
                tile,
              )}>
              <Icon name={icon} size={21} strokeWidth={icon === "check" ? 2.4 : undefined} />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-section font-semibold text-fg">
                {t(`onboarding.permission.summary.${summary}`)}
              </span>
              {none ? (
                <span
                  className="text-aux leading-normal text-fg-muted"
                  data-testid="nothing-to-grant">
                  {t("onboarding.permission.nothingToGrant", {
                    platform: platform
                      ? platformLabel(platform, locale)
                      : t("onboarding.platformUnknown"),
                  })}
                </span>
              ) : (
                summary !== "reading" && (
                  <span className="text-aux leading-normal text-fg-muted">
                    {t(`onboarding.permission.summary.${summary}Body`)}
                  </span>
                )
              )}
            </span>
          </div>
        </Card>
      )}
      {!none && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-1">
          <span
            className="text-aux whitespace-nowrap text-fg-subtle tabular-nums"
            data-testid="permission-poll"
            data-stopped={permissions.stopped}>
            {permissions.stopped
              ? t("onboarding.permission.pollStopped", {
                  n: PERMISSION_POLL_MAX_ERRORS,
                })
              : t("onboarding.permission.polling")}
          </span>
          <Button variant="text" size="sm" icon="refresh" onClick={permissions.recheck}>
            {t("onboarding.permission.recheck")}
          </Button>
        </div>
      )}
      {/* A macOS-only remedy: for grants that do not stick (an unsigned or re-installed build). */}
      {platform === "macos" && report !== undefined && <GrantHelp open={toGrant} />}
    </>
  );
}

function GrantHelp({ open }: { open: boolean }) {
  const shell = useShell();
  const { t } = useI18n();
  const commands = [
    [MACOS_TCC_RESET, t("onboarding.permission.copyAccessibilityCommand")],
    [MACOS_TCC_RESET_MICROPHONE, t("onboarding.permission.copyMicrophoneCommand")],
  ] as const;
  return (
    <details
      open={open}
      className="group rounded-inner border border-line bg-inner text-aux leading-normal text-fg-muted">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-inner px-4 py-3 font-medium text-fg [&::-webkit-details-marker]:hidden">
        <Icon name="info" size={16} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1">{t("onboarding.permission.unsignedTitle")}</span>
        <Icon
          name="chevronDown"
          size={14}
          className="shrink-0 text-fg-subtle transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="px-4 pb-3">
        {t("onboarding.permission.unsignedBody")}
        <span className="mt-1.5 flex flex-col gap-1" data-testid="tcc-reset-commands">
          {commands.map(([command, label]) => (
            <span key={command} className="flex items-center gap-2">
              <code className="mono min-w-0 break-words text-fg">{command}</code>
              <IconButton
                icon="copy"
                label={label}
                onClick={() => {
                  void copyWithToast(shell, command, t("onboarding.permission.copiedCommand"));
                }}
              />
            </span>
          ))}
        </span>
      </div>
    </details>
  );
}
