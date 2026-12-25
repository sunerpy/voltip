// 设置 › 通用与外观 (docs/mobile-rn.md §5): the interface language and the theme, the settings the
// desktop's page of the same name writes (`settings_set_locale`, `settings_set_theme`,
// `settings_set_system_theme_pair`). Each theme is shown as a small preview in its own colours,
// beside its counterpart; while following the system, the pairs are what is chosen.
import {
  LOCALE_SETTINGS,
  SYSTEM_THEMES,
  SYSTEM_THEME_PAIRS,
  type ThemeId,
  isDarkTheme,
  localeLabel,
  partLabel,
} from "@voltip/shared";
import { type ReactNode, useState } from "react";
import { StyleSheet, View, useColorScheme } from "react-native";
import { Icon, RadioButton, Text, TouchableRipple } from "react-native-paper";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import type { FocusParams } from "../../routes";
import { themePreview } from "../../theme/themes";
import { Anchor } from "../../ui/anchors";
import {
  CARD_RADIUS,
  Hint,
  Lights,
  Page,
  Part,
  RowDivider,
  Rows,
  Section,
  SwitchRow,
  useAppTheme,
} from "../../ui/kit";

/** The themes without a counterpart of the other brightness. */
const SINGLE_THEMES = ["warm", "graphite"] as const satisfies readonly ThemeId[];

/** A theme in small: its page and lights, a card on it, text and the accent. */
function ThemePreview({ id }: { id: ThemeId }) {
  const tokens = themePreview(id);
  const [width, setWidth] = useState(160);
  return (
    <View
      onLayout={(e) => {
        setWidth(e.nativeEvent.layout.width);
      }}
      style={[styles.preview, { backgroundColor: tokens.page }]}>
      <Lights
        spots={tokens.lights}
        width={width}
        height={PREVIEW_HEIGHT}
        style={StyleSheet.absoluteFill}
      />
      <View style={[styles.previewTitle, { backgroundColor: tokens.fg }]} />
      <View
        style={[styles.previewCard, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
        <View style={[styles.previewLine, { backgroundColor: tokens.fgMuted }]} />
        <View style={[styles.previewAccent, { backgroundColor: tokens.accent }]} />
      </View>
    </View>
  );
}

/** One choice of 主题: what it looks like, its name, and a line about it. */
function ThemeChoice({
  testID,
  name,
  note,
  selected,
  onSelect,
  children,
}: {
  testID: string;
  name: string;
  note?: string | undefined;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  const theme = useAppTheme();
  return (
    <TouchableRipple
      testID={testID}
      onPress={onSelect}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={note === undefined ? name : `${name}, ${note}`}
      style={styles.choice}
      borderless>
      <View style={{ gap: 6 }}>
        <View
          style={[
            styles.choiceFrame,
            {
              borderWidth: selected ? 3 : 1,
              borderColor: selected ? theme.colors.primary : theme.colors.outlineVariant,
            },
          ]}>
          {children}
          {selected && (
            <View style={[styles.check, { backgroundColor: theme.colors.surface }]}>
              <Icon source="check-circle" size={22} color={theme.colors.primary} />
            </View>
          )}
        </View>
        <Text variant="labelLarge" style={{ textAlign: "center" }}>
          {name}
        </Text>
        {note !== undefined && (
          <Text
            variant="bodySmall"
            style={{ textAlign: "center", color: theme.voltip.subtle, marginTop: -4 }}>
            {note}
          </Text>
        )}
      </View>
    </TouchableRipple>
  );
}

/** 主题: every theme beside its counterpart. While following the system the pairs are what is
 *  chosen; 暖纸 and 石墨 have no counterpart, so choosing one of them ends it. */
function ThemePicker() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { settings } = useUiState();
  const following = settings.follow_system_theme;
  const one = (id: ThemeId, note?: string) => (
    <ThemeChoice
      key={id}
      testID={`theme-${id}`}
      name={t(`theme.name.${id}`)}
      note={note}
      selected={!following && settings.theme === id}
      onSelect={() => {
        void backend.invoke("settings_set_theme", { theme: id, followSystem: false });
      }}>
      <ThemePreview id={id} />
    </ThemeChoice>
  );
  const usual = t("settings.appearance.defaultCaption");
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t(
        following ? "settings.appearance.systemPair" : "settings.appearance.themeGroup",
      )}
      style={{ gap: 16 }}>
      <Anchor id="system_pair" style={styles.choices}>
        {SYSTEM_THEME_PAIRS.map((pair, i) => {
          const { light, dark } = SYSTEM_THEMES[pair];
          const note = i === 0 ? usual : undefined;
          if (!following) return [one(light, note), one(dark)];
          return (
            <ThemeChoice
              key={pair}
              testID={`theme-pair-${pair}`}
              name={t("settings.appearance.pairName", {
                light: t(`theme.name.${light}`),
                dark: t(`theme.name.${dark}`),
              })}
              note={note}
              selected={settings.system_theme_pair === pair}
              onSelect={() => {
                void backend.invoke("settings_set_system_theme_pair", { pair });
              }}>
              <ThemePreview id={light} />
              <ThemePreview id={dark} />
            </ThemeChoice>
          );
        })}
      </Anchor>
      <View style={styles.choices}>
        {SINGLE_THEMES.map((id) =>
          one(
            id,
            t(isDarkTheme(id) ? "settings.appearance.darkOnly" : "settings.appearance.lightOnly"),
          ),
        )}
      </View>
      {following && <Hint>{t("settings.appearance.leavesSystem")}</Hint>}
    </View>
  );
}

