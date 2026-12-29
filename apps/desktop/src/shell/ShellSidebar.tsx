import {
  Button,
  IconButton,
  Lamp,
  SIDEBAR_TALL_ONLY,
  Sidebar,
  SidebarButton,
  type SidebarGroup,
  type SidebarItemState,
  ThemeSwitch,
  type ThemeChoice,
  cx,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  type DeviceView,
  type RelayStatus,
  type TFunction,
  type Translator,
  engineReady,
  enginesReported,
  formatCount,
  pendingRules,
  relayLabel,
  relayTooOld,
} from "@voltip/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Route, SETTINGS_ROUTE, SPEECH_ROUTE, isDialogRoute } from "../app/router";
import { useNavigationSelection } from "../app/navigation-selection";
import { usePermissionGate } from "../features/permissions/usePermissionGate";
import { UpdateEntry } from "../features/update/UpdateEntry";
import { useUpdateAction } from "../features/update/useUpdateAction";
import { SidebarUsage } from "../features/usage/SidebarUsage";
import type { SidebarLayoutControls } from "./sidebar-layout";

/** A sidebar count, shown once there is something to count, grouped like every other count
 *  (a history of 20 000 entries reads 「20,000」). */
function count(n: number): { count?: string } {
  return n > 0 ? { count: formatCount(n) } : {};
}

/** What the 手机 entry says about the phones: a phone is connected or none is, and what is wrong
 *  with the relay when that is why; the whole of it (the relay, the phones, the encryption) as the
 *  entry's tooltip. */
export function phonesState(
  devices: readonly DeviceView[],
  relay: RelayStatus,
  { t, locale }: Translator,
): { state: SidebarItemState; hint: string } {
  const online = devices.filter((d) => d.connection.state === "online").length;
  const link = relayLabel(relay, locale);
  const hint = [
    t("shell.status.relay", { state: link.text }),
    devices.length === 0
      ? t("shell.status.none")
      : t("shell.status.phones", { paired: devices.length, online }),
    t("shell.status.e2ee"),
  ].join("\n");
  const trouble = relay.state === "reconnecting" || relay.state === "closed";
  const state: SidebarItemState =
    relayTooOld(relay) !== undefined
      ? { tone: "warn", label: link.text }
      : online > 0
        ? { tone: "ok", label: t("shell.phones.connected") }
        : devices.length === 0
          ? { tone: "idle", label: t("shell.phones.none") }
          : trouble
            ? {
                tone: relay.state === "closed" ? "danger" : "warn",
                label: t("shell.phones.trouble"),
              }
            : { tone: "idle", label: t("shell.phones.offline") };
  return { state, hint };
}

/** Sidebar groups: the content, and what turns the voice into text with the phones it may come from
 *  (语音模型 and 润色与问答模型 are two views of AI 与模型, docs/frontend.md §4). The history, dictionary and
 *  rule counts are the core's lists, never a fixture; rules an AI tool created that wait for
 *  approval put an amber dot before the rule count (docs/dictation.md §25). */
export function navGroups(
  counts: { history: number; dictionary: number; rules: number; pendingRules?: number },
  t: TFunction,
  phones?: { state: SidebarItemState; hint: string },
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
          icon: "sliders",
          ...count(counts.rules),
          ...((counts.pendingRules ?? 0) > 0 ? { attention: t("rules.pending.dot") } : {}),
        },
      ],
    },
    {
      title: t("shell.nav.voice"),
      items: [
        { id: "models", label: t("shell.nav.models"), icon: "cpu" },
        { id: "devices", label: t("shell.nav.devices"), icon: "phone", ...phones },
      ],
    },
  ];
}

export const ALL_NAV_IDS = ["home", "history", "dictionary", "rules", "models", "devices"];

/** The sidebar entry a route lights up: every entry but 设置 and 反馈 is a page of the main layout,
 *  so a page lights up its own entry; 设置 and 反馈 are dialogs over the page beneath, which keeps
 *  its entry lit. */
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
  motion: boolean;
  route: Route;
  /** The page a settings route floats over. */
  background: Route;
  navigate: (route: Route) => void;
  sidebar: SidebarLayoutControls;
  /** Opens the command menu. */
  onSearch: () => void;
  onTheme: (choice: ThemeChoice) => void;
  trafficLights: boolean;
}

/** The desktop's sidebar in its three layouts (`sidebar-layout.ts`): docked with labels, docked
 *  as the icon rail, or hidden, when a strip on the window's left edge opens it as a floating
 *  preview. The preview closes when the pointer moves past its right edge: `mouseleave` cannot do
 *  it, since the panel appears under a pointer that has not moved and no `mouseenter` ever fired. */
