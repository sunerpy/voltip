import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { Logo } from "./Logo";
import { Icon, type IconName } from "./Icon";
import { Keycaps } from "./Keycap";
import { Lamp, type LampTone } from "./Lamp";

/** How what an entry leads to is doing (the phones: connected, offline): a lamp and one word. */
export interface SidebarItemState {
  tone: LampTone;
  label: string;
}

export interface SidebarItem {
  id: string;
  label: string;
  icon: IconName;
  count?: number | string;
  /** Shown at the row's end; in the rail a lamp on the glyph, and part of the entry's name. */
  state?: SidebarItemState;
  /** More than the row has room for, as its tooltip. */
  hint?: string;
  /** Something on the page waits for the user (rules an AI tool created, docs/dictation.md §25):
   *  an amber dot before the count, named by this text. */
  attention?: string;
}

export interface SidebarGroup {
  /** The group's accessible name; on screen the groups are only spaced apart. */
  title: string;
  items: SidebarItem[];
}

/** Width of the expanded sidebar and of the collapsed icon rail, in px; the panel floats 16 px from
 *  the window's edges. */
export const SIDEBAR_WIDTH = 232;
export const SIDEBAR_RAIL_WIDTH = 72;

/** macOS draws its native traffic lights at `trafficLightPosition` x 32, y 42 (tauri.macos.conf.json):
 *  inside the floating sidebar's brand row, three 12 px buttons 20 px apart, ending 84 px from the
 *  window's left edge. Whatever sits next to them starts 16 px later, in px so the 字号 setting
 *  (which scales rem) cannot slide it back under them: with 8 px of air the lights crowded the
 *  app mark. */
export const TRAFFIC_LIGHTS_CLEARANCE = 100;
/** The brand row's left padding beside the traffic lights: the clearance less the sidebar's 16 px
 *  margin and its 12 px padding. */
export const TRAFFIC_LIGHTS_BRAND_INSET = "pl-[72px]";
/** The layout controls at the end of the brand row, on its line; beside the traffic lights nearer
 *  to the edge, so that two of them and the lamp have room after the name at the largest 字号. They
 *  are no part of the row: the same buttons stand under it in the rail, and keep the focus there. */
const CONTROLS_ROW = "absolute top-0 h-16";
/** Under the mark, side by side: two of them are as wide as the rail inside its edges. */
const CONTROLS_RAIL =
  "mb-3 shrink-0 justify-center self-center [@container_sidebar_(max-height:45rem)]:mb-1";
/** The collapsed rail on macOS holds the lights with 16 px on either side. */
export const SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS = 84;

/** One 40 px sidebar row, shared by the nav items so their glyphs and labels line up. */
export const SIDEBAR_ROW_CLASS =
  "flex h-nav w-full items-center rounded-row text-body font-medium transition-colors";
/** Rows of 34 px where the sidebar is too low for all of them. The rail stacks the buttons of its
 *  foot, so it runs out of room at a greater height than the panel does. */
const LOW_ROW = "[@container_sidebar_(max-height:37rem)]:h-[2.45rem]";
const LOW_ROW_RAIL = "[@container_sidebar_(max-height:45rem)]:h-[2.45rem]";
/** An expanded row: the glyph 12 px from the edge, the label 12 px after the 18 px glyph. */
export const SIDEBAR_ROW_EXPANDED_CLASS = "gap-3 px-3";
/** The icon buttons of the footer (the theme menu; all of them in the rail): 30 px squares, in px so
 *  that 设置 beside them keeps the room for its name at the largest 字号. */
export const SIDEBAR_FOOTER_BUTTON_CLASS =
  "flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-inset hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
/** What the panel's foot leaves out in a low window, shown from this height of the sidebar (a
 *  container query on its `nav`): its line for 反馈, which the command menu has too. The rail keeps
 *  it: it closes up its rows, its brand row and its foot instead. */
export const SIDEBAR_TALL_ONLY = "hidden [@container_sidebar_(min-height:39rem)]:flex";

