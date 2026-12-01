import {
  DONE_DWELL_MS_CHOICES,
  MAX_MINUTES_CHOICES,
  doneDwellMs,
  type TFunction,
} from "@voltip/shared";
import {
  Badge,
  Segmented,
  Select,
  SettingsPane,
  SettingsRows,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";

/** `60` → 「1 小时」, `30` → 「30 分钟」. */
function lengthLabel(minutes: number, t: TFunction): string {
  return minutes >= 60 && minutes % 60 === 0
    ? t("settings.dictation.hours", { n: minutes / 60 })
    : t("settings.dictation.minutes", { n: minutes });
}

/** The dwells to offer: the choices, and a saved one they do not hold (a settings file edited by
 *  hand), in order. Each is labelled with how long the notice stays for it (docs/dictation.md §2). */
function dwellOptions(saved: number, t: TFunction): { value: string; label: string }[] {
  const choices: readonly number[] = DONE_DWELL_MS_CHOICES;
  const dwells = choices.includes(saved)
    ? choices
    : [...choices.filter((ms) => ms < saved), saved, ...choices.filter((ms) => ms > saved)];
  return dwells.map((ms) => ({
    value: String(ms),
    label: t("settings.dictation.doneDwellSeconds", { n: doneDwellMs(ms) / 1000 }),
  }));
}

/** 设置 › 听写 (user feedback 2026-09-29): how a take's text reaches the app in front — pasted at
 *  the cursor (the default) or only copied — written through `settings_set_engines { inject }` with
 *  the rest of the block unchanged. It used to sit among the 语音模型 page's recognition options;
 *  this is now the only place that sets it. Next to it what the clipboard holds after a paste and
 *  what a take does when the window changed (docs/dictation.md §14.3, `clipboard_after` /
 *  `switched_window`, written the same way), whether a paste is checked and a result card stays
 *  on screen (§28, `insert_check` / `result_cards_stay`, the same way), how long the notice stays
 *  after the text is inserted (§2, `done_dwell_ms`, the same way), and whether the field is
 *  followed after the paste (§35.10, `follow_edits`, an experiment). Also the longest
 *  recording (§22, `settings_set_recording` with the rest of the recording settings unchanged). */
export function Dictation() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { engines, recording, history } = useUiState().settings;
  // docs/dictation.md §35.10: the follow reads the field the check confirmed, for a history entry.
  const followNeeds = !engines.insert_check
    ? t("insertCheck.settings.followNeedsCheck")
    : !history.enabled
      ? t("insertCheck.settings.followNeedsHistory")
      : undefined;
  return (
    <SettingsPane
      title={t("settings.dictation.title")}
      lede={t("settings.dictation.lede")}
      data-testid="dictation-pane">
      <SettingsRows>
        <StatusRow label={t("engines.injectLabel")} help={t("engines.injectHelp")}>
          <Segmented
            size="sm"
            label={t("engines.injectLabel")}
            value={engines.inject}
            onChange={(inject) => {
              void backend.invoke("settings_set_engines", { engines: { ...engines, inject } });
            }}
            options={[
              { value: "paste", label: t("engines.inject.paste") },
              { value: "clipboard_only", label: t("engines.inject.clipboard") },
            ]}
          />
        </StatusRow>
        {/* docs/dictation.md §14.3: what the clipboard holds once the text is pasted, and what a
            take does when another window came to the front while it was processed. */}
        <StatusRow
          label={t("settings.dictation.clipboardAfterLabel")}
          help={t("settings.dictation.clipboardAfterHelp")}>
          <Segmented
            size="sm"
            label={t("settings.dictation.clipboardAfterLabel")}
            value={engines.clipboard_after}
            onChange={(clipboard_after) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, clipboard_after },
              });
            }}
            options={[
              { value: "restore", label: t("settings.dictation.clipboardAfter.restore") },
              { value: "keep", label: t("settings.dictation.clipboardAfter.keep") },
            ]}
          />
        </StatusRow>
        <StatusRow
          label={t("settings.dictation.switchedLabel")}
          help={t("settings.dictation.switchedHelp")}>
          <Segmented
            size="sm"
            label={t("settings.dictation.switchedLabel")}
            value={engines.switched_window}
            onChange={(switched_window) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, switched_window },
              });
            }}
            options={[
              { value: "copy_only", label: t("settings.dictation.switched.copyOnly") },
              { value: "paste_here", label: t("settings.dictation.switched.pasteHere") },
            ]}
          />
        </StatusRow>
        {/* docs/dictation.md §28: the check of the field after a paste, and the result cards. */}
        <StatusRow
          label={t("insertCheck.settings.check")}
          help={t("insertCheck.settings.checkHelp")}>
          <Toggle
            checked={engines.insert_check}
            ariaLabel={t("insertCheck.settings.check")}
            onChange={(insert_check) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, insert_check },
              });
            }}
          />
        </StatusRow>
        {/* docs/dictation.md §35.10: an experiment, off by default; while the check or the history
            it needs is off it says why, and cannot be switched on. */}
        <StatusRow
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
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, follow_edits },
              });
            }}
          />
        </StatusRow>
        <StatusRow label={t("insertCheck.settings.stay")} help={t("insertCheck.settings.stayHelp")}>
          <Toggle
            checked={engines.result_cards_stay}
            ariaLabel={t("insertCheck.settings.stay")}
            onChange={(result_cards_stay) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, result_cards_stay },
              });
            }}
          />
        </StatusRow>
        <StatusRow
          label={t("settings.dictation.doneDwellLabel")}
          help={t("settings.dictation.doneDwellHelp")}>
          <Select
            aria-label={t("settings.dictation.doneDwellLabel")}
            size="sm"
            value={String(engines.done_dwell_ms)}
            options={dwellOptions(engines.done_dwell_ms, t)}
            data-testid="dictation-done-dwell"
            onChange={(value) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...engines, done_dwell_ms: Number(value) },
              });
            }}
          />
        </StatusRow>
        <StatusRow label={t("settings.dictation.maxLabel")} help={t("settings.dictation.maxHelp")}>
          <Select
            aria-label={t("settings.dictation.maxLabel")}
            size="sm"
            value={String(recording.max_minutes)}
            options={MAX_MINUTES_CHOICES.map((minutes) => ({
              value: String(minutes),
              label: lengthLabel(minutes, t),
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
    </SettingsPane>
  );
}
