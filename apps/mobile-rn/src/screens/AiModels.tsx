// 润色与问答模型, a page of 设置 › AI 与模型 (docs/mobile-rn.md §5): the LLM providers as cards, the model in
// use, who gets the text and what it makes of a sample, and the fallback models. Whether takes are
// polished, in which language and with which preset is set in the group itself; here it is only
// shown, with what to do while no service can polish (docs/dictation.md §3.19). A route naming a
// provider opens its settings.
import { polishGap, providersFor, settingsSummary } from "@voltip/shared";
import { View } from "react-native";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { CurrentService, ProviderCards, ServicePrivacy } from "../features/engines";
import { FallbackSection } from "../features/Fallback";
import {
  ConfigurePolish,
  PolishGap,
  SetupTutorial,
  UsePolishService,
} from "../features/PolishSetup";
import { TryPolish } from "../features/TryPolish";
import { openSettingsGroup, useRootNavigation, useRootRoute } from "../routes";
import { Anchor } from "../ui/anchors";
import { Lede, NavRow, Page, Section, SectionTitle } from "../ui/kit";

export function AiModels() {
  const i18n = useI18n();
  const { t } = i18n;
  const navigation = useRootNavigation();
  const state = useUiState();
  const link = useRootRoute<"Ai">().params;
  const gap = polishGap(state);
  return (
    <Page testID="phone-ai" gap={20} focus={link?.focus}>
      <Lede>{t("mobile.settings.own")}</Lede>
      <Section>
        <NavRow
          icon="creation-outline"
          hue="polish"
          title={t("settings.models.polish")}
          description={settingsSummary(["refine", "output_language", "presets"], state, i18n)}
          onPress={() => {
            openSettingsGroup(navigation, "ai", "refine");
          }}
          testID="ai-polish"
        />
        <PolishGap testID="ai-polish-setup">
          {/* One is chosen and lacks something: its own form. Otherwise one that is ready, or Groq. */}
          {gap?.provider === undefined ? (
            <UsePolishService />
          ) : (
            <ConfigurePolish testID="ai-configure" />
          )}
          <SetupTutorial testID="ai-polish-guide" />
        </PolishGap>
      </Section>
      <View style={{ gap: 8 }}>
        <Anchor id="providers" style={{ paddingHorizontal: 4, borderRadius: 8 }}>
          <SectionTitle>{t("engines.llmSection.title")}</SectionTitle>
        </Anchor>
        <ProviderCards
          kind="llm"
          providers={providersFor(state.engines, "llm")}
          label={t("engines.llmSection.title")}
          link={link}
        />
        <View style={{ gap: 4, paddingHorizontal: 4 }}>
          <CurrentService kind="llm" />
          <ServicePrivacy kind="llm" />
        </View>
        <TryPolish />
      </View>
      <FallbackSection kind="llm" />
    </Page>
  );
}