export function ShellSidebar({
  motion,
  route,
  background,
  navigate,
  sidebar,
  onSearch,
  onTheme,
  trafficLights,
}: ShellSidebarProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { layout, toggleCollapsed, reveal } = sidebar;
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
  const settings = state.settings;
  // A dialog route floats over the page beneath (`background`), whose entry stays lit.
  const activeId = navIdFor(isDialogRoute(route) ? background : route);
  const highlight = useNavigationSelection(activeId, motion, 220);
  const tooOld = relayTooOld(state.relay);
  const update = useUpdateAction();
  // Why no take can be recognised, once the core and the system have said so.
  const { engines } = state;
  const gate = usePermissionGate(settings.recording.source !== "system");
  const blocked =
    enginesReported(engines) && !engineReady(engines)
      ? t(`engines.issue.${engines.asr_issue ?? "unavailable"}`)
      : gate.blocking.length > 0
        ? t("home.permission.title")
        : undefined;
  // Below the relay's minimum version: what is wrong, and the update.
  const status = tooOld && (
    <div
      data-testid="sidebar-status-card"
      data-state="too_old"
      className="flex w-full flex-col gap-1.5 rounded-row bg-warning-soft px-3 py-2.5 text-left">
      <span className="flex items-center gap-2 text-control font-medium text-fg">
        <Lamp tone="warn" size={8} />
        <span className="truncate">
          {t("shell.status.relay", { state: relayLabel(state.relay, i18n.locale).text })}
        </span>
      </span>
      <span className="text-aux leading-normal text-fg-muted">
        {tooOld.min_version === undefined
          ? t("shell.status.tooOldAny")
          : t("shell.status.tooOld", { version: tooOld.min_version })}
      </span>
      <Button
        size="sm"
        variant="primary"
        icon="download"
        className="mt-1 self-start"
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
  );
  // The card over the footer has the same button.
  const updateSaid = Boolean(status) && !collapsed && state.update.state === "available";
  const rail = (floating: boolean): ReactNode => (
    <Sidebar
      className="desktop-nav"
      navRef={highlight}
      selection={<i data-nav-highlight="" aria-hidden />}
      groups={navGroups(
        {
          history: state.history_total,
          dictionary: state.dictionary.length,
          rules: state.rules.length,
          pendingRules: pendingRules(state.rules).length,
        },
        t,
        phonesState(state.devices, state.relay, i18n),
      )}
      activeId={activeId}
      problem={blocked === undefined ? undefined : `${t("home.status.notReady")} · ${blocked}`}
      trafficLights={trafficLights}
      collapsed={collapsed}
      floating={floating}
      onNavigate={(id) => {
        navigate(routeForNav(id));
        setPreview(false);
      }}
      onSearch={() => {
        setPreview(false);
        onSearch();
      }}
      controls={
        <>
          {floating && (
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
          )}
          <IconButton
            icon={collapsed ? "railExpand" : "railCollapse"}
            label={collapsed ? t("ui.sidebar.expand") : t("ui.sidebar.collapse")}
            size={28}
            aria-pressed={collapsed}
            data-testid="sidebar-collapse"
            onClick={toggleCollapsed}
          />
        </>
      }
      status={status}
      update={
        updateSaid ? undefined : (
          <UpdateEntry
            collapsed={collapsed}
            onOpen={() => {
              setPreview(false);
            }}
          />
        )
      }
      // docs/dictation.md §27: today's use of the built-in service, over the footer.
      usage={
        <SidebarUsage
          collapsed={collapsed}
          active={route.name === "usage"}
          onOpen={() => {
            navigate({ name: "usage" });
            setPreview(false);
          }}
        />
      }
      // The line for 反馈 leaves a low panel: the command menu has it as well. The rail keeps it.
      aside={
        <span className={collapsed ? "flex" : cx(SIDEBAR_TALL_ONLY, "w-full")}>
          <SidebarButton
            icon="chat"
            label={t("shell.nav.feedback")}
            named={!collapsed}
            opensDialog
            data-testid="sidebar-feedback"
            onClick={() => {
              navigate({ name: "feedback" });
              setPreview(false);
            }}
          />
        </span>
      }
      footer={
        <>
          <SidebarButton
            icon="settings"
            label={t("shell.nav.settings")}
            named={!collapsed}
            opensDialog
            data-testid="sidebar-settings"
            onClick={() => {
              navigate(SETTINGS_ROUTE);
              setPreview(false);
            }}
          />
          <span className="flex shrink-0">
            <ThemeSwitch
              value={settings.follow_system_theme ? "system" : settings.theme}
              onChange={onTheme}
            />
          </span>
        </>
      }
    />
  );

  // Docked, the panel floats 16 px from the window's top, left and bottom edges.
  if (!layout.hidden)
    return (
      <div className={cx("flex h-full shrink-0", trafficLights ? "py-4 pl-4" : "py-3 pl-3")}>
        {rail(false)}
      </div>
    );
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
