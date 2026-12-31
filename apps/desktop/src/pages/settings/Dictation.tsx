import {
  DONE_DWELL_MS_RANGE,
  DONE_DWELL_ON_MS,
  DONE_DWELL_STEP_MS,
  doneDwellMs,
  languageOptions,
  changedSettings,
} from "@voltip/shared";
import {
  Badge,
  NumberField,
  ChineseScript,
  Segmented,
  Select,
  SettingsAdvanced,
  SettingsSummary,
  SettingsPart,
  SettingsRows,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { LivePreview } from "./engines/LivePreview";
import { livePreviewState } from "./engines/helpers";
import { OutputMode } from "./engines/OutputMode";

/** 设置 › 说话 › 识别语言与文字 (docs/frontend.md §4): the language a take is spoken in and the script
 *  its Chinese is written in (docs/dictation.md §3, §17). 更多选项 holds whether the pill shows the
 *  words meanwhile (`LivePreview`, §11.10); it unfolds by itself while 本地模型预览 is on without its
 *  model, or a fallback model leaves nothing to show. */
export function TextPart() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { engines } = state.settings;
  const preview = livePreviewState(engines, state.engines).kind;
  return (
    <SettingsPart id="text" title={t("settings.part.text")}>
      <SettingsRows>
        <StatusRow
          icon="globe"
          label={t("engines.languageLabel")}
          help={t("engines.languageHelp")}
          anchor="language">
          <Select
            aria-label={t("engines.languageLabel")}
            size="sm"
            value={engines.language ?? ""}
            onChange={(language) => {
              void backend.invoke("settings_patch_engines", {
                patch: { language: language.length > 0 ? language : null },
              });
            }}
            options={languageOptions(t)}
            // Language names are endonyms (中文 · zh, 日本語 · ja) in every locale.
            data-endonyms=""
          />
        </StatusRow>
        <ChineseScript withIcon />
      </SettingsRows>
      <SettingsAdvanced
        label={t("engines.livePreview.title")}
        summary={
          <SettingsSummary
            items={changedSettings(["provider_preview", "local_preview"], state, i18n)}
          />
        }
        alert={preview === "missing" || preview === "paused"}
        data-testid="text-advanced">
        <LivePreview />
      </SettingsAdvanced>
    </SettingsPart>
  );
}

/** 设置 › 说话 › 写入方式: when the text is inserted (`OutputMode`, docs/dictation.md §12) and how it
 *  reaches the app in front — pasted at the cursor (the default) or only copied (`inject`). 更多选项
 *  holds what the clipboard has after a paste, what a take does when the window changed (§14.3), the
 *  check of a paste, the follow of later edits (§35.10, an experiment), whether result cards stay
 *  (§28) and whether, and for how long, the pill stays after the text went in (§2). Each is one
 *  field of the engine settings, written through `settings_patch_engines`. */
