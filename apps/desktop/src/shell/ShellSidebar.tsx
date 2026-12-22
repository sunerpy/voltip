import {
  Button,
  Icon,
  IconButton,
  Lamp,
  Sidebar,
  SidebarButton,
  type SidebarGroup,
  ThemeSwitch,
  type ThemeChoice,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type TFunction, formatCount, pendingRules, relayLabel, relayTooOld } from "@voltip/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Route, SETTINGS_ROUTE, SPEECH_ROUTE, isDialogRoute } from "../app/router";
import { useUpdateAction } from "../features/update/useUpdateAction";
import { SidebarUsage } from "../features/usage/SidebarUsage";
import type { SidebarLayoutControls } from "./sidebar-layout";

/** A sidebar count, shown once there is something to count, grouped like every other count
 *  (a history of 20 000 entries reads 「20,000」). */
function count(n: number): { count?: string } {
  return n > 0 ? { count: formatCount(n) } : {};
}

/** Sidebar groups: 工作台 (the content) and 语音输入 (what turns the voice into text, and the phones
 *  it may come from; 语音模型 and AI 模型 are two views of 模型与服务, docs/frontend.md §4). The history, dictionary and rule counts are the core's lists, never a fixture; rules
 *  an AI tool created that wait for approval put an amber dot before the rule count (§25). */
export function navGroups(
  counts: { history: number; dictionary: number; rules: number; pendingRules?: number },
  t: TFunction,
): SidebarGroup[] {
  return [
    {
      title: t("shell.nav.workbench"),
      items: [
        { id: "home", label: t("shell.nav.home"), icon: "home" },
        { id: "history", label: t("shell.nav.history"), icon: "history", ...count(counts.history) },
        {
          id: "dictionary",
          label: t("shell.nav.dictionary"),
          icon: "book",
          ...count(counts.dictionary),
        },
        {
          id: "rules",
          label: t("shell.nav.rules"),
          icon: "sparkles",
          ...count(counts.rules),
          ...((counts.pendingRules ?? 0) > 0 ? { attention: t("rules.pending.dot") } : {}),
        },
      ],
    },
    {
      title: t("shell.nav.voice"),
      items: [
        { id: "models", label: t("shell.nav.models"), icon: "cpu" },
        { id: "devices", label: t("shell.nav.devices"), icon: "phone" },
      ],
    },
  ];
}

export const ALL_NAV_IDS = ["home", "history", "dictionary", "rules", "models", "devices"];

/** The sidebar entry a route lights up: every entry but 设置 and 反馈 is a page of the main layout
 *  (user feedback and decision 2026-09-28), so a page lights up its own entry; 设置 and 反馈 are
 *  dialogs over the page beneath, which keeps its entry lit. */
export function navIdFor(route: Route): string {
  if (route.name === "onboarding" || route.name === "overlay" || route.name === "notfound")
    return "home";
  if (route.name === "speech" || route.name === "ai") return "models";
  return route.name;
}

export function routeForNav(id: string): Route {
  switch (id) {
    case "history":
    case "dictionary":
    case "rules":
    case "devices":
      return { name: id };
    case "models":
      return SPEECH_ROUTE;
    default:
      return { name: "home" };
  }
}

export interface ShellSidebarProps {
  route: Route;
  /** The page a settings route floats over. */
  background: Route;
  navigate: (route: Route) => void;
  sidebar: SidebarLayoutControls;
  onTheme: (choice: ThemeChoice) => void;
  /** The setup guide: only 首页 stays live. */
  onboarding: boolean;
  trafficLights: boolean;
}

/** The desktop's sidebar in its three layouts (`sidebar-layout.ts`): docked with labels, docked
 *  as the icon rail, or hidden, when a strip on the window's left edge opens it as a floating
 *  preview. The preview closes when the pointer moves past its right edge: `mouseleave` cannot do
 *  it, since the panel appears under a pointer that has not moved and no `mouseenter` ever fired. */
