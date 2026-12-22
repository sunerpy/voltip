import {
  LOCALE_SETTINGS,
  type LocaleSetting,
  type ThemeId,
  localeLabel,
  themeName,
} from "@voltip/shared";
import {
  Card,
  SYSTEM_THEMES,
  Segmented,
  SettingsSection,
  StatusRow,
  ThemePicker,
  Toggle,
  systemPrefersDark,
  resolveTheme,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { TOUCH_TOGGLE } from "../app/phone-ui";

/** 外观与语言 on the phone: the interface language and the theme, the same settings the desktop's
 *  通用 and 外观 write (`settings_set_locale`, `settings_set_theme`,
 *  `settings_set_system_theme_pair`), laid out as its sections. */
export function Appearance() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { settings } = useUiState();
  const systemDark = systemPrefersDark();
  const shown = resolveTheme(settings, systemDark);
  const pair = SYSTEM_THEMES[settings.system_theme_pair];
  const setTheme = (theme: ThemeId, followSystem: boolean) => {
    void backend.invoke("settings_set_theme", { theme, followSystem });
  };
  return (
    <div className="flex flex-col gap-6 p-4" data-testid="phone-appearance">
      <SettingsSection
        title={t("settings.general.language")}
        description={t("settings.general.languageHelp")}>
        <Segmented<LocaleSetting>
          label={t("settings.general.language")}
          value={settings.locale}
          onChange={(chosen) => {
            void backend.invoke("settings_set_locale", { locale: chosen });
          }}
          options={LOCALE_SETTINGS.map((value) => ({ value, label: localeLabel(value, t) }))}
          className="grid! h-auto! w-full grid-cols-2 gap-1 [&>button]:min-h-11 [&>button]:wrap-anywhere [&>button]:whitespace-normal"
        />
      </SettingsSection>
      <SettingsSection title={t("settings.appearance.themeGroup")}>
        <Card padding="none" className="px-4">
          <StatusRow
            label={t("settings.appearance.followSystem")}
            help={t("settings.appearance.followSystemHelp", {
              light: themeName(pair.light, locale),
              dark: themeName(pair.dark, locale),
              scheme: t(`settings.appearance.scheme.${systemDark ? "dark" : "light"}`),
            })}>
            <Toggle
              checked={settings.follow_system_theme}
              className={TOUCH_TOGGLE}
              ariaLabel={t("settings.appearance.followSystem")}
              onChange={(follow) => {
                setTheme(settings.theme, follow);
              }}
              label={
                settings.follow_system_theme ? t("settings.appearance.followingNow") : undefined
              }
            />
          </StatusRow>
        </Card>
        <Card>
          <ThemePicker
            theme={shown}
            following={settings.follow_system_theme}
            pair={settings.system_theme_pair}
            onTheme={(theme) => {
              setTheme(theme, false);
            }}
            onPair={(next) => {
              void backend.invoke("settings_set_system_theme_pair", { pair: next });
            }}
          />
        </Card>
      </SettingsSection>
    </div>
  );
}
