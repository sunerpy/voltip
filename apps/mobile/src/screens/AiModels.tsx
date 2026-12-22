import { providersFor } from "@voltip/shared";
import {
  Card,
  CurrentService,
  FallbackSection,
  OutputLanguage,
  PresetsSection,
  ProviderCards,
  ServicePrivacy,
  SettingsSection,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { Lede, TOUCH_TOGGLE } from "../app/phone-ui";

/** AI 模型与预设 on the phone (user decision 2026-10-01): whether a take the phone recognises is
 *  cleaned up and in which language (§21.7), the presets (the desktop's section, `@voltip/ui`) and
 *  the LLM providers. */
export function AiModels() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const settings = state.settings.engines;
  const engines = state.engines;
  const providers = providersFor(engines, "llm");
  return (
    <div className="flex flex-col gap-6 p-4" data-testid="phone-ai">
      <Lede>{t("mobile.settings.own")}</Lede>
      {/* The desktop writes the state beside the switch; a phone row has no room for it, and the
          switch says it. */}
      <Card padding="none" className="px-4">
        <StatusRow label={t("engines.refineToggle")} help={t("engines.refineToggleHelp")}>
          <Toggle
            checked={settings.refine_enabled}
            ariaLabel={t("engines.refineToggle")}
            className={TOUCH_TOGGLE}
            onChange={(refine_enabled) => {
              void backend.invoke("settings_set_engines", {
                engines: { ...settings, refine_enabled },
              });
            }}
          />
        </StatusRow>
        {engines.refine_enabled && !engines.refine_ready && (
          <p className="pb-3 text-[12px] leading-5 text-warning" data-testid="refine-not-ready">
            {t("engines.refineNotReady", {
              issue: t(`engines.issue.${engines.refine_issue ?? "no_provider"}`),
            })}
          </p>
        )}
        {/* docs/dictation.md §21.7: the language the polish writes the phone's takes in. */}
        <OutputLanguage />
      </Card>
      <PresetsSection />
      {/* No description: the desktop's names 语音编辑, which the phone does not have. */}
      <SettingsSection title={t("engines.llmSection.title")}>
        <ProviderCards kind="llm" providers={providers} label={t("engines.llmSection.title")} />
        {/* docs/dictation.md §3.5: the model in use (a fallback model says so) and who gets the text. */}
        <div className="flex flex-col gap-1">
          <CurrentService kind="llm" />
          <ServicePrivacy kind="llm" />
        </div>
      </SettingsSection>
      <FallbackSection kind="llm" toggleClassName={TOUCH_TOGGLE} />
    </div>
  );
}
