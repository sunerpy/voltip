import {
  AUDIO_CACHE_KEEP_OPTIONS,
  AUDIO_CACHE_MB_OPTIONS,
  changedSettings,
  clampAudioKeep,
  formatCount,
  megabytesLabel,
  storageSize,
  withSavedOption,
} from "@voltip/shared";
import {
  Button,
  Select,
  SettingsAdvanced,
  SettingsPart,
  SettingsRows,
  SettingsSummary,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useShell } from "../../app/shell-context";

/** 设置 › 隐私与数据 › 录音 (docs/dictation.md §26): keep the latest takes' recordings so a
 *  take can be recognised again, how many and how much space (`settings_set_audio_cache`), and
 *  清理录音 (`audio_cache_clear`, with a confirm). Nothing is kept while the history is off. */
export function RecordingsPart() {
  const { backend } = useBackend();
  const shell = useShell();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const cache = state.audio_cache;
  const settings = state.settings.audio_cache;
  const historyOn = state.settings.history.enabled;
  if (!cache.available) return null;
  const keep = clampAudioKeep(settings.keep);
  const set = (patch: Partial<typeof settings>) => {
    const next = { ...settings, ...patch };
    void backend.invoke("settings_set_audio_cache", {
      enabled: next.enabled,
      keep: next.keep,
      maxMb: next.max_mb,
    });
  };
  const n = cache.recordings.length;
  const size = storageSize(cache.bytes);
  const clear = () => {
    shell.confirm({
      title: t("settings.brief.privacy.recordings.clearConfirmTitle"),
      body: t("settings.brief.privacy.recordings.clearConfirmBody", { n: formatCount(n), size }),
      confirmLabel: t("settings.brief.privacy.recordings.clearConfirm"),
      tone: "danger",
      onConfirm: () => {
        void backend.invoke("audio_cache_clear");
        shell.toast({ message: t("settings.brief.privacy.recordings.cleared"), duration: 3000 });
      },
    });
  };
  const on = settings.enabled && historyOn;
  return (
    <SettingsPart
      id="recordings"
      title={t("settings.part.recordings")}
      aside={
        <span className="tabular-nums text-caption text-fg-muted" data-testid="recordings-count">
          {t("settings.brief.privacy.recordings.count", { n: formatCount(n), size })}
        </span>
      }>
      <SettingsRows>
        <StatusRow
          icon="mic"
          label={t("settings.brief.privacy.recordings.keep")}
          help={
            historyOn
              ? t("settings.brief.privacy.recordings.keepHelp")
              : t("settings.brief.privacy.recordings.historyOff")
          }
          anchor="recordings_keep">
          <Toggle
            checked={settings.enabled}
            disabled={!historyOn}
            ariaLabel={t("settings.brief.privacy.recordings.keep")}
            onChange={(enabled) => {
              set({ enabled });
            }}
          />
        </StatusRow>
        <StatusRow
          icon="folder"
          label={t("settings.brief.privacy.recordings.limit")}
          help={t("settings.brief.privacy.recordings.limitHelp")}
          anchor="recordings_limit">
          <Select
            aria-label={t("settings.brief.privacy.recordings.limit")}
            size="sm"
            disabled={!on}
            value={String(keep)}
            onChange={(value) => {
              set({ keep: Number.parseInt(value, 10) });
            }}
            options={withSavedOption(AUDIO_CACHE_KEEP_OPTIONS, keep).map((k) => ({
              value: String(k),
              label: t("settings.brief.privacy.recordings.limitOption", { n: formatCount(k) }),
            }))}
          />
        </StatusRow>
      </SettingsRows>
      <SettingsAdvanced
        label={t("settings.storeRecordings")}
        summary={<SettingsSummary items={changedSettings(["recordings_size"], state, i18n)} />}
        data-testid="recordings-advanced">
        <SettingsRows>
          <StatusRow
            icon="gauge"
            label={t("settings.brief.privacy.recordings.size")}
            help={t("settings.brief.privacy.recordings.sizeHelp")}
            anchor="recordings_size">
            <Select
              aria-label={t("settings.brief.privacy.recordings.size")}
              size="sm"
              disabled={!on}
              value={String(settings.max_mb)}
              onChange={(value) => {
                set({ max_mb: Number.parseInt(value, 10) });
              }}
              options={withSavedOption(AUDIO_CACHE_MB_OPTIONS, settings.max_mb).map((mb) => ({
                value: String(mb),
                label: megabytesLabel(mb),
              }))}
            />
          </StatusRow>
          <StatusRow
            icon="trash"
            label={t("settings.brief.privacy.recordings.clear")}
            help={t("settings.brief.privacy.recordings.clearHelp")}
            anchor="recordings_clear">
            <Button
              size="sm"
              variant="outline"
              icon="trash"
              className="text-danger"
              disabled={n === 0}
              onClick={clear}>
              {t("settings.brief.privacy.recordings.clear")}
            </Button>
          </StatusRow>
        </SettingsRows>
        <p className="text-aux leading-normal text-fg-muted" data-testid="recordings-note">
          {t("settings.brief.privacy.recordings.note")}
        </p>
      </SettingsAdvanced>
    </SettingsPart>
  );
}
