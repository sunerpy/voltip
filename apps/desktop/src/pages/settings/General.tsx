import {
  LOCALE_SETTINGS,
  type LocaleSetting,
  type TFunction,
  type UpdateStatus,
  formatDateTime,
  localeLabel,
} from "@voltip/shared";
import {
  Button,
  LampText,
  Segmented,
  SettingsPane,
  SettingsPart,
  SettingsRows,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";
import { DisplayPart, RestoreAppearance, ThemeRows } from "./Appearance";
import { StartupRows, QuitAction } from "./StartupRows";
import { OverlayPart } from "./OverlayPart";

/** `12582912 / 48000000` → `26%`; without a total, the received megabytes. */
export function downloadProgress(received: number, total: number | undefined): string {
  if (total !== undefined && total > 0) return `${Math.round((received / total) * 100)}%`;
  return `${(received / 1_048_576).toFixed(1)} MB`;
}

/** One line for the updater's state (`state.update`), shown by 关于与更新 and the update dialog. */
export function updateStatusLine(
  update: UpdateStatus,
  t: TFunction,
  formatAt: (unixSecs: number) => string,
): { text: string; tone: "ok" | "danger" | "accent" | "idle" | "warn" } {
  switch (update.state) {
    case "idle":
      return { text: t("settings.general.update.idle"), tone: "idle" };
    case "checking":
      return { text: t("settings.general.update.checking"), tone: "accent" };
    case "up_to_date":
      return {
        text: t("settings.general.update.up_to_date", {
          version: update.version,
          at: formatAt(update.checked_at),
        }),
        tone: "ok",
      };
    case "available":
      return {
        text: t("settings.general.update.available", {
          version: update.version,
          current: update.current,
        }),
        tone: "accent",
      };
    case "downloading":
      return {
        text: t("settings.general.update.downloading", {
          version: update.version,
          progress: downloadProgress(update.received, update.total),
        }),
        tone: "accent",
      };
    case "ready":
      return { text: t("settings.general.update.ready", { version: update.version }), tone: "ok" };
    case "installing":
      return {
        text: t("settings.general.update.installing", { version: update.version }),
        tone: "accent",
      };
    case "failed":
      return {
        text: t("settings.general.update.failed", { message: update.message }),
        tone: "danger",
      };
    case "store":
      return {
        text: t("settings.general.update.store", { version: update.version }),
        tone: "idle",
      };
    case "disabled":
      return { text: t("settings.general.update.disabled"), tone: "idle" };
  }
}

/** The updater's status line plus the one action its state allows (check / update / restart). */
export function UpdateControls() {
  const { backend } = useBackend();
  const shell = useShell();
  const { t, locale } = useI18n();
  const { update } = useUiState();
  const line = updateStatusLine(update, t, (secs) =>
    formatDateTime(locale, secs * 1000, { dateStyle: "medium", timeStyle: "short" }),
  );
  const busy =
    update.state === "checking" || update.state === "downloading" || update.state === "installing";
  const disabled = update.state === "disabled";
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="update-controls">
      <LampText
        tone={line.tone}
        size="sm"
        pulse={update.state === "checking" || update.state === "downloading"}>
        <span data-testid="update-status">{line.text}</span>
      </LampText>
      {(update.state === "available" || update.state === "downloading") && (
        <Button
          size="sm"
          variant="primary"
          icon="download"
          onClick={() => {
            shell.setUpdateOpen(true);
          }}>
          {t("settings.general.viewUpdate")}
        </Button>
      )}
      {update.state === "ready" && (
        <Button
          size="sm"
          variant="primary"
          icon="refresh"
          onClick={() => {
            void backend.invoke("update_install");
          }}>
          {t("settings.general.restartInstall")}
        </Button>
      )}
      {update.state !== "available" &&
        update.state !== "downloading" &&
        update.state !== "ready" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || disabled}
            loading={update.state === "checking"}
            onClick={() => {
              void backend.invoke("update_check");
            }}>
            {update.state === "checking"
              ? t("settings.general.checking")
              : t("settings.general.checkUpdate")}
          </Button>
        )}
    </div>
  );
}

/** 设置 › 通用与外观 (docs/frontend.md §4), where the settings open: the interface language
 *  (`settings_set_locale`, shared by every window) and the theme, how large and how dense the
 *  interface is, where the pill shows, the setup guide (it opens by itself on a new install alone),
 *  and the way back to the default look. */
export function General() {
  const { backend } = useBackend();
  const { navigate } = useRouter();
  const { t } = useI18n();
  const { settings, identity } = useUiState();
  const startup = identity?.platform === "windows" || identity?.platform === "linux";
  return (
    <SettingsPane data-testid="general-pane">
      <SettingsPart id="interface" title={t("settings.part.interface")}>
        <SettingsRows>
          <StatusRow
            icon="globe"
            label={t("settings.general.language")}
            help={t("settings.general.languageHelp")}
            anchor="locale">
            <div data-endonyms="" className="flex max-w-full">
              <Segmented
                label={t("settings.general.language")}
                value={settings.locale}
                onChange={(locale: LocaleSetting) => {
                  void backend.invoke("settings_set_locale", { locale });
                }}
                options={LOCALE_SETTINGS.map((value) => ({ value, label: localeLabel(value, t) }))}
                className="h-auto! max-w-full flex-wrap gap-y-0.5 [&>button]:h-auto [&>button]:max-w-full [&>button]:min-h-[calc(1.75rem-2px)] [&>button]:grow [&>button]:wrap-anywhere [&>button]:whitespace-normal"
              />
            </div>
          </StatusRow>
        </SettingsRows>
        <ThemeRows />
      </SettingsPart>
      <DisplayPart />
      <OverlayPart />
      {startup && (
        <SettingsPart id="startup" title={t("settings.part.startup")} aside={<QuitAction />}>
          <StartupRows />
        </SettingsPart>
      )}
      <SettingsPart id="start" title={t("settings.part.start")}>
        <SettingsRows>
          <StatusRow
            icon="play"
            label={t("settings.general.guide")}
            help={t("settings.general.guideHelp")}
            anchor="guide">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                navigate({ name: "onboarding", step: 1 });
              }}>
              {t("settings.general.guideRun")}
            </Button>
          </StatusRow>
        </SettingsRows>
        <RestoreAppearance />
      </SettingsPart>
    </SettingsPane>
  );
}