export function InsertPart() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { engines, history } = state.settings;
  // docs/dictation.md §2: 0 closes the pill at once; any other saved number keeps it, held to the
  // range (a settings file edited by hand, or saved by an earlier version, may hold any number).
  const kept = doneDwellMs(engines.done_dwell_ms);
  // docs/dictation.md §35.10: the follow reads the field the check confirmed, for a history entry.
  const followNeeds = !engines.insert_check
    ? t("insertCheck.settings.followNeedsCheck")
    : !history.enabled
      ? t("insertCheck.settings.followNeedsHistory")
      : undefined;
  return (
    <SettingsPart id="insert" title={t("settings.part.insert")}>
      <OutputMode />
      <SettingsRows>
        <StatusRow
          icon="paste"
          label={t("engines.injectLabel")}
          help={t("engines.injectHelp")}
          anchor="inject">
          <Segmented
            size="sm"
            label={t("engines.injectLabel")}
            value={engines.inject}
            onChange={(inject) => {
              void backend.invoke("settings_patch_engines", { patch: { inject } });
            }}
            options={[
              { value: "paste", label: t("engines.inject.paste") },
              { value: "clipboard_only", label: t("engines.inject.clipboard") },
            ]}
          />
        </StatusRow>
      </SettingsRows>
      <SettingsAdvanced
        label={t("settings.afterPaste")}
        summary={
          <SettingsSummary
            items={changedSettings(
              ["clipboard_after", "switched_window", "insert_check", "done_dwell"],
              state,
              i18n,
            )}
          />
        }
        // Switched on without what it needs, the follow does nothing: say so unasked.
        alert={engines.follow_edits && followNeeds !== undefined}
        data-testid="insert-advanced">
        <SettingsRows>
          {/* docs/dictation.md §14.3: what the clipboard holds once the text is pasted, and what a
            take does when another window came to the front while it was processed. */}
          <StatusRow
            icon="copy"
            label={t("settings.dictation.clipboardAfterLabel")}
            help={t("settings.dictation.clipboardAfterHelp")}
            anchor="clipboard_after">
            <Segmented
              size="sm"
              label={t("settings.dictation.clipboardAfterLabel")}
              value={engines.clipboard_after}
              onChange={(clipboard_after) => {
                void backend.invoke("settings_patch_engines", { patch: { clipboard_after } });
              }}
              options={[
                { value: "restore", label: t("settings.dictation.clipboardAfter.restore") },
                { value: "keep", label: t("settings.dictation.clipboardAfter.keep") },
              ]}
            />
          </StatusRow>
          <StatusRow
            icon="monitor"
            label={t("settings.dictation.switchedLabel")}
            help={t("settings.dictation.switchedHelp")}
            anchor="switched_window">
            <Segmented
              size="sm"
              label={t("settings.dictation.switchedLabel")}
              value={engines.switched_window}
              onChange={(switched_window) => {
                void backend.invoke("settings_patch_engines", { patch: { switched_window } });
              }}
              options={[
                { value: "copy_only", label: t("settings.dictation.switched.copyOnly") },
                { value: "paste_here", label: t("settings.dictation.switched.pasteHere") },
              ]}
            />
          </StatusRow>
          {/* docs/dictation.md §28: the check of the field after a paste, and the result cards. */}
          <StatusRow
            icon="check"
            label={t("insertCheck.settings.check")}
            help={t("insertCheck.settings.checkHelp")}
            anchor="insert_check">
            <Toggle
              checked={engines.insert_check}
              ariaLabel={t("insertCheck.settings.check")}
              onChange={(insert_check) => {
                void backend.invoke("settings_patch_engines", { patch: { insert_check } });
              }}
            />
          </StatusRow>
          {/* docs/dictation.md §35.10: an experiment, off by default; while the check or the history
            it needs is off it says why, and cannot be switched on. */}
          <StatusRow
            icon="edit"
            anchor="follow_edits"
            data-testid="follow-edits-row"
            label={
              <span className="inline-flex items-center gap-2">
                {t("insertCheck.settings.follow")}
                <Badge tone="info">{t("insertCheck.settings.followBadge")}</Badge>
              </span>
            }
            help={
              <>
                {t("insertCheck.settings.followHelp")}
                <span className="block">{t("insertCheck.settings.followScope")}</span>
                {followNeeds !== undefined && (
                  <span className="block" data-testid="follow-edits-needs">
                    {followNeeds}
                  </span>
                )}
              </>
            }>
            <Toggle
              checked={engines.follow_edits}
              // Greyed out only while it cannot be switched on: switched on, it can always go off.
              disabled={followNeeds !== undefined && !engines.follow_edits}
              ariaLabel={t("insertCheck.settings.follow")}
              onChange={(follow_edits) => {
                void backend.invoke("settings_patch_engines", { patch: { follow_edits } });
              }}
            />
          </StatusRow>
          <StatusRow
            icon="pin"
            label={t("insertCheck.settings.stay")}
            help={t("insertCheck.settings.stayHelp")}
            anchor="result_cards_stay">
            <Toggle
              checked={engines.result_cards_stay}
              ariaLabel={t("insertCheck.settings.stay")}
              onChange={(result_cards_stay) => {
                void backend.invoke("settings_patch_engines", { patch: { result_cards_stay } });
              }}
            />
          </StatusRow>
          <StatusRow
            icon="clock"
            label={t("settings.dictation.doneDwellLabel")}
            help={t("settings.dictation.doneDwellHelp")}
            anchor="done_dwell">
            <Toggle
              checked={kept > 0}
              ariaLabel={t("settings.dictation.doneDwellLabel")}
              onChange={(on) => {
                void backend.invoke("settings_patch_engines", {
                  patch: { done_dwell_ms: on ? DONE_DWELL_ON_MS : 0 },
                });
              }}
            />
          </StatusRow>
          {kept > 0 && (
            <StatusRow
              icon="hourglass"
              label={t("settings.dictation.doneDwellTimeLabel")}
              help={t("settings.dictation.doneDwellTimeHelp")}>
              {/* In seconds: the time the pill stays. */}
              <NumberField
                label={t("settings.dictation.doneDwellTimeLabel")}
                value={kept / 1000}
                min={DONE_DWELL_MS_RANGE.min / 1000}
                max={DONE_DWELL_MS_RANGE.max / 1000}
                step={DONE_DWELL_STEP_MS / 1000}
                unit={t("settings.dictation.doneDwellUnit")}
                decreaseLabel={t("settings.dictation.doneDwellShorter", {
                  n: DONE_DWELL_STEP_MS / 1000,
                })}
                increaseLabel={t("settings.dictation.doneDwellLonger", {
                  n: DONE_DWELL_STEP_MS / 1000,
                })}
                data-testid="dictation-done-dwell"
                onCommit={(seconds) => {
                  void backend.invoke("settings_patch_engines", {
                    patch: { done_dwell_ms: Math.round(seconds * 1000) },
                  });
                }}
              />
            </StatusRow>
          )}
        </SettingsRows>
      </SettingsAdvanced>
    </SettingsPart>
  );
}
