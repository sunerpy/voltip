import { outputLanguageOptions, withOutputLanguage } from "@voltip/shared";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Select } from "../../components/Select";
import { StatusRow } from "../../components/StatusRow";
import { useI18n } from "../../i18n/I18nProvider";

/** 输出语言 (docs/dictation.md §21.7), a row of the AI 模型 page on the desktop and the phone:
 *  `EngineSettings.output_language` through `settings_set_engines` (the whole block, like every
 *  engine setting). 跟随原文 removes the key; a language makes the AI polish write every take in it,
 *  so with the polish off the row says that nothing is translated. */
export function OutputLanguage({ size }: { size?: "sm" }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const settings = useUiState().settings.engines;
  const current = settings.output_language ?? "";
  return (
    <StatusRow
      label={t("engines.outputLanguage.label")}
      help={t("engines.outputLanguage.help")}
      note={settings.refine_enabled ? undefined : t("engines.outputLanguage.needsRefine")}
      data-testid="output-language">
      <Select
        aria-label={t("engines.outputLanguage.label")}
        {...(size === undefined ? {} : { size })}
        value={current}
        options={outputLanguageOptions(t, current)}
        onChange={(code) => {
          if (code === current) return;
          void backend.invoke("settings_set_engines", {
            engines: withOutputLanguage(settings, code),
          });
        }}
        // Language names are endonyms (中文 · zh, Français · fr) in every locale.
        data-endonyms=""
      />
    </StatusRow>
  );
}
