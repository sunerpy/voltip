import {
  SYSTEM_THEME_PAIRS,
  type SystemThemePair,
  type ThemeId,
  themeName,
  themeSubtitle,
} from "@voltip/shared";
import type { ReactNode } from "react";
import { cx } from "../cx";
import { useI18n } from "../i18n/I18nProvider";
import { SYSTEM_THEMES, isDarkTheme } from "../theme";
import { Icon } from "./Icon";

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

interface TileFrameProps {
  name: string;
  caption: ReactNode;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  /** What stands before the name: a sun, a moon, or both for a pair. */
  glyph: ReactNode;
  children: ReactNode;
}

/** One radio: the preview in a frame, the accent's ring and a check while it is chosen, and the
 *  name with its caption under it. */
function TileFrame({
  name,
  caption,
  selected,
  disabled = false,
  onSelect,
  glyph,
  children,
}: TileFrameProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={name}
      disabled={disabled}
      onClick={onSelect}
      className={cx(
        "group flex w-full min-w-0 flex-col gap-2 rounded-inner text-left",
        disabled && "cursor-not-allowed opacity-50",
      )}>
      <span
        className={cx(
          "relative flex w-full overflow-hidden rounded-inner border transition-colors",
          selected
            ? "border-accent-text ring-1 ring-accent-text"
            : "border-line group-enabled:group-hover:border-fg-subtle",
        )}>
        {children}
        {selected && (
          <span className="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-primary text-primary-fg">
            <Icon name="check" size={10} strokeWidth={3} />
          </span>
        )}
      </span>
      <span className="flex w-full min-w-0 items-center gap-1.5 px-0.5">
        <span className="flex shrink-0 text-fg-muted">{glyph}</span>
        <span className="min-w-0 truncate text-control font-medium text-fg">{name}</span>
        <span className="ml-auto shrink-0 text-caption text-fg-muted">{caption}</span>
      </span>
    </button>
  );
}

export interface ThemeTileProps {
  theme: ThemeId;
  selected: boolean;
  onSelect: (theme: ThemeId) => void;
  disabled?: boolean;
  /** Right of the name; the theme's own subtitle without one. */
  caption?: string;
}

/** One theme to choose: its preview, a sun or a moon, and its name. */
export function ThemeTile({ theme, selected, onSelect, disabled, caption }: ThemeTileProps) {
  const { locale } = useI18n();
  return (
    <TileFrame
      name={themeName(theme, locale)}
      caption={caption ?? themeSubtitle(theme, locale)}
      selected={selected}
      disabled={disabled}
      onSelect={() => {
        onSelect(theme);
      }}
      glyph={<Icon name={isDarkTheme(theme) ? "moon" : "sun"} size={14} />}>
      <ThemePreview theme={theme} className="flex-1" />
    </TileFrame>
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
    <TileFrame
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
    </TileFrame>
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
 *  ends it, as their caption says. */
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
              caption={id === first ? t("settings.appearance.defaultCaption") : undefined}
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
              caption={t(
                isDarkTheme(id) ? "settings.appearance.darkOnly" : "settings.appearance.lightOnly",
              )}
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
