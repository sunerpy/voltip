import type { PointerEvent, ReactNode } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

/** Accessible name (and tooltip) of the command menu's button in the default locale; components
 *  read it through `useT()`, this constant stays for callers and tests. */
export const TITLE_BAR_SEARCH_LABEL = "搜索或输入命令 · Ctrl K";

/** Host platform as the desktop app resolves it (user agent first, core identity as the hint). */
export type TitleBarPlatform = "macos" | "windows" | "linux" | "unknown";

export interface TitleBarControls {
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  /** Touch / pen drag fallback: Tauri's injected drag script only listens to the mouse. */
  startDragging?: () => void;
}

export interface TitleBarProps {
  title: ReactNode;
  /** A strip just high enough for what is in it: the page says what it is by itself (home), and
   *  the title is there for assistive technology alone. */
  slim?: boolean;
  /** The line under the title: a summary of the page, or the speech model and microphone menus.
   *  The box does not clip, so a menu that opens from it is not cut off; the buttons truncate
   *  their own text. */
  subtitle?: ReactNode;
  /** Names the subtitle as a group when it holds controls (the switch menus). */
  subtitleLabel?: string;
  /** Opens the command menu, from a button before the title: for a window whose sidebar, and the
   *  search field in it, is hidden. */
  onSearch?: () => void;
  /** At the right end (the update badge, the AI 润色 chip); left of the window controls. It gives
   *  way before the title does, down to the least that is in it: that says what to leave out, by
   *  itself or by the width of the header (the size container `titlebar`). */
  right?: ReactNode;
  /** Before the title: the button that brings a hidden sidebar back. */
  left?: ReactNode;
  /** The bar starts at the window's left edge on macOS (no sidebar beside it): its content starts
   *  `TRAFFIC_LIGHTS_CLEARANCE` (100) px in, clear of the traffic lights. */
  trafficLights?: boolean;
  platform?: TitleBarPlatform;
  /** Window controls bound to the Tauri window. `null` / omitted (a plain browser: Vite dev,
   *  vitest) hides the buttons instead of drawing three dead ones. */
  controls?: TitleBarControls | null;
  /** Drives the maximize / restore icon and label; synced by the caller from the window. */
  maximized?: boolean;
  className?: string;
}

/** Elements the touch / pen drag fallback must leave alone (mirrors Tauri's drag.js exclusions). */
const INTERACTIVE = "a, button, input, select, textarea, label, summary, [role='button']";

/** The room kept for the three window controls beside a strip: 132 px, or what they take with a
 *  little air where the 字号 setting makes them wider (3 × 2.5 rem). */
const CONTROLS_ROOM = "pr-[max(132px,8rem)]";

const CONTROL =
  "inline-flex h-full w-10 items-center justify-center text-fg-subtle outline-none transition-colors hover:bg-field hover:text-fg focus-visible:bg-field focus-visible:text-fg";

/** The page header that *is* the window title bar: the page title over a one-line subtitle, the
 *  right slot (AI 润色) and, on Windows / Linux under Tauri, the window controls in the top-right
 *  corner; or, `slim`, a strip without the title.
 *
 *  `data-tauri-drag-region="deep"` on the root makes the whole header draggable, title and subtitle
 *  included; Tauri's injected script already excludes buttons and inputs and toggles maximize on
 *  double-click by itself, so there is deliberately no `onDoubleClick` here (a second handler
 *  would flip the window straight back). macOS keeps its native traffic lights
 *  (`titleBarStyle: "Overlay"`), so the controls are hidden there. */
