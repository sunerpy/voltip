import { type Settings, type ThemeId, defaultOverlayStyle, themeName } from "@voltip/shared";
import {
  ACCENT_IDS,
  Button,
  DEFAULT_THEME,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  IconButton,
  SYSTEM_THEMES,
  Segmented,
  SettingsAdvanced,
  SettingsPart,
  SettingsRows,
  Slider,
  StatusRow,
  ThemePicker,
  ThemeSwatch,
  Toggle,
  isGlassTheme,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  DEFAULT_LOCAL_APPEARANCE,
  type LocalAppearance,
  useAppearance,
} from "../../app/appearance";
import { SettingDetails } from "./SettingDetails";
import { useShell } from "../../app/shell-context";

/** What the core keeps of the look. */
type Look = Pick<
  Settings,
  | "theme"
  | "follow_system_theme"
  | "system_theme_pair"
  | "overlay"
  | "overlay_position"
  | "overlay_style"
>;

const DEFAULT_LOOK: Look = {
  theme: DEFAULT_THEME,
  follow_system_theme: false,
  system_theme_pair: "light",
  overlay: "bottom",
};

/** The theme: 跟随系统, then every theme side by side with its counterpart, or, while following the
 *  system, the pair to switch between (`settings_set_theme`, `settings_set_system_theme_pair`); the
 *  glass themes' transparency, kept on this computer; 更多选项 holds the accent. */
export function ThemeRows() {
  const { backend } = useBackend();
  const { settings } = useUiState();
  const appearance = useAppearance();
  const shell = useShell();
  const { t, locale } = useI18n();
  const following = settings.follow_system_theme;
  const pair = SYSTEM_THEMES[settings.system_theme_pair];
  const scheme = appearance.systemDark ? "dark" : "light";
  const glass = isGlassTheme(appearance.resolvedTheme);
  const setTheme = (theme: ThemeId, followSystem: boolean) => {
    void backend.invoke("settings_set_theme", { theme, followSystem });
  };
  return (
    <>
      <SettingsRows>
        <StatusRow
          icon="sun"
          anchor="follow_system"
          label={t("settings.appearance.followSystem")}
          help={t("settings.appearance.followSystemHelp", {
            light: themeName(pair.light, locale),
            dark: themeName(pair.dark, locale),
            scheme: t(`settings.appearance.scheme.${scheme}`),
          })}
          note={following ? `prefers-color-scheme: ${scheme}` : undefined}>
          <Toggle
            checked={following}
            ariaLabel={t("settings.appearance.followSystem")}
            onChange={(next) => {
              setTheme(settings.theme, next);
            }}
            label={following ? t("settings.appearance.followingNow") : undefined}
          />
        </StatusRow>
        <SettingDetails
          icon="palette"
          title={t("settings.appearance.themeGroup")}
          anchor="theme"
          help={t("settings.themeHelp")}
          value={
            <span className="flex min-w-0 items-center gap-2">
              <ThemeSwatch theme={appearance.resolvedTheme} />
              {following
                ? t("settings.appearance.followingSystem", {
                    theme: themeName(appearance.resolvedTheme, locale),
                  })
                : themeName(appearance.resolvedTheme, locale)}
            </span>
          }>
          <p className="mb-3 text-aux text-fg-muted">{t("settings.appearance.themeLede")}</p>
          <ThemePicker
            theme={appearance.resolvedTheme}
            following={following}
            pair={settings.system_theme_pair}
            onPair={(next) => {
              void backend.invoke("settings_set_system_theme_pair", { pair: next });
            }}
            onTheme={(theme) => {
              const previous = settings.theme;
              setTheme(theme, false);
              shell.toast({
                message: t("settings.appearance.themeSwitched", {
                  theme: themeName(theme, locale),
                }),
                duration: 5000,
                action: {
                  label: t("settings.appearance.undo"),
                  onClick: () => {
                    setTheme(previous, following);
                  },
                },
              });
            }}
          />
        </SettingDetails>
        <StatusRow
          icon="eye"
          anchor="glass_transparency"
          label={t("settings.appearance.glass")}
          help={t("settings.appearance.glassHelp")}>
          <Slider
            label={t("settings.appearance.glass")}
            value={appearance.local.glassTransparency}
            step={5}
            readout={`${appearance.local.glassTransparency}%`}
            low={t("settings.appearance.glassSolid")}
            high={t("settings.appearance.glassClear")}
            disabled={!glass}
            onChange={(glassTransparency) => {
              appearance.setLocal({ glassTransparency });
            }}
          />
        </StatusRow>
      </SettingsRows>
      <SettingsAdvanced
        label={t("settings.appearance.accent")}
        summary={t(`settings.appearance.accentName.${appearance.local.accent}`)}
        data-testid="interface-advanced">
        <SettingsRows>
          <StatusRow
            icon="palette"
            label={t("settings.appearance.accent")}
            help={t("settings.appearance.accentHelp")}
            anchor="accent"
            data-testid="accent-row">
            {/* Each swatch paints the accent that choice gives the current theme, through the
              tokens (no colour literals here); 跟随主题 is half accent, half its soft tint, or it
              would look the same as the colour the theme happens to have. */}
            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
              <div
                role="radiogroup"
                aria-label={t("settings.appearance.accentGroup")}
                className="flex flex-wrap justify-end gap-1.5">
                {ACCENT_IDS.map((id) => {
                  const chosen = appearance.local.accent === id;
                  const name = t(`settings.appearance.accentName.${id}`);
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={chosen}
                      aria-label={name}
                      title={name}
                      data-accent={id}
                      data-theme={appearance.resolvedTheme}
                      onClick={() => {
                        appearance.setLocal({ accent: id });
                      }}
                      className={`flex h-7 w-7 items-center justify-center rounded-full bg-transparent ${chosen ? "hairline border-fg" : ""}`}>
                      <span
                        className={`flex size-[18px] overflow-hidden rounded-full bg-accent ${id === "default" ? "justify-end" : ""}`}
                        data-split={id === "default" ? "" : undefined}
                        aria-hidden>
                        {id === "default" && <span className="h-full w-1/2 bg-accent-soft" />}
                      </span>
                    </button>
                  );
                })}
              </div>
              <span
                aria-hidden
                className="min-w-14 text-aux text-fg-muted"
                data-testid="accent-name">
                {t(`settings.appearance.accentName.${appearance.local.accent}`)}
              </span>
            </div>
          </StatusRow>
        </SettingsRows>
      </SettingsAdvanced>
    </>
  );
}

