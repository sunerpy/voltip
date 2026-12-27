import { CHINESE_SCRIPTS, type ChineseScript as Script } from "@voltip/shared";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Segmented } from "../../components/Segmented";
import { StatusRow } from "../../components/StatusRow";
import { useI18n } from "../../i18n/I18nProvider";

const LABEL_KEYS = {
  simplified: "engines.chineseScript.simplified",
  traditional: "engines.chineseScript.traditional",
  as_is: "engines.chineseScript.asIs",
} as const;

/** 中文字形, a row of 设置 › 说话 on the desktop and of the 语音模型 page on the phone (docs/dictation.md §17): `EngineSettings.chinese_script`
 *  through `settings_patch_engines`. The core brings the
 *  Chinese of every recogniser's text to this script right after recognition, before the
 *  dictionary; the default is Simplified. */
export function ChineseScript({ withIcon = false }: { withIcon?: boolean }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const settings = state.settings.engines;
  const setScript = (chinese_script: Script) => {
    if (chinese_script === settings.chinese_script) return;
    void backend.invoke("settings_patch_engines", { patch: { chinese_script } });
  };
  return (
    <StatusRow
      icon={withIcon ? "text" : undefined}
      label={t("engines.chineseScript.title")}
      help={t("engines.chineseScript.note")}
      anchor="chinese_script"
      data-testid="chinese-script"
      data={{ "data-script": settings.chinese_script }}>
      <Segmented<Script>
        size="sm"
        label={t("engines.chineseScript.label")}
        value={settings.chinese_script}
        onChange={setScript}
        options={CHINESE_SCRIPTS.map((script) => ({ value: script, label: t(LABEL_KEYS[script]) }))}
      />
    </StatusRow>
  );
}