export function ShellSidebar({
  route,
  background,
  navigate,
  sidebar,
  onTheme,
  onboarding,
  trafficLights,
}: ShellSidebarProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { layout, toggleCollapsed, toggleHidden, reveal } = sidebar;
  const [preview, setPreview] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const previewing = layout.hidden && preview;

  useEffect(() => {
    if (!previewing) return;
    const onMove = (e: PointerEvent) => {
      const right = panel.current?.getBoundingClientRect().right ?? 0;
      if (e.clientX > right + 8) setPreview(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreview(false);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("keydown", onKey);
    };
  }, [previewing]);

  const collapsed = layout.collapsed;
  const collapseControl = (
    <IconButton
      icon={collapsed ? "railExpand" : "railCollapse"}
      label={collapsed ? t("ui.sidebar.expand") : t("ui.sidebar.collapse")}
      size={28}
      aria-pressed={collapsed}
      data-testid="sidebar-collapse"
      onClick={toggleCollapsed}
    />
  );
  const settings = state.settings;
  // A dialog route floats over the page beneath (`background`), whose entry stays lit.
  const activeId = navIdFor(isDialogRoute(route) ? background : route);
  // The status card over the footer (board 01): the relay and the phones, a way to 手机.
  const relay = relayLabel(state.relay, i18n.locale);
  const online = state.devices.filter((d) => d.connection.state === "online").length;
  const tooOld = relayTooOld(state.relay);
  const update = useUpdateAction();
  // Below the relay's minimum version (board 20): what is wrong, and the update, in place of the
  // phones; a card with a button in it is no longer a button itself.
  const status = tooOld ? (
    <div
      data-testid="sidebar-status-card"
      data-state="too_old"
      className="flex w-full flex-col gap-1.5 rounded-row border border-field-edge bg-field px-3.5 py-3 text-left">
      <span className="flex items-center gap-2 text-[13px] font-medium text-fg">
        <Lamp tone="warn" size={8} />
        <span className="truncate">{t("shell.status.relay", { state: relay.text })}</span>
      </span>
      <span className="text-[12px] leading-4 text-fg-muted">
        {tooOld.min_version === undefined
          ? t("shell.status.tooOldAny")
          : t("shell.status.tooOld", { version: tooOld.min_version })}
      </span>
      <Button
        size="sm"
        variant="primary"
        icon="download"
        className="mt-1 self-start"
        disabled={onboarding}
        data-testid="sidebar-update"
        onClick={() => {
          update.open();
          setPreview(false);
        }}>
        {update.version === undefined
          ? t("shell.status.checkUpdate")
          : t("shell.status.updateTo", { version: update.version })}
      </Button>
    </div>
  ) : (
    <button
      type="button"
      data-testid="sidebar-status-card"
      title={t("shell.status.open")}
      disabled={onboarding}
      onClick={() => {
        navigate({ name: "devices" });
        setPreview(false);
      }}
      className="flex w-full flex-col gap-1.5 rounded-row border border-field-edge bg-field px-3.5 py-3 text-left transition-colors hover:border-fg-subtle disabled:cursor-not-allowed disabled:opacity-40">
      <span className="flex items-center gap-2 text-[13px] font-medium text-fg">
        <Lamp tone={relay.tone === "neutral" ? "idle" : relay.tone} size={8} />
        <span className="truncate">{t("shell.status.relay", { state: relay.text })}</span>
      </span>
      <span className="truncate text-[12px] text-fg-muted">
        {state.devices.length === 0
          ? t("shell.status.none")
          : t("shell.status.phones", { paired: state.devices.length, online })}
      </span>
      <span className="flex items-center gap-1.5 text-[12px] text-fg-muted">
        <Icon name="shield" size={14} className="shrink-0 text-fg-subtle" />
        <span className="truncate">{t("shell.status.e2ee")}</span>
      </span>
    </button>
  );
  const rail = (floating: boolean): ReactNode => (
    <Sidebar
      groups={navGroups(
        {
          history: state.history_total,
          dictionary: state.dictionary.length,
          rules: state.rules.length,
          pendingRules: pendingRules(state.rules).length,
        },
        t,
      )}
      activeId={activeId}
      disabledIds={onboarding ? ALL_NAV_IDS.filter((id) => id !== "home") : []}
      statusTone={state.identity ? "ok" : "idle"}
      trafficLights={trafficLights}
      collapsed={collapsed}
      floating={floating}
      onNavigate={(id) => {
        navigate(routeForNav(id));
        setPreview(false);
      }}
      controls={
        <>
          {collapseControl}
          {floating ? (
            <IconButton
              icon="pin"
              label={t("ui.sidebar.pin")}
              size={28}
              data-testid="sidebar-pin"
              onClick={() => {
                setPreview(false);
                reveal();
              }}
            />
          ) : (
            <IconButton
              icon="sidebarHide"
              label={`${t("ui.sidebar.hide")} · Ctrl B`}
              size={28}
              data-testid="sidebar-hide"
              onClick={toggleHidden}
            />
          )}
        </>
      }
      status={status}
      // docs/dictation.md §27: today's use of the built-in service, over the footer.
      usage={
        <SidebarUsage
          collapsed={collapsed}
          active={route.name === "usage"}
          disabled={onboarding}
          onOpen={() => {
            navigate({ name: "usage" });
            setPreview(false);
          }}
        />
      }
      footer={
        <>
          <SidebarButton
            icon="chat"
            label={t("shell.nav.feedback")}
            opensDialog
            disabled={onboarding}
            data-testid="sidebar-feedback"
            onClick={() => {
              navigate({ name: "feedback" });
              setPreview(false);
            }}
          />
          <ThemeSwitch
            value={settings.follow_system_theme ? "system" : settings.theme}
            onChange={onTheme}
          />
          <SidebarButton
            icon="settings"
            label={t("shell.nav.settings")}
            opensDialog
            disabled={onboarding}
            data-testid="sidebar-settings"
            onClick={() => {
              navigate(SETTINGS_ROUTE);
              setPreview(false);
            }}
          />
        </>
      }
    />
  );

  // Docked, the panel floats 16 px from the window's top, left and bottom edges (board 01).
  if (!layout.hidden) return <div className="flex h-full shrink-0 py-4 pl-4">{rail(false)}</div>;
  return (
    <>
      <div
        aria-hidden
        data-testid="sidebar-edge"
        onPointerEnter={() => {
          setPreview(true);
        }}
        className="fixed inset-y-0 left-0 z-40 w-2.5 border-r-2 border-border hover:border-accent"
      />
      {previewing && (
        <div
          ref={panel}
          data-testid="sidebar-preview"
          className="fixed inset-y-0 left-0 z-40 flex py-4 pl-4">
          {rail(true)}
        </div>
      )}
    </>
  );
}

/** The title bar's way back from a hidden sidebar (keyboard included: the edge strip is a pointer
 *  affordance only). */
export function RevealSidebarButton({ onReveal }: { onReveal: () => void }) {
  const { t } = useI18n();
  return (
    <IconButton
      icon="railExpand"
      label={`${t("ui.sidebar.show")} · Ctrl B`}
      size={28}
      data-testid="sidebar-reveal"
      onClick={onReveal}
    />
  );
}
