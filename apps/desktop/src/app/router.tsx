import {
  DEFAULT_SETTINGS_GROUP,
  type PolishStatus,
  type ProviderId,
  SETTINGS_PARTS,
  type SettingEntry,
  type SettingsPartId,
  type SettingsSectionId,
  type SettingsSubpageId,
  isSettingsSection,
  isSettingsSubpage,
  providerIdSchema,
  sectionOfPage,
} from "@voltip/shared";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

/** A page of the settings (`@voltip/shared`'s catalogue lists them, docs/frontend.md §4). */
export type SettingsSection = SettingsSectionId;

/** Where in the settings: a page, a second-level page of it (连接's), and the row or the part to
 *  bring into view (`data-setting`, `data-part`, `useSettingAnchor`). As text (`settingsPlacePath`)
 *  it is `connect/service?focus=service_token`, which the shell passes to 设置's own window. */
export interface SettingsPlace {
  section: SettingsSection;
  page?: SettingsSubpageId;
  anchor?: string;
}

/** AI 与模型 › 语音模型 (recognition providers, local models): a page of the main layout. */
export const SPEECH_ROUTE: Route = { name: "speech" };
/** AI 与模型 › 润色与问答模型: the LLM providers behind the clean-up and voice edit. */
export const AI_ROUTE: Route = { name: "ai" };
/** 设置 as `Ctrl ,`, the sidebar and the tray open it. */
export const SETTINGS_ROUTE: Route = { name: "settings", section: DEFAULT_SETTINGS_GROUP };
/** 设置 › AI 与模型 at its presets (the preset menus' 管理预设…). */
export const PRESETS_ROUTE: Route = { name: "settings", section: "ai", anchor: "presets" };

/** Where a home page that cannot recognise leads (docs/dictation.md §3): the form of the recognition
 *  service chosen, which lacks something, or the models of this computer. */
export function speechSetupRoute(provider: ProviderId): Route {
  return provider === "local" ? { name: "speech", section: "local" } : { name: "speech", provider };
}

/** `provider`'s form on the page of the AI services, or their cards without one. */
export function aiProviderRoute(provider?: ProviderId): Route {
  return provider === undefined ? { name: "ai", anchor: "providers" } : { name: "ai", provider };
}

/** Where 「配置 AI 服务」 leads (docs/dictation.md §3.19): the form of the service chosen, which lacks
 *  something, or the 润色与问答模型 page while none is chosen. */
export function polishSetupRoute({ provider }: Pick<PolishStatus, "provider">): Route {
  return provider === undefined ? AI_ROUTE : { name: "ai", provider };
}

export type Route =
  | { name: "home" }
  /** `filter`: a span or an entry's id; `query`: what the search field starts with. */
  | { name: "history"; filter?: string; query?: string }
  /** `view: "suggestions"`: open the learning suggestions (the learn notice's 查看, §35). */
  | { name: "dictionary"; view?: "suggestions" }
  /** `compose`: open the editor on a new rule (the palette's 新建规则), then drop the flag. */
  | { name: "rules"; compose?: true }
  | { name: "devices" }
  /** The built-in service's usage today (docs/dictation.md §27), from the sidebar's card. */
  | { name: "usage" }
  /** `section: "local"`: open the on-device models' drawer (a notice's 下载本机模型); `anchor`:
   *  bring that row into view. `provider`: open that provider's settings (`/speech/provider/<id>`,
   *  the home page's 填写密钥). */
  | { name: "speech"; section?: "local"; anchor?: string; provider?: ProviderId }
  /** `anchor`: bring that part of the page into view. `provider`: open that provider's settings
   *  (`/ai/provider/<id>`, docs/dictation.md §3.19). */
  | { name: "ai"; anchor?: string; provider?: ProviderId }
  | { name: "feedback" }
  /** 设置 › 关于与更新 › 新功能介绍 (docs/dictation.md §40): the last versions' new features, a
   *  dialog of the main window, which 设置's own window hands over to. */
  | { name: "whats_new" }
  | ({ name: "settings" } & SettingsPlace)
  /** 设置 in a window of its own (docs/frontend.md §4): that window's only route. */
  | ({ name: "settings_window" } & SettingsPlace)
  | { name: "onboarding"; step: number }
  | { name: "overlay"; state?: string }
  | { name: "notfound"; path: string };

