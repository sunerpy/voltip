// 语音模型, a page of 设置 › AI 与模型 (docs/mobile-rn.md §5): the recognition providers as cards,
// without the on-device one (a phone has no local models), the model in use and who gets the audio,
// and the fallback models. The recognition language and the Chinese script are set in 设置 › 说话;
// here they are only shown.
import { providersFor, settingsSummary } from "@voltip/shared";
import { View } from "react-native";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { CurrentService, ProviderCards, ServicePrivacy } from "../features/engines";
import { FallbackSection } from "../features/Fallback";
import { openSettingsGroup, useRootNavigation, useRootRoute } from "../routes";
import { Anchor } from "../ui/anchors";
import { Hint, Lede, NavRow, Page, Section, SectionTitle } from "../ui/kit";

export function SpeechModels() {
  const i18n = useI18n();
  const { t } = i18n;
  const navigation = useRootNavigation();
  const state = useUiState();
  const providers = providersFor(state.engines, "asr").filter((p) => !p.on_device);
  return (
    <Page testID="phone-speech" gap={20} focus={useRootRoute<"Speech">().params?.focus}>
      <Lede>{t("mobile.settings.own")}</Lede>
      <Section>
        <NavRow
          icon="translate"
          hue="talk"
          title={t("settings.part.text")}
          description={settingsSummary(["language", "chinese_script"], state, i18n)}
          onPress={() => {
            openSettingsGroup(navigation, "speak", "language");
          }}
          testID="speech-text"
        />
      </Section>
      <View style={{ gap: 8 }}>
        <Anchor id="providers" style={{ gap: 4, borderRadius: 8 }}>
          <SectionTitle style={{ paddingHorizontal: 4 }}>
            {t("engines.asrSection.title")}
          </SectionTitle>
          <Hint>{t("engines.asrSection.note")}</Hint>
        </Anchor>
        <ProviderCards kind="asr" providers={providers} label={t("engines.asrSection.title")} />
        <View style={{ gap: 4, paddingHorizontal: 4 }}>
          <CurrentService kind="asr" />
          <ServicePrivacy kind="asr" />
        </View>
      </View>
      <FallbackSection kind="asr" />
    </Page>
  );
}
