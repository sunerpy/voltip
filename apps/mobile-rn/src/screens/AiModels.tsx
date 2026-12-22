// AI 模型与预设 (apps/mobile's AiModels): whether a take the phone recognises is cleaned up and in
// which language (docs/dictation.md §21.7), the presets, the LLM providers, the model in use and who
// gets the text, and the fallback models.
import { outputLanguageOptions, providersFor, withOutputLanguage } from "@voltip/shared";
import { View } from "react-native";
import { Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { CurrentService, ProviderCards, ServicePrivacy } from "../features/engines";
import { FallbackSection } from "../features/Fallback";
import { PresetsSection } from "../features/Presets";
import { Lede, Page, Section, SectionTitle, SwitchRow, useAppTheme } from "../ui/kit";
import { SelectRow } from "../ui/Select";

export function AiModels() {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const settings = state.settings.engines;
  const engines = state.engines;
  const providers = providersFor(engines, "llm");
  const output = settings.output_language ?? "";
  return (
    <Page testID="phone-ai" gap={20}>
      <Lede>{t("mobile.settings.own")}</Lede>
      <Section>
        <SwitchRow
          icon="creation-outline"
          title={t("engines.refineToggle")}
          description={t("engines.refineToggleHelp")}
          value={settings.refine_enabled}
          onValueChange={(refine_enabled) => {
            void backend.invoke("settings_set_engines", {
              engines: { ...settings, refine_enabled },
            });
          }}
          testID="refine-toggle"
        />
        {engines.refine_enabled && !engines.refine_ready && (
          <View style={{ paddingHorizontal: 16, paddingBottom: 12 }} testID="refine-not-ready">
            <Text variant="bodySmall" style={{ color: theme.voltip.warning }}>
              {t("engines.refineNotReady", {
                issue: t(`engines.issue.${engines.refine_issue ?? "no_provider"}`),
              })}
            </Text>
          </View>
        )}
      </Section>
      <Section footer={t("engines.outputLanguage.help")}>
        <SelectRow
          icon="translate-variant"
          label={t("engines.outputLanguage.label")}
          value={output}
          options={outputLanguageOptions(t, output)}
          onChange={(code) => {
            if (code === output) return;
            void backend.invoke("settings_set_engines", {
              engines: withOutputLanguage(settings, code),
            });
          }}
          testID="output-language"
        />
        {!settings.refine_enabled && (
          <View style={{ paddingHorizontal: 16, paddingBottom: 12 }} testID="output-language-off">
            <Text variant="bodySmall" style={{ color: theme.voltip.warning }}>
              {t("engines.outputLanguage.needsRefine")}
            </Text>
          </View>
        )}
      </Section>
      <PresetsSection />
      <View style={{ gap: 8 }}>
        <SectionTitle style={{ paddingHorizontal: 4 }}>
          {t("engines.llmSection.title")}
        </SectionTitle>
        <ProviderCards kind="llm" providers={providers} label={t("engines.llmSection.title")} />
        <View style={{ gap: 4, paddingHorizontal: 4 }}>
          <CurrentService kind="llm" />
          <ServicePrivacy kind="llm" />
        </View>
      </View>
      <FallbackSection kind="llm" />
    </Page>
  );
}