/** The page that has the part, scrolled to it. */
function partPlace(part: SettingsPartId): SettingsPlace {
  return { section: SETTINGS_PARTS[part].section, anchor: part };
}

/** Where the former groups are now; links, notes and the shell may still name them. (`general` and
 *  `about` kept their names. `ai`, which once led to the 润色与问答模型 page, is a group now, with the way
 *  to that page in it.) */
const FORMER_SECTIONS: ReadonlyMap<string, SettingsPlace> = new Map([
  ["recording", partPlace("keys")],
  ["hotkey", partPlace("keys")],
  ["microphone", { section: "speak", anchor: "microphone" }],
  ["dictation", partPlace("text")],
  ["polish", partPlace("polish")],
  ["models", partPlace("services")],
  ["scenes", partPlace("scenes")],
  ["scene", partPlace("scenes")],
  ["privacy", partPlace("history")],
  ["devices", partPlace("phones")],
  ["network", partPlace("proxy")],
  ["appearance", { section: "general", anchor: "theme" }],
]);

/** The page `name` below `section`, or below the group that once held it (`network/mcp`, and `mcp`
 *  alone). `section` on its own may be a second-level page's name too. */
function subpagePlace(section: string, name: string | undefined): SettingsPlace | undefined {
  const page = name ?? section;
  if (!isSettingsSubpage(page)) return undefined;
  const home = sectionOfPage(page);
  return name === undefined || section === home || section === "network"
    ? { section: home, page }
    : undefined;
}

/** `undefined`: no such page, now or before. */
function placeOf(
  section: string | undefined,
  page: string | undefined,
  focus: string | null,
): SettingsPlace | undefined {
  const anchor = focus === null || focus.length === 0 ? {} : { anchor: focus };
  if (section === undefined) return undefined;
  const below = subpagePlace(section, page);
  if (below !== undefined) return { ...below, ...anchor };
  if (isSettingsSection(section)) return { section, ...anchor };
  const former = FORMER_SECTIONS.get(section);
  return former === undefined ? undefined : { ...former, ...anchor };
}

/** `connect/service?focus=service_token` → where that is; a former group's name still works, and
 *  one there never was is `undefined`. */
export function parseSettingsPlace(text: string): SettingsPlace | undefined {
  const [pathname = "", query = ""] = text.split("?");
  const [section, page] = pathname.split("/").filter((s) => s.length > 0);
  return placeOf(section, page, new URLSearchParams(query).get("focus"));
}

export function settingsPlacePath({ section, page, anchor }: SettingsPlace): string {
  return `${section}${page === undefined ? "" : `/${page}`}${focusQuery(anchor)}`;
}

function focusQuery(anchor: string | undefined): string {
  return anchor === undefined ? "" : `?focus=${encodeURIComponent(anchor)}`;
}

/** The route of a setting of the catalogue: its row in the settings, or on the page of the main
 *  window that holds it. */
export function settingRoute(entry: Pick<SettingEntry, "part" | "page" | "anchor">): Route {
  const { page, anchor } = entry;
  const { section } = SETTINGS_PARTS[entry.part];
  switch (page) {
    case undefined:
      return { name: "settings", section, anchor };
    case "speech":
      return { name: "speech", anchor };
    case "speech_local":
      return { name: "speech", section: "local", anchor };
    case "ai":
      return { name: "ai", anchor };
    case "usage":
    case "dictionary":
    case "rules":
      return { name: page };
    case "phones":
      return { name: "devices" };
    default:
      return { name: "settings", section, page, anchor };
  }
}

/** `/settings/general?focus=theme` or `#/overlay?state=listening` → Route. `/engines`,
 *  `/settings/engine` and `/settings/speech` (the former engines page and settings groups) land on
 *  the 语音模型 page, `/settings/refine` on 润色与问答模型, `/ai/presets` on the presets under 设置 › AI 与
 *  模型, and the former settings groups where their settings went, so old links keep working. */
