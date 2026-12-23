import { THEME_IDS, type ThemeId } from "@voltip/shared";
import { useT } from "../i18n/I18nProvider";
import { Icon, type IconName } from "./Icon";
import { Menu } from "./Menu";
import { SIDEBAR_FOOTER_BUTTON_CLASS } from "./Sidebar";
import { ThemeSwatch } from "./ThemeTile";

/** A theme, or following the system's light / dark preference. */
export type ThemeChoice = ThemeId | "system";

/** The menu's order: following the system, then the glass themes in their pairs, then the others. */
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", ...THEME_IDS];

/** The choice after `choice` in the menu's order, wrapping around (the command palette's 下一个). */
export function nextThemeChoice(choice: ThemeChoice): ThemeChoice {
  const i = THEME_CHOICES.indexOf(choice);
  return THEME_CHOICES[(i + 1) % THEME_CHOICES.length] ?? "system";
}

const GLYPH: Record<ThemeChoice, IconName> = {
  system: "monitor",
  glass: "sky",
  glass_dark: "nightSky",
  dawn: "sunrise",
  dusk: "sunset",
  mint: "mist",
  deepsea: "waves",
  light: "sun",
  dark: "moon",
  warm: "paper",
  graphite: "carbon",
};

export interface ThemeSwitchProps {
  value: ThemeChoice;
  onChange: (choice: ThemeChoice) => void;
  /** Where the menu opens: above the button, which sits at the window's bottom edge, or under it. */
  side?: "top" | "bottom";
  align?: "start" | "end";
}

/** The theme button (the sidebar's footer, the setup guide's strip): the glyph of the current choice,
 *  opening a menu of every choice, each with its colours. Its name says the current choice, so the
 *  glyph alone never has to. */
export function ThemeSwitch({ value, onChange, side = "top", align }: ThemeSwitchProps) {
  const t = useT();
  const name = (choice: ThemeChoice) =>
    choice === "system" ? t("theme.followSystem") : t(`theme.name.${choice}`);
  const label = `${t("ui.themeSwitch.label")} · ${name(value)}`;
  return (
    <Menu
      data-testid="theme-switch"
      label={t("ui.themeSwitch.label")}
      triggerLabel={label}
      title={label}
      side={side}
      align={align}
      className="shrink-0"
      triggerClassName={SIDEBAR_FOOTER_BUTTON_CLASS}
      trigger={<Icon name={GLYPH[value]} size={18} />}
      sections={[
        {
          items: THEME_CHOICES.map((choice) => ({
            kind: "radio" as const,
            id: choice,
            label: name(choice),
            mark:
              choice === "system" ? (
                <span className="flex size-[18px] shrink-0 items-center justify-center text-fg-muted">
                  <Icon name={GLYPH.system} size={16} />
                </span>
              ) : (
                <ThemeSwatch theme={choice} />
              ),
            checked: choice === value,
          })),
        },
      ]}
      onSelect={(id) => {
        const choice = THEME_CHOICES.find((c) => c === id);
        if (choice !== undefined) onChange(choice);
      }}
    />
  );
}
