import {
  SYSTEM_THEME_PAIRS,
  type SystemThemePair,
  type ThemeId,
  themeName,
  themeSubtitle,
} from "@voltip/shared";
import { cx } from "../cx";
import { useI18n } from "../i18n/I18nProvider";
import { SYSTEM_THEMES, isDarkTheme, isGlassTheme } from "../theme";
import { Icon } from "./Icon";
import { PreviewTile } from "./PreviewTile";

/** A small window painted with `theme`'s own tokens (`data-theme` on it): its canvas with the
 *  lights, the floating sidebar and a panel. It takes the width of what holds it. */
export function ThemePreview({ theme, className }: { theme: ThemeId; className?: string }) {
  return (
    <span
      aria-hidden
      data-theme={theme}
      className={cx(
        "app-canvas flex h-[92px] min-w-0 overflow-hidden [background-attachment:scroll]",
        className,
      )}>
      <span className="m-1.5 mr-0 flex w-7 flex-col gap-1 rounded-[7px] border border-sidebar-edge bg-sidebar p-1">
        <span className="h-1.5 w-full rounded-[2px] bg-accent-soft" />
        <span className="h-1 w-3.5 rounded-pill bg-led-off" />
        <span className="h-1 w-3 rounded-pill bg-led-off" />
      </span>
      <span className="flex min-w-0 flex-1 items-center p-2">
        <span className="flex w-full min-w-0 flex-col gap-2 rounded-[9px] border border-panel-edge bg-panel p-2.5 shadow-panel">
          <span className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full bg-fn-talk" />
            <span className="h-1 w-1/2 rounded-pill bg-fg" />
          </span>
          <span className="h-1 w-4/5 rounded-pill bg-fg-subtle" />
          <span className="flex items-center gap-1">
            <span className="h-2.5 w-6 rounded-[4px] bg-primary" />
            <span className="h-2.5 w-4 rounded-[4px] bg-fn-translate-soft" />
            <span className="h-2.5 w-4 rounded-[4px] bg-fn-polish-soft" />
          </span>
        </span>
      </span>
    </span>
  );
}

/** A theme at the size of a menu row's mark: its canvas with its accent on it. */
export function ThemeSwatch({ theme }: { theme: ThemeId }) {
  return (
    <span
      aria-hidden
      data-theme={theme}
      className="app-canvas flex size-[18px] shrink-0 items-end justify-end rounded-[5px] border border-line p-[2px] [background-attachment:scroll]">
      <span className="size-2 rounded-full bg-primary" />
    </span>
  );
}

export interface ThemeTileProps {
  theme: ThemeId;
  selected: boolean;
  onSelect: (theme: ThemeId) => void;
  disabled?: boolean;
  /** Right of the name; without one, whether the theme is light or dark, glass or opaque. */
  caption?: string;
}

/** One theme to choose: its preview, a sun or a moon, and its name. */
export function ThemeTile({ theme, selected, onSelect, disabled, caption }: ThemeTileProps) {
  const { locale } = useI18n();
  return (
    <PreviewTile
      name={themeName(theme, locale)}
      caption={caption ?? themeSubtitle(theme, locale)}
      selected={selected}
      disabled={disabled}
      onSelect={() => {
        onSelect(theme);
      }}
      glyph={<Icon name={isDarkTheme(theme) ? "moon" : "sun"} size={14} />}>
      <ThemePreview theme={theme} className="flex-1" />
    </PreviewTile>
  );
}

export interface ThemePairTileProps {
  pair: SystemThemePair;
  selected: boolean;
  onSelect: (pair: SystemThemePair) => void;
  caption?: string;
}

/** The two themes that following the system switches between: both previews in one choice. */
export function ThemePairTile({ pair, selected, onSelect, caption }: ThemePairTileProps) {
  const { t, locale } = useI18n();
  const { light, dark } = SYSTEM_THEMES[pair];
  return (
    <PreviewTile
      name={t("settings.appearance.pairName", {
        light: themeName(light, locale),
        dark: themeName(dark, locale),
      })}
      caption={caption}
      selected={selected}
      onSelect={() => {
        onSelect(pair);
      }}
      glyph={
        <>
          <Icon name="sun" size={14} />
          <Icon name="moon" size={14} />
        </>
      }>
      <ThemePreview theme={light} className="flex-1" />
      <ThemePreview theme={dark} className="flex-1" />
    </PreviewTile>
  );
}

export interface ThemePickerProps {
  /** The theme on screen. */
  theme: ThemeId;
  /** 跟随系统 is on: the choice is a pair rather than one theme. */
  following: boolean;
  pair: SystemThemePair;
  /** One theme, which ends following the system. */
  onTheme: (theme: ThemeId) => void;
  onPair: (pair: SystemThemePair) => void;
}

/** The themes without a counterpart of the other brightness. */
const SINGLE_THEMES = ["warm", "graphite"] as const satisfies readonly ThemeId[];

/** Pairs side by side where two fit, one under the other where they do not. */
const PICKER_GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-x-card gap-y-5";

/** 主题 of 通用与外观: every theme as a tile, side by side with its counterpart. While following the
 *  system, the pairs are what is chosen; 暖纸 and 石墨 have no counterpart, so choosing one of them
 *  ends it, as the line beside them says. */
export function ThemePicker({ theme, following, pair, onTheme, onPair }: ThemePickerProps) {
  const { t } = useI18n();
  const first = SYSTEM_THEME_PAIRS[0];
  return (
    <div
      role="radiogroup"
      aria-label={t(
        following ? "settings.appearance.systemPair" : "settings.appearance.themeGroup",
      )}
      className="flex flex-col gap-5">
      <div role="presentation" data-setting="system_pair" className={PICKER_GRID}>
        {SYSTEM_THEME_PAIRS.map((id) =>
          following ? (
            <ThemePairTile
              key={id}
              pair={id}
              selected={pair === id}
              onSelect={onPair}
              caption={[
                ...(id === first ? [t("settings.appearance.defaultCaption")] : []),
                t(isGlassTheme(SYSTEM_THEMES[id].light) ? "theme.kind.glass" : "theme.kind.opaque"),
              ].join(" · ")}
            />
          ) : (
            <div key={id} role="presentation" className="grid grid-cols-2 gap-3">
              {[SYSTEM_THEMES[id].light, SYSTEM_THEMES[id].dark].map((one) => (
                <ThemeTile key={one} theme={one} selected={theme === one} onSelect={onTheme} />
              ))}
            </div>
          ),
        )}
      </div>
      <div role="presentation" className={PICKER_GRID}>
        <div role="presentation" className="grid grid-cols-2 gap-3">
          {SINGLE_THEMES.map((id) => (
            <ThemeTile
              key={id}
              theme={id}
              selected={!following && theme === id}
              onSelect={onTheme}
            />
          ))}
        </div>
        {following && (
          <p className="self-center text-aux text-fg-muted">
            {t("settings.appearance.leavesSystem")}
          </p>
        )}
      </div>
    </div>
  );
}
