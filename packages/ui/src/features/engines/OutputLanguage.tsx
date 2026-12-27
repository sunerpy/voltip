import { outputLanguageOptions } from "@voltip/shared";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Select } from "../../components/Select";
import { StatusRow } from "../../components/StatusRow";
import { useI18n } from "../../i18n/I18nProvider";

/** 输出语言 (docs/dictation.md §21.7), a row of 设置 › AI 与模型 on the desktop and of the 润色与问答模型 page on the phone:
 *  `EngineSettings.output_language` through `settings_patch_engines`. 跟随原文 removes the key; a language makes the AI polish write every take in it,
 *  so with the polish off the row says that nothing is translated. */
export function OutputLanguage({
  size,
  withIcon = false,
  help,
}: {
  size?: "sm";
  withIcon?: boolean;
  help?: string;
}) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const settings = useUiState().settings.engines;
  const current = settings.output_language ?? "";
  return (
    <StatusRow
      icon={withIcon ? "translate" : undefined}
      label={t("engines.outputLanguage.label")}
      help={help ?? t("engines.outputLanguage.help")}
      note={settings.refine_enabled ? undefined : t("engines.outputLanguage.needsRefine")}
      anchor="output_language"
      data-testid="output-language">
      <Select
        aria-label={t("engines.outputLanguage.label")}
        {...(size === undefined ? {} : { size })}
        value={current}
        options={outputLanguageOptions(t, current)}
        onChange={(code) => {
          if (code === current) return;
          void backend.invoke("settings_patch_engines", {
            patch: { output_language: code.length > 0 ? code : null },
          });
        }}
        // Language names are endonyms (中文 · zh, Français · fr) in every locale.
        data-endonyms=""
      />
    </StatusRow>
  );
}