/** 窗口显示, kept on this computer; 更多选项 holds 减少动效. */
export function DisplayPart() {
  const appearance = useAppearance();
  const { t } = useI18n();
  return (
    <SettingsPart id="display" title={t("settings.part.display")}>
      <SettingsRows>
        <StatusRow
          icon="text"
          anchor="font_size"
          label={t("settings.appearance.fontSize")}
          help={t("settings.appearance.fontSizeHelp")}>
          <div className="flex items-center gap-1 rounded-control border border-line bg-float p-0.5">
            <IconButton
              icon="minus"
              label={t("settings.appearance.fontSmaller")}
              disabled={appearance.local.fontSizePx <= FONT_SIZE_MIN}
              onClick={() => {
                appearance.setLocal({ fontSizePx: appearance.local.fontSizePx - 1 });
              }}
            />
            <span
              className="tabular-nums w-14 text-center text-body text-fg"
              data-testid="font-size">
              {appearance.local.fontSizePx} px
            </span>
            <IconButton
              icon="plus"
              label={t("settings.appearance.fontLarger")}
              disabled={appearance.local.fontSizePx >= FONT_SIZE_MAX}
              onClick={() => {
                appearance.setLocal({ fontSizePx: appearance.local.fontSizePx + 1 });
              }}
            />
          </div>
        </StatusRow>
        <StatusRow
          icon="grid"
          anchor="density"
          label={t("settings.appearance.density")}
          help={t("settings.appearance.densityHelp")}>
          <Segmented
            label={t("settings.appearance.density")}
            value={appearance.local.density}
            onChange={(density) => {
              appearance.setLocal({ density });
            }}
            options={[
              { value: "compact", label: t("settings.appearance.compact") },
              { value: "default", label: t("settings.appearance.default") },
            ]}
          />
        </StatusRow>
        <StatusRow
          icon="sliders"
          anchor="title_bar_switches"
          label={t("settings.appearance.titleBarSwitches")}
          help={t("settings.appearance.titleBarSwitchesHelp")}>
          <Toggle
            checked={appearance.local.titleBarSwitches}
            ariaLabel={t("settings.appearance.titleBarSwitches")}
            onChange={(titleBarSwitches) => {
              appearance.setLocal({ titleBarSwitches });
            }}
          />
        </StatusRow>
      </SettingsRows>
      <SettingsAdvanced
        label={t("settings.appearance.reduceMotion")}
        summary={
          appearance.systemReducedMotion
            ? t("settings.appearance.systemOn")
            : t(appearance.local.reduceMotion ? "common.on" : "common.off")
        }
        data-testid="display-advanced">
        <SettingsRows>
          <StatusRow
            icon="wave"
            anchor="reduce_motion"
            label={t("settings.appearance.reduceMotion")}
            help={t("settings.appearance.reduceMotionHelp")}
            note={appearance.systemReducedMotion ? t("settings.appearance.systemOn") : undefined}>
            <Toggle
              checked={appearance.local.reduceMotion}
              ariaLabel={t("settings.appearance.reduceMotion")}
              onChange={(reduceMotion) => {
                appearance.setLocal({ reduceMotion });
              }}
            />
          </StatusRow>
        </SettingsRows>
      </SettingsAdvanced>
    </SettingsPart>
  );
}

/** The last row of 通用与外观: everything about the look back to its defaults, the pill's included.
 *  撤销 in the notice puts it all back as it was. */
export function RestoreAppearance() {
  const { backend } = useBackend();
  const { settings } = useUiState();
  const appearance = useAppearance();
  const shell = useShell();
  const { t } = useI18n();
  const apply = (local: LocalAppearance, look: Look) => {
    appearance.setLocal(local);
    void backend.invoke("settings_set_system_theme_pair", { pair: look.system_theme_pair });
    void backend.invoke("settings_set_theme", {
      theme: look.theme,
      followSystem: look.follow_system_theme,
    });
    void backend.invoke("settings_set_overlay", {
      placement: look.overlay,
      ...(look.overlay_position === undefined ? {} : { position: look.overlay_position }),
    });
    void backend.invoke("settings_set_overlay_style", {
      style: look.overlay_style ?? defaultOverlayStyle(),
    });
  };
  return (
    <SettingsRows>
      <StatusRow
        icon="refresh"
        anchor="restore_appearance"
        label={t("settings.appearance.restoreTitle")}
        help={t("settings.appearance.restoreHelp")}
        data-testid="restore-appearance">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const before = { local: appearance.local, look: settings };
            apply(DEFAULT_LOCAL_APPEARANCE, DEFAULT_LOOK);
            shell.toast({
              message: t("settings.appearance.restored"),
              duration: 8000,
              action: {
                label: t("settings.appearance.undo"),
                onClick: () => {
                  apply(before.local, before.look);
                },
              },
            });
          }}>
          {t("settings.appearance.restore")}
        </Button>
      </StatusRow>
    </SettingsRows>
  );
}
