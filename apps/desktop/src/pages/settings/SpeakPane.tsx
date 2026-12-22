import {
  DEFAULT_EDIT_HOTKEY,
  MAX_MINUTES_CHOICES,
  aiServiceMissing,
  homeSetUp,
  minutesLabel,
  changedSettings,
  shortcutsLimited,
} from "@voltip/shared";
import {
  Select,
  SettingsAdvanced,
  SettingsSummary,
  SettingsPane,
  SettingsPart,
  SettingsRows,
  SettingsSection,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  ActivationCards,
  ActivationTimings,
  SessionCapabilities,
  ShortcutRow,
  ShortcutStatus,
  SoloKeyRow,
  useShortcuts,
} from "./Hotkey";
import { InsertPart, TextPart } from "./Dictation";
import { CaptureRows, ReadySoundRow } from "./Microphone";
import { ModesSection } from "./Modes";

/** 设置 › 说话 (docs/frontend.md §4): how a take starts and stops, what it records, the language it is
 *  spoken in and how its text reaches the app in front. */
export function SpeakPane() {
  return (
    <SettingsPane data-testid="speak-pane">
      <KeysPart />
      <RecordingPart />
      <TextPart />
      <InsertPart />
    </SettingsPane>
  );
}

/** 按键与录音方式: the dictation shortcut, the lone key and 录音方式 (docs/dictation.md §13), then the
 *  keys and the languages of 翻译与提问 (§39). 更多选项
 *  holds the shortcuts of the other actions — 编辑选中文本 (§19, needs the AI service), 复制上一条结果
 *  (§28), 从选中文字学习 (§35) and 家居 (§36, needs a Home Assistant) — the timings and, where they do
 *  not reach every window, what the shortcuts can do in this session (§14); it unfolds by itself when one of the shortcuts does not
 *  work, which only the rows inside explain. */
