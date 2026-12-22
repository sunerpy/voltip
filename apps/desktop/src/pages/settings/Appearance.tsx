import {
  type OverlayPlacement,
  type ThemeId,
  defaultOverlayStyle,
  overlayStyleRows,
  overlayStyleSchema,
  themeName,
} from "@voltip/shared";
import {
  ACCENT_IDS,
  Button,
  DEFAULT_THEME,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  GLASS_TRANSPARENCY_DEFAULT,
  IconButton,
  Keycaps,
  LampText,
  SYSTEM_THEMES,
  Segmented,
  Select,
  SettingsAdvanced,
  SettingsPart,
  SettingsRows,
  SettingsSection,
  Slider,
  StatusRow,
  ThemePicker,
  Toggle,
  isGlassTheme,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useAppearance } from "../../app/appearance";
import { useShell } from "../../app/shell-context";
import { entryLatencyMs } from "../../features/history/stats";
import { useOverlayMovable } from "../../features/overlay/usePillDrag";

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
      <SettingsSection
        title={t("settings.appearance.themeGroup")}
        description={t("settings.appearance.themeLede")}
        anchor="theme"
        aside={
          following ? (
            <span className="text-caption text-fg-subtle">
              {t("settings.appearance.followingSystem", {
                theme: themeName(appearance.resolvedTheme, locale),
              })}
            </span>
          ) : undefined
        }>
        <SettingsRows>
          <StatusRow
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
        </SettingsRows>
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
        <SettingsRows>
          <StatusRow
            anchor="glass_transparency"
            label={t("settings.appearance.glass")}
            help={t("settings.appearance.glassHelp")}>
            <Slider
              label={t("settings.appearance.glass")}
              value={appearance.local.glassTransparency}
              step={5}
              low={t("settings.appearance.glassSolid")}
              high={t("settings.appearance.glassClear")}
              disabled={!glass}
              onChange={(glassTransparency) => {
                appearance.setLocal({ glassTransparency });
              }}
            />
          </StatusRow>
        </SettingsRows>
      </SettingsSection>
      <SettingsAdvanced
        summary={`${t("settings.appearance.accent")} ${t(`settings.appearance.accentName.${appearance.local.accent}`)}`}
        data-testid="interface-advanced">
        <SettingsRows>
          <StatusRow
            label={t("settings.appearance.accent")}
            help={t("settings.appearance.accentHelp")}
            anchor="accent"
            data-testid="accent-row">
            {/* Each swatch paints the accent that choice gives the current theme, through the
              tokens (no colour literals here). */}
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
                    <span className="h-[18px] w-[18px] rounded-full bg-accent" aria-hidden />
                  </button>
                );
              })}
            </div>
          </StatusRow>
        </SettingsRows>
      </SettingsAdvanced>
    </>
  );
}

/** 字号与密度, kept on this computer; 更多选项 holds 减少动效 and a strip with live values that puts
 *  the appearance back to its defaults. */