export interface SidebarProps {
  /** An optional decorative layer for a selection moving between entries. */
  navRef?: RefObject<HTMLElement | null>;
  selection?: ReactNode;
  groups: readonly SidebarGroup[];
  activeId: string;
  onNavigate: (id: string) => void;
  /** Items greyed out (onboarding keeps only the home item live). */
  disabledIds?: readonly string[];
  /** Why no take can be recognised now: an amber lamp by the name says it. Nothing is shown while
   *  all is well. */
  problem?: string | undefined;
  /** The icon rail: glyphs only; every entry keeps its label as its name and tooltip. */
  collapsed?: boolean;
  /** Opens the command menu: a search field under the brand row, a square button in the rail. */
  onSearch?: () => void;
  /** Layout controls (making the panel narrower, the preview's pin), 28 px each: at the end of the
   *  brand row, or between the mark and the search button in the rail. */
  controls?: ReactNode;
  /** A card over the footer for something to act on (an update the relay asks for); the rail
   *  leaves it out. */
  status?: ReactNode;
  /** Over the usage, in both layouts: a new version. */
  update?: ReactNode;
  /** Between the update and the footer, in both layouts (today's usage, docs/dictation.md
   *  §27); it follows `collapsed` itself. The panel is a size container named `sidebar`, so the
   *  card can show a shorter form when the window is low. */
  usage?: ReactNode;
  /** The last row, under a rule: 设置 by name ({@link SidebarEntry}'s form of
   *  {@link SidebarButton}) and the icon buttons; stacked in the rail. */
  footer?: ReactNode;
  /** The row over `footer`, under the same rule: 反馈. */
  aside?: ReactNode;
  /** Drawn over the page (the edge preview of a hidden sidebar): the window shadow. */
  floating?: boolean;
  brand?: string;
  /** macOS keeps its native traffic lights in the brand row (`titleBarStyle: "Overlay"`): the row
   *  starts clear of them and shows the wordmark without the mark (the Dock, the menu bar and the
   *  tray already show it), and the collapsed rail widens to
   *  {@link SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS} px. Keep in sync with `trafficLightPosition` in
   *  tauri.macos.conf.json. */
  trafficLights?: boolean;
  className?: string;
}

export interface SidebarEntryProps {
  icon: IconName;
  label: string;
  onClick: () => void;
  collapsed?: boolean;
  /** The current page (nav items only): `aria-current="page"` and the active surface. */
  current?: boolean;
  disabled?: boolean;
  /** Right-aligned text while expanded (a count). */
  trailing?: ReactNode;
  state?: SidebarItemState;
  /** The row's tooltip while expanded; in the rail the label is. */
  hint?: string;
  /** An amber dot that says something waits for the user (its text is the dot's name): before the
   *  count while expanded, on the glyph's corner in the rail, where `label` should say it too. */
  attention?: string;
  /** The entry opens a dialog rather than navigating (settings, feedback). */
  opensDialog?: boolean;
  "data-testid"?: string;
}

/** One 40 px nav row: a glyph and, while expanded, the label. Collapsed, the label stays as the
 *  accessible name and the tooltip, since nothing else on screen says what the glyph is. */
export function SidebarEntry({
  icon,
  label,
  onClick,
  collapsed = false,
  current = false,
  disabled = false,
  trailing,
  state,
  hint,
  attention,
  opensDialog = false,
  "data-testid": testId,
}: SidebarEntryProps) {
  const glyph = (
    <Icon
      name={icon}
      size={18}
      className={cx("shrink-0", current ? "text-accent-text" : "text-fg-muted")}
    />
  );
  const mark: LampTone | undefined = attention === undefined ? state?.tone : "warn";
  return (
    <button
      type="button"
      aria-current={current ? "page" : undefined}
      aria-haspopup={opensDialog ? "dialog" : undefined}
      aria-label={collapsed ? label : state === undefined ? undefined : `${label} · ${state.label}`}
      title={collapsed ? (hint === undefined ? label : `${label}\n${hint}`) : hint}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className={cx(
        SIDEBAR_ROW_CLASS,
        collapsed ? LOW_ROW_RAIL : LOW_ROW,
        collapsed ? "justify-center" : SIDEBAR_ROW_EXPANDED_CLASS,
        current ? "bg-nav-active text-fg shadow-row" : "text-fg-muted hover:bg-inset hover:text-fg",
        disabled && "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-fg-muted",
      )}>
      {collapsed && mark !== undefined ? (
        <span className="relative inline-flex">
          {glyph}
          <Lamp tone={mark} size={6} className="absolute -top-0.5 -right-0.5" />
        </span>
      ) : (
        glyph
      )}
      {!collapsed && (
        <>
          {/* The state is the one cut short: a page keeps its whole name. */}
          <span
            className={cx(
              "truncate text-left",
              state === undefined ? "min-w-0 flex-1" : "max-w-full flex-auto shrink-0",
            )}>
            {label}
          </span>
          {attention !== undefined && <Lamp tone="warn" size={6} label={attention} />}
          {trailing !== undefined && (
            <span className={cx("text-aux font-medium", !current && "text-fg-subtle")}>
              {trailing}
            </span>
          )}
          {state !== undefined && (
            <span
              data-testid="sidebar-item-state"
              className={cx(
                "flex min-w-0 items-center gap-1.5 text-aux font-medium",
                !current && "text-fg-subtle",
              )}>
              <Lamp tone={state.tone} size={6} />
              <span className="truncate">{state.label}</span>
            </span>
          )}
        </>
      )}
    </button>
  );
}

