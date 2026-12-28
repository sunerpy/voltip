import { LOCALE_SETTINGS, localeLabel } from "@voltip/shared";
import {
  Icon,
  Logo,
  Menu,
  SIDEBAR_FOOTER_BUTTON_CLASS,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";

/** The mark at the left of the setup guide's strip, where the sidebar has it otherwise, and what
 *  this is. */
export function GuideBrand() {
  const { t } = useI18n();
  return (
    <span className="flex items-center gap-2.5 pl-3" data-testid="guide-brand">
      <Logo size={24} />
      <span className="text-section font-semibold text-fg">Voltip</span>
      <span aria-hidden className="text-body text-fg-muted">
        {t("onboarding.guide")}
      </span>
    </span>
  );
}

/** The interface language, changed in place: each language in its own words. */
export function LanguageMenu() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { locale } = useUiState().settings;
  const name = t("settings.general.language");
  const label = `${name} · ${localeLabel(locale, t)}`;
  return (
    <span data-endonyms="" className="flex">
      <Menu
        data-testid="language-menu"
        label={name}
        triggerLabel={label}
        title={label}
        align="end"
        triggerClassName={SIDEBAR_FOOTER_BUTTON_CLASS}
        trigger={<Icon name="globe" size={18} />}
        sections={[
          {
            items: LOCALE_SETTINGS.map((value) => ({
              kind: "radio" as const,
              id: value,
              label: localeLabel(value, t),
              checked: value === locale,
            })),
          },
        ]}
        onSelect={(id) => {
          const next = LOCALE_SETTINGS.find((value) => value === id);
          if (next !== undefined && next !== locale)
            void backend.invoke("settings_set_locale", { locale: next });
        }}
      />
    </span>
  );
}