export function parseRoute(path: string): Route {
  const clean = path.startsWith("#") ? path.slice(1) : path;
  const [pathname = "/", query = ""] = clean.split("?");
  const params = new URLSearchParams(query);
  const segments = pathname.split("/").filter((s) => s.length > 0);
  const [head, second, third] = segments;
  const focus = params.get("focus");
  const anchor = focus === null || focus.length === 0 ? {} : { anchor: focus };
  switch (head) {
    case undefined:
      return { name: "home" };
    case "history": {
      const filter = params.get("filter");
      const word = params.get("q");
      return {
        name: "history",
        ...(filter === null ? {} : { filter }),
        ...(word === null || word === "" ? {} : { query: word }),
      };
    }
    case "dictionary":
      return second === "suggestions"
        ? { name: "dictionary", view: "suggestions" }
        : { name: "dictionary" };
    case "rules":
      return params.get("new") === "1" ? { name: "rules", compose: true } : { name: "rules" };
    case "engines":
    case "speech":
      if (second === "provider") return providerRoute("speech", third);
      return second === "local"
        ? { name: "speech", section: "local", ...anchor }
        : { name: "speech", ...anchor };
    case "ai":
      if (second === "presets") return PRESETS_ROUTE;
      return second === "provider" ? providerRoute("ai", third) : { name: "ai", ...anchor };
    case "feedback":
      return { name: "feedback" };
    case "whats-new":
      return { name: "whats_new" };
    case "devices":
      return { name: "devices" };
    case "usage":
      return { name: "usage" };
    case "settings":
      if (second === "engine" || second === "speech") return SPEECH_ROUTE;
      if (second === "refine") return AI_ROUTE;
      return {
        name: "settings",
        ...(placeOf(second, third, focus) ?? { section: DEFAULT_SETTINGS_GROUP, ...anchor }),
      };
    case "settings-window":
      return {
        name: "settings_window",
        ...(placeOf(second, third, focus) ?? { section: DEFAULT_SETTINGS_GROUP, ...anchor }),
      };
    case "onboarding": {
      const step = Number.parseInt(params.get("step") ?? "1", 10);
      return {
        name: "onboarding",
        step: Number.isFinite(step) && step >= 1 && step <= 4 ? step : 1,
      };
    }
    case "overlay": {
      const state = params.get("state");
      return state === null ? { name: "overlay" } : { name: "overlay", state };
    }
    default:
      return { name: "notfound", path: pathname };
  }
}

/** `/speech/provider/<id>` and `/ai/provider/<id>`; an id the app does not know is the page itself. */
function providerRoute(name: "speech" | "ai", id: string | undefined): Route {
  const provider = providerIdSchema.safeParse(id);
  return provider.success ? { name, provider: provider.data } : { name };
}

export function routePath(route: Route): string {
  switch (route.name) {
    case "home":
      return "/";
    case "history": {
      const params = [
        ...(route.filter === undefined ? [] : [`filter=${encodeURIComponent(route.filter)}`]),
        ...(route.query === undefined ? [] : [`q=${encodeURIComponent(route.query)}`]),
      ];
      return params.length === 0 ? "/history" : `/history?${params.join("&")}`;
    }
    case "settings":
      return `/settings/${settingsPlacePath(route)}`;
    case "settings_window":
      return `/settings-window/${settingsPlacePath(route)}`;
    case "onboarding":
      return route.step === 1 ? "/onboarding" : `/onboarding?step=${route.step}`;
    case "overlay":
      return route.state === undefined
        ? "/overlay"
        : `/overlay?state=${encodeURIComponent(route.state)}`;
    case "notfound":
      return route.path;
    case "rules":
      return route.compose === true ? "/rules?new=1" : "/rules";
    case "ai":
      return route.provider === undefined
        ? `/ai${focusQuery(route.anchor)}`
        : `/ai/provider/${route.provider}`;
    case "speech":
      if (route.provider !== undefined) return `/speech/provider/${route.provider}`;
      return `/speech${route.section === undefined ? "" : `/${route.section}`}${focusQuery(route.anchor)}`;
    case "dictionary":
      return route.view === undefined ? "/dictionary" : `/dictionary/${route.view}`;
    case "devices":
    case "usage":
    case "feedback":
      return `/${route.name}`;
    case "whats_new":
      return "/whats-new";
  }
}

/** A page the settings and feedback dialogs can float over: never a dialog itself, nor a
 *  chrome-less route. */
export type BackgroundRoute = Exclude<
  Route,
  {
    name:
      | "settings"
      | "settings_window"
      | "feedback"
      | "whats_new"
      | "onboarding"
      | "overlay"
      | "notfound";
  }
>;

