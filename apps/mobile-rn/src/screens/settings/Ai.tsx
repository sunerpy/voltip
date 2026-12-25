// 设置 › AI 与模型 (docs/mobile-rn.md §5): whether the takes the phone recognises are polished and
// in which language; then the way to the presets, the services that do the work, the scenes, the
// dictionary and the rules, each with what it is set to. The services are only named here: they are
// chosen and set up on their own pages.
import {
  outputLanguageOptions,
  partLabel,
  polishStatus,
  sceneLabel,
  serviceNote,
  settingValues,
} from "@voltip/shared";
import { View } from "react-native";
import { Text } from "react-native-paper";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import { ClosingTag, useClosingTag } from "../../features/ClosingTag";
import { ConfigurePolish, PolishGap } from "../../features/PolishSetup";
import { phoneUsageSummary, useUsageNow } from "../../features/Usage";
import { type FocusParams, useRootNavigation } from "../../routes";
import { Anchor } from "../../ui/anchors";
import { Button } from "../../ui/Button";
import {
  Hint,
  NavRow,
  Notice,
  Page,
  Part,
  Rows,
  Section,
  SwitchRow,
  useAppTheme,
} from "../../ui/kit";
import { SelectRow } from "../../ui/Select";

/** The scene picked on 说话 may polish or not whatever the switch says (docs/dictation.md §18). */
function SceneNotice() {
  const { t, locale } = useI18n();
  const navigation = useRootNavigation();
  const { scene } = polishStatus(useUiState());
  if (scene === undefined) return null;
  return (
    <Notice
      icon="view-grid-outline"
      testID="polish-scene"
      action={
        <View style={{ flexDirection: "row" }}>
          <Button
            compact
            mode="outlined"
            onPress={() => {
              navigation.navigate("Scenes");
            }}>
            {t("settings.polish.openScene")}
          </Button>
        </View>
      }>
      <Text variant="titleSmall">
        {t(scene.on ? "settings.polish.sceneOn" : "settings.polish.sceneOff", {
          scene: sceneLabel(scene.scene, locale),
        })}
      </Text>
      <Text variant="bodySmall">{t("settings.polish.scenePicked")}</Text>
    </Notice>
  );
}

/** Under the switch while the built-in service polishes: it is the service that closes, not the
 *  polish, so it is named beside the day. */
function BuiltinClosing() {
  const theme = useAppTheme();
  const { t } = useI18n();
  const { llm_provider: provider } = useUiState().engines;
  if (useClosingTag(provider) === undefined) return null;
  return (
    <View
      testID="refine-closing"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 16,
        paddingBottom: 14,
      }}>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        {t("usage.service.llm")}
      </Text>
      <ClosingTag provider={provider} />
    </View>
  );
}

function Polish() {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const navigation = useRootNavigation();
  const state = useUiState();
  const { settings } = state;
  const { refine_enabled: on, output_language } = settings.engines;
  const output = output_language ?? "";
  return (
    <>
      <SceneNotice />
      <Section>
        <Anchor id="refine">
          <SwitchRow
            icon="creation-outline"
            hue="polish"
            title={t("engines.refineToggle")}
            description={t("engines.refineToggleHelp")}
            value={on}
            onValueChange={(refine_enabled) => {
              void backend.invoke("settings_patch_engines", { patch: { refine_enabled } });
            }}
            testID="refine-toggle"
          />
          <BuiltinClosing />
          <PolishGap testID="refine-not-ready">
            <ConfigurePolish testID="refine-configure" />
          </PolishGap>
        </Anchor>
      </Section>
      <Section footer={t("engines.outputLanguage.help")}>
        <Anchor id="output_language">
          <SelectRow
            icon="translate-variant"
            hue="translate"
            label={t("engines.outputLanguage.label")}
            value={output}
            options={outputLanguageOptions(t, output)}
            onChange={(code) => {
              if (code !== output)
                void backend.invoke("settings_patch_engines", {
                  patch: { output_language: code.length > 0 ? code : null },
                });
            }}
            testID="output-language"
          />
          {!on && (
            <View style={{ paddingHorizontal: 16, paddingBottom: 12 }} testID="output-language-off">
              <Text variant="bodySmall" style={{ color: theme.voltip.warning }}>
                {t("engines.outputLanguage.needsRefine")}
              </Text>
            </View>
          )}
        </Anchor>
      </Section>
      <Section>
        <NavRow
          icon="format-list-bulleted"
          hue="polish"
          title={t("presets.section.title")}
          description={settingValues.preset(state, i18n)}
          onPress={() => {
            navigation.navigate("Presets");
          }}
          testID="settings-presets"
        />
      </Section>
    </>
  );
}