export interface SidebarButtonProps {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Its label is on screen beside the glyph, and it takes the room the others leave (设置). */
  named?: boolean;
  /** The button opens a dialog (settings, feedback). */
  opensDialog?: boolean;
  className?: string;
  "data-testid"?: string;
}

/** A footer button: its label is its accessible name and tooltip, and is shown when `named`. */
export function SidebarButton({
  icon,
  label,
  onClick,
  disabled = false,
  named = false,
  opensDialog = false,
  className,
  "data-testid": testId,
}: SidebarButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup={opensDialog ? "dialog" : undefined}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className={cx(
        named
          ? "flex h-control min-w-0 flex-1 items-center gap-3 rounded-control px-3 text-body font-medium text-fg-muted transition-colors hover:bg-inset hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
          : SIDEBAR_FOOTER_BUTTON_CLASS,
        className,
      )}>
      <Icon name={icon} size={18} className="shrink-0" />
      {named && <span className="truncate">{label}</span>}
    </button>
  );
}

/** Whether there is more of `list` under its lower edge. */
function useMoreBelow(list: RefObject<HTMLElement | null>): boolean {
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = list.current;
    if (el === null) return undefined;
    const measure = () => {
      setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    for (const child of el.children) observer?.observe(child);
    return () => {
      el.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [list]);
  return more;
}

/** The nav panel, floating 16 px from the window's edges: a brand row (part of the window's drag
 *  area) with the layout controls at its end, the search field, the grouped 40 px items, then at the
 *  bottom an optional status card, a new version, the day's usage and the footer. 232 px wide, or the
 *  72 px icon rail when `collapsed`, with the controls under the mark. In a low window the panel's usage goes first and then its rows stand closer; the
 *  rail closes up first and gives its usage up last. A list that is still cut fades out at its
 *  lower edge. */
export function Sidebar({
  navRef,
  selection,
  groups,
  activeId,
  onNavigate,
  disabledIds = [],
  problem,
  collapsed = false,
  onSearch,
  controls,
  status,
  update,
  usage,
  footer,
  aside,
  floating = false,
  brand = "Voltip",
  trafficLights = false,
  className,
}: SidebarProps) {
  const t = useT();
  const rail = trafficLights ? SIDEBAR_RAIL_WIDTH_TRAFFIC_LIGHTS : SIDEBAR_RAIL_WIDTH;
  const width = collapsed ? rail : SIDEBAR_WIDTH;
  const list = useRef<HTMLDivElement>(null);
  const more = useMoreBelow(list);
  const lamp = (place: string) =>
    problem !== undefined && (
      <span title={problem} className={cx("inline-flex p-1", place)}>
        <Lamp tone="warn" size={8} label={problem} />
      </span>
    );
  return (
    <nav
      ref={navRef}
      aria-label={t("ui.sidebar.nav")}
      data-collapsed={collapsed}
      data-floating={floating}
      // A flex item's automatic minimum is its content: pin all three so a long label can never
      // hold the rail open wider than it is.
      style={{ width, minWidth: width, maxWidth: width }}
      className={cx(
        "relative flex h-full shrink-0 flex-col rounded-panel border border-sidebar-edge bg-sidebar pb-3 [container-name:sidebar] [container-type:size]",
        collapsed ? "px-2" : "px-3",
        floating ? "shadow-win glass-blur" : "shadow-sidebar",
        className,
      )}>
      {selection}
      {/* Brand row: `deep` lets the brand text drag the window too (Tauri's drag script leaves
          buttons alone); the lamp is not clickable. */}
      <div
        data-tauri-drag-region="deep"
        data-testid="sidebar-brand"
        className={cx(
          "sidebar-brand flex h-16 shrink-0 items-center select-none",
          collapsed
            ? "justify-center [@container_sidebar_(max-height:39rem)]:h-12"
            : trafficLights
              ? cx(TRAFFIC_LIGHTS_BRAND_INSET, "gap-1.5 pr-1")
              : "gap-2.5 px-2",
          collapsed && trafficLights && "invisible",
        )}>
        {!trafficLights && (
          <span className="relative inline-flex shrink-0">
            <Logo size={28} />
            {collapsed && lamp("absolute -top-2 -right-2")}
          </span>
        )}
        {!collapsed && (
          <>
            <span className="shrink-0 text-section font-semibold text-fg">{brand}</span>
            {lamp("-mx-1 shrink-0")}
          </>
        )}
      </div>
      {controls !== undefined && (
        <div
          role="group"
          aria-label={t("ui.sidebar.layout")}
          data-testid="sidebar-controls"
          className={cx(
            "flex items-center gap-0.5",
            collapsed ? CONTROLS_RAIL : cx(CONTROLS_ROW, trafficLights ? "right-2" : "right-5"),
          )}>
          {controls}
        </div>
      )}
      {onSearch !== undefined && (
        <button
          type="button"
          data-testid="sidebar-search"
          aria-label={t("ui.titleBar.search")}
          title={t("ui.titleBar.search")}
          onClick={onSearch}
          className={cx(
            "sidebar-search flex h-control shrink-0 items-center rounded-control border border-field-edge bg-field text-control text-fg-subtle shadow-field transition-colors hover:border-fg-subtle hover:text-fg",
            collapsed ? "justify-center" : "gap-2 pr-2 pl-2.5",
          )}>
          <Icon name="search" size={16} className="shrink-0" />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate text-left">{t("ui.sidebar.search")}</span>
              <Keycaps keys="Ctrl K" size="sm" />
            </>
          )}
        </button>
      )}
      {/* The rail has no room for a scroll bar beside its icons: there the fade alone says that
          there is more. */}
      <div
        ref={list}
        data-testid="sidebar-nav"
        data-more={more || undefined}
        className={cx(
          "sidebar-list mt-3 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto",
          collapsed
            ? "[scrollbar-width:none] [@container_sidebar_(max-height:39rem)]:mt-1.5 [@container_sidebar_(max-height:45rem)]:gap-2"
            : "[@container_sidebar_(max-height:37rem)]:gap-2",
          more && "[mask-image:linear-gradient(to_bottom,#000_calc(100%-16px),transparent)]",
        )}>
        {groups.map((g) => (
          <div key={g.title} role="group" aria-label={g.title}>
            <ul
              className={cx(
                "flex flex-col gap-1",
                collapsed
                  ? "[@container_sidebar_(max-height:45rem)]:gap-0.5"
                  : "[@container_sidebar_(max-height:37rem)]:gap-0.5",
              )}>
              {g.items.map((item) => (
                <li key={item.id}>
                  <SidebarEntry
                    icon={item.icon}
                    label={
                      collapsed
                        ? [item.label, item.count, item.state?.label, item.attention]
                            .filter((part) => part !== undefined)
                            .join(" · ")
                        : item.label
                    }
                    collapsed={collapsed}
                    current={item.id === activeId}
                    disabled={disabledIds.includes(item.id)}
                    trailing={item.count}
                    state={item.state}
                    hint={item.hint}
                    attention={item.attention}
                    onClick={() => {
                      onNavigate(item.id);
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {status !== undefined && !collapsed && (
        <div data-testid="sidebar-status" className="mt-3">
          {status}
        </div>
      )}
      {update !== undefined && (
        <div data-testid="sidebar-update-slot" className="mt-3 empty:hidden">
          {update}
        </div>
      )}
      {usage !== undefined && <div data-testid="sidebar-usage">{usage}</div>}
      {footer !== undefined && (
        <div
          data-testid="sidebar-footer"
          className={cx(
            "sidebar-footer mt-3 flex border-t border-line pt-2.5",
            collapsed
              ? "flex-col items-center gap-1 [@container_sidebar_(max-height:39rem)]:mt-2 [@container_sidebar_(max-height:39rem)]:gap-0 [@container_sidebar_(max-height:39rem)]:pt-1.5"
              : "flex-wrap items-center gap-0.5",
          )}>
          {aside !== undefined && (
            <div className={cx("flex", collapsed ? "flex-col items-center" : "w-full")}>
              {aside}
            </div>
          )}
          {footer}
        </div>
      )}
    </nav>
  );
}
