import {
  HISTORY_KEEP_OPTIONS,
  HISTORY_LIMIT,
  HISTORY_MIN_KEEP,
  type ContextSharing,
  errorText,
  formatCount,
  homeSetUp,
  keyStoreLabel,
  syncsToPhones,
} from "@voltip/shared";
import {
  Button,
  LampText,
  Select,
  SettingsAdvanced,
  SettingsPane,
  SettingsPart,
  SettingsRows,
  SettingsSection,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useShell } from "../../app/shell-context";
import { BackupPart } from "./BackupSection";
import { RecordingsPart } from "./RecordingsSection";
import { serviceTarget } from "./engines/helpers";

/** The retention choices the select offers (moved to `@voltip/shared`, shared with the phone). */
export const KEEP_OPTIONS = HISTORY_KEEP_OPTIONS;

/** 设置 › 隐私与数据 (docs/frontend.md §4): the history switch and retention (`settings_set_history`) and
 *  清空历史 (with a confirm); the kept recordings (`RecordingsPart`); what of the app in front goes to
 *  AI polish (`settings_set_context_sharing`, docs/dictation.md §18: the app name, on by default; the
 *  window title, off), with what leaves this computer right now under 更多选项 (from `state.engines`,
 *  the context switches, the phones' sync switches and the user's Home Assistant, §36); and the
 *  backups (`BackupPart`, §4.6, §4.6.1), with where the provider keys live (`state.secret_backend`). */