const PREVIEW_HEIGHT = 96;

const styles = StyleSheet.create({
  choices: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 16 },
  choice: { width: "47%", borderRadius: CARD_RADIUS },
  choiceFrame: { flexDirection: "row", borderRadius: CARD_RADIUS, overflow: "hidden" },
  check: { position: "absolute", right: 6, top: 6, borderRadius: 11 },
  preview: { flex: 1, height: PREVIEW_HEIGHT, overflow: "hidden", padding: 10, gap: 6 },
  previewTitle: { height: 14, width: "60%", borderRadius: 4 },
  previewCard: { flex: 1, borderRadius: 8, borderWidth: 1, padding: 6, gap: 4 },
  previewLine: { height: 6, width: "80%", borderRadius: 3 },
  previewAccent: { height: 10, width: 28, borderRadius: 5 },
});

export function General({ focus }: FocusParams) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { settings } = useUiState();
  const systemDark = useColorScheme() === "dark";
  const pair = SYSTEM_THEMES[settings.system_theme_pair];
  return (
    <Page testID="phone-settings-general" gap={28} focus={focus}>
      <Part id="interface" title={t(partLabel("interface", "phone"))}>
        <Section title={t("settings.general.language")} footer={t("settings.general.languageHelp")}>
          <Anchor id="locale">
            <View
              testID="locale-options"
              accessibilityRole="radiogroup"
              accessibilityLabel={t("settings.general.language")}>
              <Rows>
                {LOCALE_SETTINGS.map((locale) => (
                  <RadioButton.Item
                    key={locale}
                    testID={`locale-${locale}`}
                    value={locale}
                    label={localeLabel(locale, t)}
                    status={settings.locale === locale ? "checked" : "unchecked"}
                    onPress={() => {
                      void backend.invoke("settings_set_locale", { locale });
                    }}
                  />
                ))}
              </Rows>
            </View>
          </Anchor>
        </Section>
        <Section title={t("settings.appearance.themeGroup")}>
          <Anchor id="follow_system">
            <SwitchRow
              icon="theme-light-dark"
              title={t("settings.appearance.followSystem")}
              description={t("settings.appearance.followSystemHelp", {
                light: t(`theme.name.${pair.light}`),
                dark: t(`theme.name.${pair.dark}`),
                scheme: t(`settings.appearance.scheme.${systemDark ? "dark" : "light"}`),
              })}
              value={settings.follow_system_theme}
              onValueChange={(followSystem) => {
                void backend.invoke("settings_set_theme", { theme: settings.theme, followSystem });
              }}
              testID="follow-system-theme"
            />
          </Anchor>
          <RowDivider />
          <Anchor id="theme" style={{ padding: 16 }}>
            <ThemePicker />
          </Anchor>
        </Section>
      </Part>
    </Page>
  );
}
