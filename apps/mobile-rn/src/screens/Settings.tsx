// 设置, the third tab (docs/mobile-rn.md §5): a search over every setting of the phone, the five
// groups with what each is set to, and the version last. A take sent to a computer still follows
// the computer's settings.
import { useFocusEffect } from "@react-navigation/native";
import {
  type SettingHit,
  type SettingsGroupId,
  formatCount,
  polishStatus,
  polishStatusText,
  presetLabel,
  searchSettings,
  settingValues,
} from "@voltip/shared";
import { useCallback, useState } from "react";
import { BackHandler, Keyboard, View } from "react-native";
import { List, Text } from "react-native-paper";

import { useUiState } from "../backend/BackendProvider";
import { useBubble, useBubbleRunning } from "../backend/bubble";
import { useI18n } from "../backend/i18n";
import { openSetting, openSettingsGroup, useRootNavigation } from "../routes";
import type { TileHue } from "../ui/IconTile";
import {
  Hint,
  Lede,
  NavRow,
  Page,
  ROW_TITLE,
  RowEnd,
  SearchField,
  Rows,
  Section,
  TabTitle,
  useAppTheme,
} from "../ui/kit";

/** What was found: the setting, where it is and its value now. */
function Hits({ query, hits }: { query: string; hits: readonly SettingHit[] }) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const navigation = useRootNavigation();
  const quiet = { color: theme.colors.onSurfaceVariant };
  if (hits.length === 0)
    return (
      <View
        style={{ gap: 4, paddingHorizontal: 4 }}
        testID="settings-empty"
        accessibilityLiveRegion="polite">
        <Text variant="titleMedium">{t("settingsSearch.empty", { query })}</Text>
        <Text variant="bodyMedium" style={quiet}>
          {t("mobile.settings.searchHint")}
        </Text>
      </View>
    );
  return (
    <View style={{ gap: 8 }} testID="settings-hits">
      <View accessibilityLiveRegion="polite">
        <Hint>{t("settingsSearch.count", { n: hits.length })}</Hint>
      </View>
      <Section>
        <Rows>
          {hits.map((hit) => (
            <List.Item
              key={hit.entry.id}
              testID={`settings-hit-${hit.entry.id}`}
              title={hit.label}
              titleStyle={ROW_TITLE}
              titleNumberOfLines={0}
              description={() => (
                <View style={{ gap: 2 }}>
                  <Text variant="bodySmall" style={quiet}>
                    {hit.location}
                  </Text>
                  {hit.value !== undefined && (
                    <Text variant="bodyMedium" style={quiet}>
                      {hit.value}
                    </Text>
                  )}
                </View>
              )}
              accessibilityRole="button"
              onPress={() => {
                Keyboard.dismiss();
                openSetting(navigation, hit.entry);
              }}
              right={(p) => <RowEnd {...p} icon="chevron-right" />}
            />
          ))}
        </Rows>
      </Section>
    </View>
  );
}

/** The five groups and the version, each with what it is set to. */
function Groups({ bubble }: { bubble: boolean }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const navigation = useRootNavigation();
  const state = useUiState();
  const { settings, devices, update } = state;
  const status = polishStatus(state);
  const polish =
    status.state === "ready" && status.provider !== undefined
      ? t("mobile.settings.aiDetail", {
          provider: t(`engines.provider.${status.provider}`),
          preset: presetLabel(settings.engines.refine_preset, state.presets, locale),
        })
      : `${t("settings.part.polish")} ${polishStatusText(status, i18n).label}`;
  const groups: {
    group: SettingsGroupId;
    icon: string;
    /** What the app does is in its own colour; the rest is in the accent. */
    hue?: TileHue;
    detail: (string | undefined)[];
  }[] = [
    {
      group: "speak",
      icon: "microphone-outline",
      hue: "talk",
      detail: [
        settingValues.phoneTalk(state, i18n),
        t("mobile.settings.recordingDetail", {
          length: settingValues.maxMinutes(state, i18n) ?? "",
        }),
        settingValues.recognitionLanguage(state, i18n),
      ],
    },
    { group: "ai", icon: "creation-outline", hue: "polish", detail: [polish] },
    {
      group: "general",
      icon: "palette-outline",
      detail: [settingValues.interfaceLanguage(state, i18n), settingValues.theme(state, i18n)],
    },
    {
      group: "data",
      icon: "shield-lock-outline",
      detail: [
        settings.history.enabled
          ? t("mobile.settings.historyDetail", { keep: formatCount(settings.history.keep) })
          : t("mobile.settings.historyOff"),
      ],
    },
    {
      group: "connect",
      icon: "cellphone-link",
      detail: [
        devices.length === 0
          ? t("mobile.settings.noComputers")
          : t("mobile.settings.devicesDetail", { n: devices.length }),
        bubble ? `${t("mobile.title.bubble")} ${t("mobile.settings.bubbleOn")}` : undefined,
        settingValues.proxy(state, i18n),
      ],
    },
  ];
  return (
    <>
      <Lede>{t("mobile.settings.own")}</Lede>
      <Section>
        <Rows>
          {groups.map(({ group, icon, hue, detail }) => (
            <NavRow
              key={group}
              icon={icon}
              {...(hue === undefined ? {} : { hue })}
              title={t(`settings.group.${group}`)}
              description={detail.filter((d) => d !== undefined).join(" · ")}
              onPress={() => {
                openSettingsGroup(navigation, group);
              }}
              testID={`settings-group-${group}`}
            />
          ))}
        </Rows>
      </Section>
      <Section>
        <NavRow
          icon="information-outline"
          title={t("settings.group.about")}
          description={`Voltip ${state.app_version}${
            update.state === "available" ? ` · ${t("settings.versionLine.available")}` : ""
          }`}
          onPress={() => {
            navigation.navigate("About");
          }}
          testID="settings-group-about"
        />
      </Section>
    </>
  );
}

export function Settings() {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const bubble = useBubble();
  const bubbleRunning = useBubbleRunning(bubble);
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  // Android's back clears the search before it leaves the page.
  useFocusEffect(
    useCallback(() => {
      if (!searching) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        setQuery("");
        return true;
      });
      return () => {
        back.remove();
      };
    }, [searching]),
  );
  // What this phone's pages do not have: the bubble without its native side, the updates in a build
  // that never updates, and the switch of the automatic check where Google Play installs them.
  const { state: updates } = state.update;
  const hits = searchSettings(query, { platform: "phone", state, i18n }).filter(
    ({ entry }) =>
      (entry.id !== "bubble" || bubble !== undefined) &&
      (entry.id !== "update_check" || updates !== "disabled") &&
      (entry.id !== "auto_update" || (updates !== "disabled" && updates !== "store")),
  );
  return (
    <Page testID="phone-settings" gap={20} title={<TabTitle title={t("mobile.tab.settings")} />}>
      <SearchField
        testID="settings-search"
        placeholder={t("settingsSearch.placeholder")}
        accessibilityLabel={t("settingsSearch.placeholder")}
        clearAccessibilityLabel={t("settingsSearch.clear")}
        value={query}
        onChangeText={setQuery}
      />
      {searching ? <Hits query={query.trim()} hits={hits} /> : <Groups bubble={bubbleRunning} />}
    </Page>
  );
}
