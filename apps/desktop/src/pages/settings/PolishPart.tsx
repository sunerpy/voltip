import {
  enginesReported,
  polishGap,
  polishService,
  polishStatus,
  polishStatusText,
  sceneLabel,
  presetLabel,
  isBuiltinPreset,
} from "@voltip/shared";
import {
  Banner,
  Button,
  ClosingTag,
  OutputLanguage,
  PresetTrialForm,
  PresetChoices,
  SettingsAdvanced,
  SettingsPart,
  SettingsRows,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { SettingDetails } from "./SettingDetails";
import { polishSetupRoute, useRouter } from "../../app/router";

/** What the next take does instead of what the switch below says, with a way to change it
 *  (docs/frontend.md §4, docs/dictation.md §3.19): the scene the newest take ran with has a switch of
 *  its own (§18); something asks for the polish and no service can run it; 边说边输入 pastes each
 *  sentence as it closes and refines nothing (§12). Nothing is guessed: without such a scene, nothing
 *  is said of one. */
function EffectNotice() {
  const { backend } = useBackend();
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const { engines } = state;
  const { scene } = polishStatus(state);
  const gap = polishGap(state);
  const gapText = gap && polishStatusText(gap, i18n);
  // A scene asks for the polish with the switch below off as well.
  const service = polishService(engines);
  const live = service.state === "live_inject" && (engines.refine_enabled || scene?.on === true);
  return (
    <>
      {scene !== undefined && (
        <div data-testid="polish-scene">
          <Banner
            tone="info"
            title={
              <span data-user-text>
                {t(scene.on ? "settings.polish.sceneOn" : "settings.polish.sceneOff", {
                  scene: sceneLabel(scene.scene, locale),
                })}
              </span>
            }
            actions={
              <Button
                size="sm"
                onClick={() => {
                  navigate({ name: "settings", section: "ai", anchor: "scenes" });
                }}>
                {t("settings.polish.openScene")}
              </Button>
            }>
            {t(
              scene.from === "picked"
                ? "settings.polish.scenePicked"
                : "settings.polish.sceneMatched",
            )}
          </Banner>
        </div>
      )}
      {gap !== undefined && (
        <div data-testid="polish-needs-setup">
          <Banner
            tone="warn"
            title={gapText?.label}
            actions={
              <Button
                size="sm"
                onClick={() => {
                  navigate(polishSetupRoute(gap));
                }}>
                {t("polish.configure")}
              </Button>
            }>
            {gapText?.detail}
          </Banner>
        </div>
      )}
      {live && (
        <div data-testid="polish-live-inject">
          <Banner
            tone="warn"
            actions={
              <Button
                size="sm"
                onClick={() => {
                  void backend.invoke("settings_patch_engines", {
                    patch: { output_mode: "whole_take" },
                  });
                }}>
                {t("settings.polish.useWholeTake")}
              </Button>
            }>
            {polishStatusText(service, i18n).detail}
          </Banner>
        </div>
      )}
    </>
  );
}

/** What the switch says of itself: what a take gets, never 「已开启」 with nothing to run it. */
function useSwitchLabel(): string {
  const i18n = useI18n();
  const state = useUiState();
  const status = polishStatus(state);
  if (status.state === "off") return i18n.t("engines.refineOff");
  const runs =
    status.state === "ready" || status.state === "stand_in" || !enginesReported(state.engines);
  return runs ? i18n.t("engines.refineOn") : polishStatusText(status, i18n).label;
}

/** 设置 › AI 与模型 › AI 润色 (docs/frontend.md §4): whether a take is polished (`refine_enabled`), the
 *  language it is written in (docs/dictation.md §21.7) and the presets (§21); 更多选项 holds a trial
 *  of the one in use. The service that does it is in the row above. */
export function PolishPart() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { settings: all, engines, presets, refine_closing: closing } = useUiState();
  const settings = all.engines;
  const switchLabel = useSwitchLabel();
  // docs/dictation.md §3.19: it is the built-in service that closes, not the polish: it is named.
  const closes = closing !== undefined && engines.llm_provider === "builtin";
  return (
    <SettingsPart id="polish" title={t("settings.part.polish")}>
      <EffectNotice />
      <SettingsRows>
        <StatusRow
          icon="sparkles"
          iconKind="polish"
          label={t("settings.polishDictation")}
          help={t("engines.refineToggleHelp")}
          note={
            closes ? (
              <span className="flex items-center gap-1.5" data-testid="polish-closing-note">
                {t("usage.service.llm")}
                <ClosingTag provider="builtin" />
              </span>
            ) : undefined
          }
          anchor="refine">
          <Toggle
            checked={settings.refine_enabled}
            onChange={(refine_enabled) => {
              void backend.invoke("settings_patch_engines", { patch: { refine_enabled } });
            }}
            label={switchLabel}
          />
        </StatusRow>
        <OutputLanguage withIcon size="sm" help={t("settings.polishLanguage")} />
        <SettingDetails
          title={t("presets.section.title")}
          icon="wand"
          iconKind="polish"
          help={t("settings.presetHelp")}
          anchor="presets"
          data-testid="presets-section"
          alert={
            !isBuiltinPreset(settings.refine_preset) &&
            !presets.some((p) => p.id === settings.refine_preset)
          }
          value={
            <span
              data-testid="presets-current"
              data-user-text={!isBuiltinPreset(settings.refine_preset) ? "" : undefined}
              className="max-w-full truncate">
              {t("presets.section.current", {
                name: presetLabel(settings.refine_preset, presets, locale),
              })}
            </span>
          }>
          <div className="flex flex-col gap-4">
            <p className="text-aux leading-normal text-fg-muted">{t("presets.section.note")}</p>
            <PresetChoices />
          </div>
        </SettingDetails>
      </SettingsRows>
      <SettingsAdvanced label={t("presets.editor.trial.title")} data-testid="polish-advanced">
        <PresetTrialForm source={{ preset: settings.refine_preset }} data-testid="polish-trial" />
      </SettingsAdvanced>
    </SettingsPart>
  );
}