export function Ai({ focus }: FocusParams) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const navigation = useRootNavigation();
  const state = useUiState();
  const now = useUsageNow();
  const pinned = state.scenes.find((s) => s.id === state.settings.pinned_scene);
  return (
    <Page testID="phone-settings-ai" gap={28} focus={focus}>
      <Part id="polish" title={t(partLabel("polish", "phone"))}>
        <Polish />
      </Part>
      <Part id="services" title={t(partLabel("services", "phone"))}>
        <Section>
          <Rows>
            <NavRow
              icon="waveform"
              hue="talk"
              title={t("page.title.speech")}
              description={settingValues.speechService(state, i18n)}
              note={serviceNote(state, "asr", i18n)}
              onPress={() => {
                navigation.navigate("Speech");
              }}
              testID="settings-speech"
            />
            <Anchor id="refine_service">
              <NavRow
                icon="brain"
                hue="polish"
                title={t("page.title.ai")}
                description={settingValues.refineService(state, i18n)}
                badge={
                  <ClosingTag provider={state.engines.llm_provider} style={{ marginTop: 4 }} />
                }
                note={serviceNote(state, "llm", i18n)}
                onPress={() => {
                  navigation.navigate("Ai");
                }}
                testID="settings-ai"
              />
            </Anchor>
            {/* docs/dictation.md §27: this phone's day of the built-in service. */}
            {state.usage.builtin && (
              <NavRow
                icon="gauge"
                title={t("page.title.usage")}
                description={phoneUsageSummary(state.usage, now, locale)}
                onPress={() => {
                  navigation.navigate("Usage");
                }}
                testID="settings-usage"
              />
            )}
          </Rows>
        </Section>
        <Hint>{t("mobile.settings.own")}</Hint>
      </Part>
      <Part id="scenes" title={t(partLabel("scenes", "phone"))}>
        <Section>
          <Anchor id="scenes">
            <NavRow
              icon="view-grid-outline"
              title={t("mobile.settings.manageScenes")}
              description={
                pinned === undefined
                  ? t("mobile.settings.scenesDetail", { n: state.scenes.length })
                  : t("mobile.settings.pinnedDetail", { name: sceneLabel(pinned, locale) })
              }
              onPress={() => {
                navigation.navigate("Scenes");
              }}
              testID="settings-scenes"
            />
          </Anchor>
        </Section>
      </Part>
      <Part id="words" title={t(partLabel("words", "phone"))}>
        <Section>
          <Rows>
            <NavRow
              icon="book-open-variant"
              title={t("page.title.dictionary")}
              description={t("dictionary.enabledBadge", {
                n: state.dictionary.filter((e) => e.enabled).length,
              })}
              onPress={() => {
                navigation.navigate("Dictionary");
              }}
              testID="settings-dictionary"
            />
            <NavRow
              icon="find-replace"
              title={t("settings.words.rules")}
              description={t("rules.enabledBadge", {
                n: state.rules.filter((r) => r.enabled).length,
              })}
              onPress={() => {
                navigation.navigate("Rules");
              }}
              testID="settings-rules"
            />
          </Rows>
        </Section>
      </Part>
    </Page>
  );
}