/** The routes that are modal dialogs over `background` (user decision 2026-09-28: 设置 and 反馈
 *  stay dialogs; every other sidebar entry is a page). 新功能介绍 is one too. */
export type DialogRoute = Extract<Route, { name: "settings" | "feedback" | "whats_new" }>;

export function isDialogRoute(route: Route): route is DialogRoute {
  return route.name === "settings" || route.name === "feedback" || route.name === "whats_new";
}

export const HOME_ROUTE: BackgroundRoute = { name: "home" };

export function isBackgroundRoute(route: Route): route is BackgroundRoute {
  return (
    !isDialogRoute(route) &&
    route.name !== "settings_window" &&
    route.name !== "onboarding" &&
    route.name !== "overlay" &&
    route.name !== "notfound"
  );
}

export interface RouterValue {
  path: string;
  route: Route;
  /** The last page that was not a dialog; `home` until one has been visited. */
  background: BackgroundRoute;
  /** Counts the pages asked for, the one that is open already included; `replace` asks for none. */
  visits: number;
  /** `replace` swaps the current history entry instead of pushing one (a one-shot flag). */
  navigate: (to: string | Route, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterValue | undefined>(undefined);

/** Reads `#/path` first (overlay window), then `pathname` (SPA fallback serves index.html). */
export function currentLocationPath(
  loc: Pick<Location, "hash" | "pathname" | "search"> = window.location,
): string {
  if (loc.hash.startsWith("#/")) return loc.hash.slice(1);
  return `${loc.pathname}${loc.search}`;
}

export interface RouterProviderProps {
  children: ReactNode;
  /** Start here and never touch `window.history` (tests, storybook-style previews). */
  initialPath?: string;
}

interface NavState {
  path: string;
  background: BackgroundRoute;
  visits: number;
}

function navStateFor(path: string, previous: BackgroundRoute, visits: number): NavState {
  const route = parseRoute(path);
  return { path, background: isBackgroundRoute(route) ? route : previous, visits };
}

export function RouterProvider({ children, initialPath }: RouterProviderProps) {
  const memory = initialPath !== undefined;
  const [nav, setNav] = useState<NavState>(() =>
    navStateFor(initialPath ?? currentLocationPath(), HOME_ROUTE, 0),
  );
  const { path, background, visits } = nav;

  useEffect(() => {
    if (memory) return;
    const onPop = () => {
      const next = currentLocationPath();
      // The same path is the echo of `navigate` writing the hash.
      setNav((prev) =>
        prev.path === next ? prev : navStateFor(next, prev.background, prev.visits + 1),
      );
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, [memory]);

  const navigate = useCallback(
    (to: string | Route, options?: { replace?: boolean }) => {
      const next = typeof to === "string" ? to : routePath(to);
      const visit = options?.replace !== true;
      setNav((prev) => {
        const count = visit ? prev.visits + 1 : prev.visits;
        if (prev.path !== next) return navStateFor(next, prev.background, count);
        return visit ? { ...prev, visits: count } : prev;
      });
      if (!memory) {
        const hash = window.location.hash.startsWith("#/");
        if (options?.replace === true) {
          if (hash) window.location.replace(`#${next}`);
          else window.history.replaceState(null, "", next);
        } else if (hash) window.location.hash = `#${next}`;
        else window.history.pushState(null, "", next);
      }
    },
    [memory],
  );

  const route = useMemo(() => parseRoute(path), [path]);
  const value = useMemo<RouterValue>(
    () => ({ path, route, background, visits, navigate }),
    [path, route, background, visits, navigate],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error("useRouter must be used inside <RouterProvider>");
  return ctx;
}

/** The router below it sends every `navigate` to `redirect` (with the route and its path) and
 *  goes there itself only when `redirect` returns false: the settings window keeps its groups and
 *  hands a page of the main window over to the main window (docs/frontend.md §4). */
export function RedirectingRouter({
  redirect,
  children,
}: {
  redirect: (route: Route, path: string) => boolean;
  children: ReactNode;
}) {
  const outer = useRouter();
  const value = useMemo<RouterValue>(
    () => ({
      ...outer,
      navigate: (to, options) => {
        const path = typeof to === "string" ? to : routePath(to);
        if (!redirect(parseRoute(path), path)) outer.navigate(to, options);
      },
    }),
    [outer, redirect],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}
