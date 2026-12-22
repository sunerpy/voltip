// 设置 › 通用与外观 (docs/mobile-rn.md §5): the interface language and the theme, the settings the
// desktop's page of the same name writes (`settings_set_locale`, `settings_set_theme`). Each theme
// is shown as a small preview in its own colours.
import { LOCALE_SETTINGS, THEME_IDS, type ThemeId, localeLabel, partLabel } from "@voltip/shared";
import { View, useColorScheme } from "react-native";
import { Icon, RadioButton, Text, TouchableRipple } from "react-native-paper";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import type { FocusParams } from "../../routes";
import { themeId, themePreview } from "../../theme/themes";
import { Anchor } from "../../ui/anchors";
import { CARD_RADIUS, Page, Part, Rows, Section, SwitchRow, useAppTheme } from "../../ui/kit";

function ThemeTile({
  id,
  selected,
  disabled,
  caption,
  onSelect,
}: {
  id: ThemeId;
  selected: boolean;
  disabled: boolean;
  caption: string;
  onSelect: () => void;
}) {
  const theme = useAppTheme();
  const tokens = themePreview(id);
  return (
    <TouchableRipple
      testID={`theme-${id}`}
      disabled={disabled}
      onPress={onSelect}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={caption}
      style={{ width: "47%", borderRadius: CARD_RADIUS, opacity: disabled && !selected ? 0.5 : 1 }}
      borderless>
      <View style={{ gap: 8 }}>
        <View
          style={{
            height: 96,
            borderRadius: CARD_RADIUS,
            borderWidth: selected ? 3 : 1,
            borderColor: selected ? theme.colors.primary : theme.colors.outlineVariant,
            backgroundColor: tokens.page,
            padding: 10,
            gap: 6,
          }}>
          <View style={{ height: 14, width: "60%", borderRadius: 4, backgroundColor: tokens.fg }} />
          <View
            style={{
              flex: 1,
              borderRadius: 8,
              backgroundColor: tokens.card,
              borderWidth: 1,
              borderColor: tokens.border,
              padding: 6,
              gap: 4,
            }}>
            <View
              style={{ height: 6, width: "80%", borderRadius: 3, backgroundColor: tokens.fgMuted }}
            />
            <View
              style={{ height: 10, width: 36, borderRadius: 5, backgroundColor: tokens.accent }}
            />
          </View>
          {selected && (
            <View style={{ position: "absolute", right: 8, top: 8 }}>
              <Icon source="check-circle" size={22} color={theme.colors.primary} />
            </View>
          )}
        </View>
        <Text variant="labelLarge" style={{ textAlign: "center" }}>
          {caption}
        </Text>
      </View>
    </TouchableRipple>
  );
}

export function General({ focus }: FocusParams) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { settings } = useUiState();
  const systemDark = useColorScheme() === "dark";
  const shown = themeId(settings, systemDark);
  const setTheme = (theme: ThemeId, followSystem: boolean) => {
    void backend.invoke("settings_set_theme", { theme, followSystem });
  };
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
          <Anchor id="theme" style={{ padding: 16 }}>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={t("settings.appearance.themeGroup")}
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "space-between",
                rowGap: 16,
              }}>
              {THEME_IDS.map((id) => (
                <ThemeTile
                  key={id}
                  id={id}
                  selected={shown === id}
                  disabled={settings.follow_system_theme}
                  caption={
                    id === "glass" ? t("settings.appearance.defaultCaption") : t(`theme.name.${id}`)
                  }
                  onSelect={() => {
                    setTheme(id, false);
                  }}
                />
              ))}
            </View>
          </Anchor>
        </Section>
        <Section>
          <Anchor id="follow_system">
            <SwitchRow
              icon="theme-light-dark"
              title={t("settings.appearance.followSystem")}
              description={t("settings.appearance.followSystemHelp", {
                scheme: t(`settings.appearance.scheme.${systemDark ? "dark" : "light"}`),
              })}
              value={settings.follow_system_theme}
              onValueChange={(follow) => {
                setTheme(settings.theme, follow);
              }}
              testID="follow-system-theme"
            />
          </Anchor>
        </Section>
      </Part>
    </Page>
  );
}