export function DataPane() {
  const { backend } = useBackend();
  const shell = useShell();
  const { t } = useI18n();
  const state = useUiState();
  const engines = state.engines;
  const history = state.settings.history;
  const sharing = state.settings.context_sharing;
  const audioTarget = serviceTarget(engines.asr_provider, engines.asr_host, t);
  const textTarget =
    engines.refine_enabled && engines.llm_provider !== undefined
      ? serviceTarget(engines.llm_provider, engines.refine_host, t)
      : undefined;
  const textSent = engines.refine_enabled && engines.llm_provider !== undefined;
  // A phone with Sync on gets the history and the settings (docs/dictation.md §20.8).
  const synced = syncsToPhones(state.devices);
  // A Home Assistant set up gets the home takes' commands (docs/dictation.md §36).
  const homeSent = homeSetUp(state);
  const contextParts = [
    ...(sharing.app_name ? [t("settings.brief.privacy.contextApp")] : []),
    ...(sharing.window_title ? [t("settings.brief.privacy.contextTitle")] : []),
  ];
  const keep = Math.min(HISTORY_LIMIT, Math.max(HISTORY_MIN_KEEP, history.keep));
  // The saved retention is always offered, even when it is not one of the presets.
  const keepOptions: number[] = [...KEEP_OPTIONS];
  if (!keepOptions.includes(keep)) {
    keepOptions.push(keep);
    keepOptions.sort((a, b) => a - b);
  }
  const setHistory = (patch: Partial<typeof history>) => {
    void backend.invoke("settings_set_history", { ...history, ...patch });
  };
  const share = (patch: Partial<ContextSharing>) => {
    const next = { ...sharing, ...patch };
    backend
      .invoke("settings_set_context_sharing", {
        appName: next.app_name,
        windowTitle: next.window_title,
      })
      .catch((e: unknown) => {
        shell.toast({
          message: t("app.error", { message: errorText(e) }),
          duration: 5000,
          tone: "danger",
        });
      });
  };
  const clear = () => {
    shell.confirm({
      title: t("settings.brief.privacy.clearConfirmTitle"),
      body: t("settings.brief.privacy.clearConfirmBody", { n: formatCount(state.history_total) }),
      confirmLabel: t("settings.brief.privacy.clearConfirm"),
      tone: "danger",
      onConfirm: () => {
        void backend.invoke("history_clear");
        shell.toast({ message: t("settings.brief.privacy.cleared"), duration: 3000 });
      },
    });
  };

  return (
    <SettingsPane data-testid="data-pane">
      <SettingsPart
        id="history"
        title={t("settings.part.history")}
        aside={
          <span className="tabular-nums text-caption text-fg-muted" data-testid="history-count">
            {t("settings.brief.privacy.historyCount", {
              n: formatCount(state.history_total),
              keep: formatCount(keep),
            })}
          </span>
        }>
        <SettingsRows>
          <StatusRow
            icon="history"
            label={t("settings.brief.privacy.record")}
            help={t("settings.brief.privacy.recordHelp")}
            anchor="history_record">
            <Toggle
              checked={history.enabled}
              ariaLabel={t("settings.brief.privacy.record")}
              onChange={(enabled) => {
                setHistory({ enabled });
              }}
            />
          </StatusRow>
          <StatusRow
            icon="calendar"
            label={t("settings.brief.privacy.keep")}
            help={t("settings.brief.privacy.keepHelp")}
            anchor="history_keep">
            <Select
              aria-label={t("settings.brief.privacy.keep")}
              size="sm"
              value={String(keep)}
              onChange={(value) => {
                setHistory({ keep: Number.parseInt(value, 10) });
              }}
              options={keepOptions.map((n) => ({
                value: String(n),
                label: t("settings.brief.privacy.keepOption", { n: formatCount(n) }),
              }))}
            />
          </StatusRow>
          <StatusRow
            icon="trash"
            label={t("settings.brief.privacy.clear")}
            help={t("settings.brief.privacy.clearHelp")}
            anchor="history_clear">
            <Button
              size="sm"
              variant="outline"
              icon="trash"
              className="text-danger"
              disabled={state.history_total === 0}
              onClick={clear}>
              {t("settings.brief.privacy.clear")}
            </Button>
          </StatusRow>
        </SettingsRows>
      </SettingsPart>

      <RecordingsPart />

      <SettingsPart
        id="context"
        title={t("settings.part.context")}
        description={t("settings.scenes.context.lede")}>
        <SettingsRows>
          <StatusRow
            icon="monitor"
            label={t("settings.scenes.context.appName")}
            help={t("settings.scenes.context.appNameHelp")}
            anchor="context_app">
            <Toggle
              checked={sharing.app_name}
              ariaLabel={t("settings.scenes.context.appName")}
              onChange={(app_name) => {
                share({ app_name });
              }}
            />
          </StatusRow>
          <StatusRow
            icon="text"
            label={t("settings.scenes.context.windowTitle")}
            help={t("settings.scenes.context.windowTitleHelp")}
            anchor="context_title">
            <Toggle
              checked={sharing.window_title}
              ariaLabel={t("settings.scenes.context.windowTitle")}
              onChange={(window_title) => {
                share({ window_title });
              }}
            />
          </StatusRow>
        </SettingsRows>
        <SettingsAdvanced
          label={t("settings.brief.privacy.sentTitle")}
          data-testid="context-advanced">
          <section
            aria-label={t("settings.brief.privacy.sentTitle")}
            data-setting="data_sent"
            data-testid="privacy-sent">
            <SettingsRows>
              <StatusRow
                icon="mic"
                label={t("settings.brief.privacy.audio")}
                help={t("settings.brief.privacy.audioHelp")}>
                <LampText tone={audioTarget === undefined ? "ok" : "idle"} size="sm">
                  <span data-testid="privacy-audio">
                    {audioTarget === undefined
                      ? t("settings.brief.privacy.stays")
                      : t("settings.brief.privacy.sentTo", { target: audioTarget })}
                  </span>
                </LampText>
              </StatusRow>
              <StatusRow
                icon="text"
                label={t("settings.brief.privacy.text")}
                help={t("settings.brief.privacy.textHelp")}>
                <LampText tone={!textSent || textTarget === undefined ? "ok" : "idle"} size="sm">
                  <span data-testid="privacy-text">
                    {!textSent
                      ? t("settings.brief.privacy.notSent")
                      : textTarget === undefined
                        ? t("settings.brief.privacy.stays")
                        : t("settings.brief.privacy.sentTo", { target: textTarget })}
                  </span>
                </LampText>
              </StatusRow>
              <StatusRow
                icon="shield"
                label={t("settings.brief.privacy.context")}
                help={t("settings.brief.privacy.contextHelp")}>
                <span className="text-aux text-fg" data-testid="privacy-context">
                  {!textSent || contextParts.length === 0
                    ? t("settings.brief.privacy.contextNone")
                    : contextParts.join(" · ")}
                </span>
              </StatusRow>
              {/* docs/dictation.md §36: a home take's command goes to the user's own Home Assistant. */}
              <StatusRow
                icon="home"
                label={t("settings.brief.privacy.home")}
                help={t("settings.brief.privacy.homeHelp")}>
                <LampText tone={homeSent ? "idle" : "ok"} size="sm">
                  <span data-testid="privacy-home">
                    {homeSent
                      ? t("settings.brief.privacy.homeSent")
                      : t("settings.brief.privacy.notSent")}
                  </span>
                </LampText>
              </StatusRow>
              <StatusRow
                icon="history"
                label={t("settings.brief.privacy.history")}
                help={t("settings.brief.privacy.historyHelp")}>
                <LampText tone={synced ? "idle" : "ok"} size="sm">
                  <span data-testid="privacy-history-sync">
                    {synced
                      ? t("settings.brief.privacy.synced")
                      : t("settings.brief.privacy.stays")}
                  </span>
                </LampText>
              </StatusRow>
            </SettingsRows>
          </section>
        </SettingsAdvanced>
      </SettingsPart>

      <BackupPart>
        <SettingsSection title={t("settings.brief.privacy.keysTitle")}>
          <SettingsRows>
            <StatusRow
              icon="lock"
              label={t("settings.brief.privacy.keys")}
              help={t("settings.brief.privacy.keysHelp")}
              anchor="keys">
              <span className="text-aux text-fg" data-testid="privacy-backend">
                {keyStoreLabel(state.secret_backend, t)}
              </span>
            </StatusRow>
          </SettingsRows>
        </SettingsSection>
      </BackupPart>
    </SettingsPane>
  );
}
