import { StatusRow, Toggle, useBackend, useI18n, useUiState } from "@voltip/ui";

/** 静音裁剪 (docs/dictation.md §12), with the local models: `EngineSettings.vad_trim`, meaningful
 *  for local recognition only — under cloud recognition it is disabled and says why. */
export function VadTrim() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const { vad_trim } = state.settings.engines;
  const local = state.engines.asr_provider === "local";
  return (
    <StatusRow
      label={t("engines.vadTrim.title")}
      help={
        <>
          {t("engines.vadTrim.note")}
          {!local && (
            <span className="block" data-testid="vad-trim-cloud">
              {t("engines.vadTrim.cloud")}
            </span>
          )}
        </>
      }
      anchor="vad_trim"
      data-testid="vad-trim"
      data={{ "data-state": local ? (vad_trim ? "on" : "off") : "cloud" }}>
      <Toggle
        checked={vad_trim}
        disabled={!local}
        onChange={(next) => {
          void backend.invoke("settings_patch_engines", { patch: { vad_trim: next } });
        }}
        ariaLabel={t("engines.vadTrim.toggle")}
      />
    </StatusRow>
  );
}