export function TitleBar({
  title,
  slim = false,
  subtitle,
  subtitleLabel,
  onSearch,
  right,
  left,
  trafficLights = false,
  platform = "unknown",
  controls = null,
  maximized = false,
  className,
}: TitleBarProps) {
  const t = useT();
  const showControls = platform !== "macos" && controls !== null;

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    // Mouse drags stay with Tauri's native script; only touch and pen need the fallback.
    if (e.pointerType === "mouse" || !controls?.startDragging) return;
    if (e.target instanceof Element && e.target.closest(INTERACTIVE)) return;
    controls.startDragging();
  };

  const lead =
    left === undefined && onSearch === undefined ? null : (
      <div className={cx("flex shrink-0 items-center gap-1", !slim && "mt-1")}>
        {left}
        {onSearch !== undefined && (
          <IconButton
            icon="search"
            size={28}
            label={t("ui.titleBar.search")}
            data-testid="title-bar-search"
            onClick={onSearch}
          />
        )}
      </div>
    );

  return (
    <header
      data-tauri-drag-region="deep"
      data-testid="title-bar"
      data-platform={platform}
      data-slim={slim}
      onPointerDown={onPointerDown}
      className={cx(
        "relative flex shrink-0 [container-name:titlebar] [container-type:inline-size] select-none",
        // A size container may stack by itself: a menu open in it still lies over the page's cards.
        "has-[button[aria-expanded=true]]:z-[35]",
        slim
          ? cx(
              "items-center gap-3",
              // As high as the sidebar's brand row beside the traffic lights, the window controls'
              // height (with a little air) or more for what stands in the strip, else the page's
              // margin.
              trafficLights
                ? "mt-4 h-16"
                : showControls || lead !== null || right !== undefined
                  ? "min-h-11"
                  : "h-4",
              showControls ? CONTROLS_ROOM : "pr-6",
            )
          : "items-start gap-4 pt-[38px] pr-6",
        trafficLights ? "pl-[100px]" : lead === null ? "pl-6" : "pl-3",
        className,
      )}>
      {lead}
      {slim ? (
        <h1 className="sr-only">{title}</h1>
      ) : (
        // The title is the last to give way: the subtitle, which truncates by itself, asks for no
        // width of its own. (The pixel of padding takes the title's share of the narrowing, a few
        // hundredths, which would already cut it.)
        <div className="min-w-0 flex-auto">
          <h1 className="truncate pr-px text-title leading-[1.25] font-semibold text-fg">
            {title}
          </h1>
          {subtitle !== undefined && (
            <div
              data-testid="title-bar-subtitle"
              role={subtitleLabel === undefined ? undefined : "group"}
              aria-label={subtitleLabel}
              className="mt-1 flex w-0 min-w-full items-center gap-1.5 text-body whitespace-nowrap text-fg-muted">
              {subtitle}
            </div>
          )}
        </div>
      )}
      {right !== undefined && (
        <div
          className={cx("flex shrink-[999] items-center gap-3", slim ? "ml-auto" : "mt-0.5 h-12")}>
          {right}
        </div>
      )}
      {showControls && (
        <div
          data-testid="window-controls"
          className="absolute top-0 right-0 flex h-9 items-stretch">
          <button
            type="button"
            aria-label={t("ui.titleBar.minimize")}
            title={t("ui.titleBar.minimize")}
            onClick={controls.minimize}
            className={CONTROL}>
            <Icon name="minimize" size={14} />
          </button>
          <button
            type="button"
            data-state={maximized ? "maximized" : "normal"}
            aria-label={maximized ? t("ui.titleBar.restore") : t("ui.titleBar.maximize")}
            title={maximized ? t("ui.titleBar.restore") : t("ui.titleBar.maximize")}
            onClick={controls.toggleMaximize}
            className={CONTROL}>
            <Icon name={maximized ? "restore" : "maximize"} size={14} />
          </button>
          <button
            type="button"
            aria-label={t("ui.titleBar.close")}
            title={t("ui.titleBar.close")}
            onClick={controls.close}
            className={cx(
              CONTROL,
              "hover:bg-danger hover:text-primary-fg focus-visible:bg-danger focus-visible:text-primary-fg",
            )}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </header>
  );
}