export function DisplayPart() {
  const { backend } = useBackend();
  const { settings, engines, history_recent: history } = useUiState();
  // The preview strip draws the theme over live values: readiness, the hotkey, the last latency.
  const last = history[0];
  const appearance = useAppearance();
  const { t } = useI18n();
  return (
    <SettingsPart id="display" title={t("settings.part.display")}>
      <SettingsRows>
        <StatusRow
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
      </SettingsRows>
      <SettingsAdvanced
        summary={t("settings.appearance.reduceMotion")}
        data-testid="display-advanced">
        <SettingsRows>
          <StatusRow
            anchor="reduce_motion"
            label={t("settings.appearance.reduceMotion")}
            help={t("settings.appearance.reduceMotionHelp")}
            note={appearance.systemReducedMotion ? t("settings.appearance.systemOn") : undefined}>
            <Toggle
              checked={appearance.local.reduceMotion || appearance.systemReducedMotion}
              disabled={appearance.systemReducedMotion}
              ariaLabel={t("settings.appearance.reduceMotion")}
              onChange={(reduceMotion) => {
                appearance.setLocal({ reduceMotion });
              }}
            />
          </StatusRow>
        </SettingsRows>
        <div
          className="flex min-h-16 flex-wrap items-center gap-x-6 gap-y-2 rounded-inner border border-line bg-inner px-4 py-3"
          data-testid="preview-strip">
          <span className="eyebrow">{t("settings.appearance.preview")}</span>
          <LampText tone={engines.asr_ready ? "ok" : "warn"}>
            {engines.asr_ready ? t("settings.appearance.ready") : t("settings.appearance.notReady")}
          </LampText>
          <Keycaps keys={settings.hotkey.replaceAll("+", " ")} />
          <span
            className="tabular-nums ml-auto text-caption text-fg-muted"
            data-testid="preview-latency">
            {last === undefined
              ? t("settings.appearance.previewNoLatency")
              : t("settings.appearance.previewLatency", { ms: entryLatencyMs(last) })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              appearance.setLocal({
                density: "default",
                fontSizePx: 14,
                glassTransparency: GLASS_TRANSPARENCY_DEFAULT,
                reduceMotion: false,
              });
              void backend.invoke("settings_set_system_theme_pair", { pair: "glass" });
              void backend.invoke("settings_set_theme", {
                theme: DEFAULT_THEME,
                followSystem: false,
              });
              void backend.invoke("settings_set_overlay", { placement: "bottom" });
              void backend.invoke("settings_set_overlay_style", { style: defaultOverlayStyle() });
            }}>
            {t("settings.appearance.restore")}
          </Button>
        </div>
      </SettingsAdvanced>
    </SettingsPart>
  );
}

/** 悬浮窗: where the pill shows, or that it does not. The placement is a core setting: the desktop
 *  shell places (or hides) the window. Choosing one also clears the place the pill was dragged to
 *  (docs/dictation.md §38). */
export function OverlayPart() {
  const { backend } = useBackend();
  const { settings } = useUiState();
  const { t } = useI18n();
  const movable = useOverlayMovable(backend);
  const dragged = settings.overlay !== "off" && settings.overlay_position !== undefined;
  const style = settings.overlay_style ?? defaultOverlayStyle();
  const setOverlay = (placement: OverlayPlacement) => {
    void backend.invoke("settings_set_overlay", { placement });
  };
  return (
    <SettingsPart id="overlay" title={t("settings.part.overlay")}>
      <SettingsRows>
        <StatusRow
          anchor="overlay"
          label={t("settings.appearance.overlay")}
          help={t(
            movable ? "settings.appearance.overlayHelpMovable" : "settings.appearance.overlayHelp",
          )}>
          <Segmented<OverlayPlacement | "custom">
            label={t("settings.appearance.overlay")}
            value={dragged ? "custom" : settings.overlay}
            onChange={(placement) => {
              if (placement !== "custom") setOverlay(placement);
            }}
            options={[
              { value: "off", label: t("settings.appearance.overlayOff") },
              { value: "top", label: t("settings.appearance.overlayTop") },
              { value: "bottom", label: t("settings.appearance.overlayBottom") },
              // docs/dictation.md §38: only while the pill sits where it was dragged.
              ...(dragged
                ? [{ value: "custom" as const, label: t("settings.appearance.overlayCustom") }]
                : []),
            ]}
          />
        </StatusRow>
        {/* docs/dictation.md §39.6: the look is saved as a whole. */}
        {overlayStyleRows(style, t).map(({ field, label, options }) => (
          <StatusRow key={field} anchor={`overlay_${field}`} label={t(label)}>
            <Select
              size="sm"
              aria-label={t(label)}
              options={options}
              value={style[field]}
              onChange={(value) => {
                void backend.invoke("settings_set_overlay_style", {
                  style: overlayStyleSchema.parse({ ...style, [field]: value }),
                });
              }}
            />
          </StatusRow>
        ))}
      </SettingsRows>
    </SettingsPart>
  );
}