function KeysPart() {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const status = state.hotkey;
  const capabilities = status.capabilities;
  const { dictation, edit, copyLast, learn, home, translate, ask } = useShortcuts();
  return (
    <SettingsPart id="keys" title={t("settings.part.keys")}>
      <SettingsRows>
        <ShortcutRow
          shortcut={dictation}
          anchor="hotkey"
          testId="hotkey"
          label={t("settings.hotkey.shortcut")}
          help={t("settings.hotkey.shortcutHelp")}
          record={{ text: t("settings.hotkey.record") }}
          second={{
            text: t("settings.hotkey.restore"),
            onClick: () => {
              dictation.save(null);
            },
          }}
        />
        <SoloKeyRow
          status={status}
          soloKey={state.settings.solo_key}
          platform={state.identity?.platform}
        />
      </SettingsRows>
      <ActivationCards />
      <ModesSection translate={translate} ask={ask} />
      <SettingsAdvanced
        summary={
          <SettingsSummary
            items={changedSettings(
              ["edit_hotkey", "copy_last_hotkey", "extra_recording"],
              state,
              i18n,
            )}
          />
        }
        alert={
          capabilities?.global === false ||
          [dictation, edit, copyLast, learn, home].some((s) => s.error !== undefined)
        }
        data-testid="keys-advanced">
        <SettingsSection title={t("settings.otherShortcuts")}>
          <SettingsRows>
            <ShortcutRow
              shortcut={edit}
              anchor="edit_hotkey"
              testId="edit-hotkey"
              label={t("settings.hotkey.editShortcut")}
              help={t("settings.hotkey.editShortcutHelp")}
              note={
                aiServiceMissing(state.engines) ? t("settings.hotkey.editNeedsRefine") : undefined
              }
              none={t("settings.hotkey.editOff")}
              // The visible words are the dictation row's; the name says which chord it records.
              record={{
                text: t("settings.hotkey.record"),
                label: t("settings.hotkey.editRecordLabel"),
              }}
              cancelLabel={t("settings.hotkey.editCancelLabel")}
              second={
                edit.chord === null
                  ? {
                      text: t("settings.hotkey.editTurnOn"),
                      label: t("settings.hotkey.editTurnOnLabel"),
                      onClick: () => {
                        edit.save(DEFAULT_EDIT_HOTKEY);
                      },
                    }
                  : {
                      text: t("settings.hotkey.editTurnOff"),
                      label: t("settings.hotkey.editTurnOffLabel"),
                      onClick: () => {
                        edit.save(null);
                      },
                    }
              }
            />
            <ShortcutRow
              shortcut={copyLast}
              anchor="copy_last_hotkey"
              testId="copy-last-hotkey"
              label={t("insertCheck.settings.copyLast")}
              help={t("insertCheck.settings.copyLastHelp")}
              none={t("insertCheck.settings.copyLastNone")}
              record={
                copyLast.chord === null
                  ? {
                      text: t("insertCheck.settings.copyLastRecord"),
                      label: t("insertCheck.settings.copyLastRecordLabel"),
                    }
                  : {
                      text: t("settings.hotkey.record"),
                      label: t("insertCheck.settings.copyLastRerecordLabel"),
                    }
              }
              cancelLabel={t("insertCheck.settings.copyLastCancelLabel")}
              second={
                copyLast.chord === null
                  ? undefined
                  : {
                      text: t("insertCheck.settings.copyLastClear"),
                      label: t("insertCheck.settings.copyLastClearLabel"),
                      onClick: () => {
                        copyLast.save(null);
                      },
                    }
              }
            />
            <ShortcutRow
              shortcut={learn}
              anchor="learn_hotkey"
              testId="learn-hotkey"
              label={t("learn.settings.label")}
              help={t("learn.settings.help")}
              none={t("learn.settings.none")}
              record={
                learn.chord === null
                  ? { text: t("learn.settings.record"), label: t("learn.settings.recordLabel") }
                  : {
                      text: t("settings.hotkey.record"),
                      label: t("learn.settings.rerecordLabel"),
                    }
              }
              cancelLabel={t("learn.settings.cancelLabel")}
              second={
                learn.chord === null
                  ? undefined
                  : {
                      text: t("learn.settings.clear"),
                      label: t("learn.settings.clearLabel"),
                      onClick: () => {
                        learn.save(null);
                      },
                    }
              }
            />
            <ShortcutRow
              shortcut={home}
              anchor="home_hotkey"
              testId="home-hotkey"
              label={t("settings.smartHome.shortcut")}
              help={t("settings.hotkey.homeShortcutHelp")}
              note={homeSetUp(state) ? undefined : t("settings.hotkey.homeNeedsSetup")}
              none={t("settings.hotkey.homeNone")}
              record={
                home.chord === null
                  ? {
                      text: t("settings.hotkey.homeRecord"),
                      label: t("settings.hotkey.homeRecordLabel"),
                    }
                  : {
                      text: t("settings.hotkey.record"),
                      label: t("settings.hotkey.homeRerecordLabel"),
                    }
              }
              cancelLabel={t("settings.hotkey.homeCancelLabel")}
              second={
                home.chord === null
                  ? undefined
                  : {
                      text: t("settings.hotkey.homeClear"),
                      label: t("settings.hotkey.homeClearLabel"),
                      onClick: () => {
                        home.save(null);
                      },
                    }
              }
            />
          </SettingsRows>
        </SettingsSection>
        <SettingsRows>
          <ActivationTimings />
        </SettingsRows>
        <ShortcutStatus />
        {capabilities !== undefined && shortcutsLimited(state) && (
          <SessionCapabilities capabilities={capabilities} />
        )}
      </SettingsAdvanced>
    </SettingsPart>
  );
}

/** 麦克风与录音 (docs/dictation.md §22): what a take records and for how long; 更多选项 holds the
 *  「可以说话」 sound of a take that records the microphone. */
function RecordingPart() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { recording } = state.settings;
  return (
    <SettingsPart id="recording" title={t("settings.part.recording")}>
      <SettingsRows>
        <CaptureRows />
        <StatusRow
          label={t("settings.dictation.maxLabel")}
          help={t("settings.dictation.maxHelp")}
          anchor="max_minutes">
          <Select
            aria-label={t("settings.dictation.maxLabel")}
            size="sm"
            value={String(recording.max_minutes)}
            options={MAX_MINUTES_CHOICES.map((minutes) => ({
              value: String(minutes),
              label: minutesLabel(minutes, t),
            }))}
            data-testid="dictation-max-minutes"
            onChange={(value) => {
              void backend.invoke("settings_set_recording", {
                recording: { ...recording, max_minutes: Number(value) },
              });
            }}
          />
        </StatusRow>
      </SettingsRows>
      {recording.source !== "system" && (
        <SettingsAdvanced
          summary={<SettingsSummary items={changedSettings(["ready_sound"], state, i18n)} />}
          data-testid="recording-advanced">
          <SettingsRows>
            <ReadySoundRow />
          </SettingsRows>
        </SettingsAdvanced>
      )}
    </SettingsPart>
  );
}
