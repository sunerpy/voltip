import {
  type Backend,
  THEME_IDS,
  type ThemeId,
  type Translator,
  type UiState,
  entryPreview,
  formatCount,
  otherTalkKeys,
  recentTimeLabel,
  searchSettings,
  shortClockLabel,
  startOfDay,
  stopKeys,
  takeKeys,
  themeName,
} from "@voltip/shared";
import { type CommandItem, type IconName, SYSTEM_THEMES } from "@voltip/ui";
import { AI_ROUTE, SETTINGS_ROUTE, SPEECH_ROUTE, type Route, settingRoute } from "./router";

export interface CommandDeps {
  state: UiState;
  resolvedTheme: ThemeId;
  systemDark: boolean;
  navigate: (route: Route) => void;
  setTheme: (theme: ThemeId, followSystem: boolean) => void;
  toast: (message: string) => void;
  /** Start dictation, or stop it while listening (`dictation_start` / `dictation_stop`). */
  dictate: () => void;
  /** Copy `state.history_recent[0].text` to the clipboard (with the honest copy toast). */
  copyLast: () => void;
  /** Ask, then `history_clear`. */
  clearHistory: () => void;
  /** The update dialog, on a fresh check. */
  checkUpdate: () => void;
  /** Hide the whole sidebar, or show it again. */
  toggleSidebar: () => void;
  sidebarHidden: boolean;
  /** The user guide's first page, in the browser. */
  openGuide: () => void;
  /** The mounted locale's translator. */
  i18n: Translator;
}

/** The themes behind 更换主题…: following the system first, then each with its own colours. */
function themeCommands(deps: CommandDeps): CommandItem[] {
  const { state, setTheme, toast, i18n } = deps;
  const { t, locale } = i18n;
  const following = state.settings.follow_system_theme;
  const pair = SYSTEM_THEMES[state.settings.system_theme_pair];
  const group = t("commands.group.theme");
  const path = (theme: string) => t("commands.theme", { theme });
  return [
    {
      id: "theme-system",
      group,
      label: t("theme.followSystem"),
      path: path(t("theme.followSystem")),
      icon: "monitor",
      hint: `${t("commands.systemHint", { theme: themeName(deps.systemDark ? pair.dark : pair.light, locale) })}${following ? t("commands.currentSuffix") : ""}`,
      run: () => {
        setTheme(state.settings.theme, true);
        toast(t("commands.followSystemToast"));
      },
    },
    ...THEME_IDS.map((id) => ({
      id: `theme-${id}`,
      group,
      label: themeName(id, locale),
      path: path(themeName(id, locale)),
      swatch: id,
      hint: !following && state.settings.theme === id ? t("commands.current") : undefined,
      run: () => {
        setTheme(id, false);
        toast(t("commands.themeSwitched", { theme: themeName(id, locale) }));
      },
    })),
  ];
}

/** Ctrl K command list: actions, then the pages, then the settings that are a choice of their own.
 *  Every action is real: dictation, the last result and the history live in the core. */
export function buildCommands(deps: CommandDeps): CommandItem[] {
  const { state, navigate, dictate, copyLast, clearHistory, i18n } = deps;
  const { t, locale } = i18n;
  const phase = state.dictation.phase.phase;
  const listening = phase === "listening";
  const processing = phase === "processing";
  const historyEmpty = state.history_total === 0;
  const action = t("commands.group.action");
  // As the home page names them; while a take records, the key that ends it.
  const talkKeys = listening ? stopKeys(state, t) : takeKeys(state, t).talk;
  const otherKeys = talkKeys === undefined ? undefined : otherTalkKeys(state, t);
  const page = (
    id: string,
    name: string,
    icon: IconName,
    route: Route,
    keys?: string,
  ): CommandItem => ({
    id: `nav-${id}`,
    group: t("commands.group.nav"),
    // The group's name says 前往; typed before the page's, it is still found.
    label: name,
    keywords: `${t("commands.goTo", { page: name })} ${t("commands.openPage", { page: name })}`,
    icon,
    ...(keys === undefined ? {} : { keys }),
    run: () => {
      navigate(route);
    },
  });
  return [
    {
      id: "dictate",
      group: action,
      label: listening ? t("commands.stopDictation") : t("commands.startDictation"),
      icon: listening ? "stop" : "mic",
      ...(talkKeys === undefined ? {} : { keys: talkKeys }),
      ...(otherKeys === undefined ? {} : { otherKeys }),
      hint: processing ? t("commands.processing") : undefined,
      disabled: processing,
      disabledHint: processing ? t("commands.processingHint") : undefined,
      run: dictate,
    },
    {
      id: "new-rule",
      group: action,
      label: t("commands.newRule"),
      icon: "sliders",
      keys: "Ctrl N",
      run: () => {
        navigate({ name: "rules", compose: true });
      },
    },
    {
      id: "copy-last",
      group: action,
      label: t("commands.copyLast"),
      icon: "copy",
      hint: state.history_recent[0]
        ? t("commands.charsHint", { n: Array.from(state.history_recent[0].text).length })
        : t("commands.historyEmptyShort"),
      disabled: historyEmpty,
      disabledHint: historyEmpty ? t("commands.historyEmpty") : undefined,
      run: copyLast,
    },
    {
      id: "check-update",
      group: action,
      label: t("settings.general.checkUpdate"),
      keywords: t("commands.keywords.update"),
      icon: "download",
      hint: state.app_version,
      run: deps.checkUpdate,
    },
    {
      id: "sidebar",
      group: action,
      label: deps.sidebarHidden ? t("ui.sidebar.show") : t("ui.sidebar.hide"),
      icon: deps.sidebarHidden ? "railExpand" : "railCollapse",
      keys: "Ctrl B",
      run: deps.toggleSidebar,
    },
    {
      id: "guide",
      group: action,
      label: t("commands.guide"),
      keywords: t("commands.keywords.guide"),
      icon: "external",
      run: deps.openGuide,
    },
    {
      id: "clear-history",
      group: action,
      label: t("commands.clearHistory"),
      icon: "trash",
      hint: t("commands.entriesHint", { n: formatCount(state.history_total) }),
      disabled: historyEmpty,
      disabledHint: historyEmpty ? t("commands.historyEmpty") : undefined,
      run: clearHistory,
    },
    page("home", t("shell.nav.home"), "home", { name: "home" }),
    page("history", t("shell.nav.history"), "history", { name: "history" }, "Ctrl H"),
    page("dictionary", t("shell.nav.dictionary"), "book", { name: "dictionary" }),
    page("rules", t("shell.nav.rules"), "sliders", { name: "rules" }),
    page("engines", t("page.title.speech"), "wave", SPEECH_ROUTE),
    page("ai", t("page.title.ai"), "sparkles", AI_ROUTE),
    page("devices", t("shell.nav.devices"), "phone", { name: "devices" }),
    // docs/dictation.md §27: in a build with the built-in service.
    ...(state.usage.builtin
      ? [page("usage", t("page.title.usage"), "gauge", { name: "usage" })]
      : []),
    page("feedback", t("shell.nav.feedback"), "chat", { name: "feedback" }),
    page("settings", t("shell.nav.settings"), "settings", SETTINGS_ROUTE, "Ctrl ,"),
    {
      id: "themes",
      group: t("settingsSearch.group"),
      label: t("commands.themes"),
      icon: "sun",
      hint: state.settings.follow_system_theme
        ? t("theme.followSystem")
        : themeName(state.settings.theme, locale),
      children: themeCommands(deps),
      run: () => undefined,
    },
    {
      id: "onboarding",
      group: t("settingsSearch.group"),
      label: t("settings.general.guide"),
      icon: "play",
      run: () => {
        navigate({ name: "onboarding", step: 1 });
      },
    },
  ];
}

/** How many entries of the history Ctrl K shows, and the shortest word it looks for there. */
const HISTORY_MAX = 5;
const HISTORY_MIN_CHARS = 2;

/** The newest entries of the history `query` is in, then the way to all of them; the core searches
 *  (`history_query`). Nothing for a single letter, or while the history cannot be read. */
export async function historyCommands(
  query: string,
  {
    backend,
    i18n: { t, locale },
    navigate,
    now,
  }: Pick<CommandDeps, "i18n" | "navigate"> & {
    backend: Pick<Backend, "historyQuery">;
    now: number;
  },
): Promise<CommandItem[]> {
  const word = query.trim();
  if (Array.from(word).length < HISTORY_MIN_CHARS) return [];
  const page = await backend
    .historyQuery({ query: word, limit: HISTORY_MAX })
    .catch(() => undefined);
  if (page === undefined || page.entries.length === 0) return [];
  const group = t("shell.nav.history");
  return [
    ...page.entries.map((entry) => ({
      id: `history-${entry.id}`,
      group,
      label: entryPreview(entry).replace(/\s+/g, " ").trim(),
      icon: "history" as const,
      hint:
        startOfDay(entry.at_ms) === startOfDay(now)
          ? shortClockLabel(entry.at_ms)
          : recentTimeLabel(entry.at_ms, now, locale),
      run: () => {
        navigate({ name: "history", filter: entry.id });
      },
    })),
    {
      id: "history-all",
      group,
      label: t("commands.historyAll"),
      icon: "arrowRight",
      hint: t("commands.entriesHint", { n: formatCount(page.matching) }),
      run: () => {
        navigate({ name: "history", query: word });
      },
    },
  ];
}

/** The settings Ctrl K finds beside its commands: the same catalogue as the settings' own search
 *  (docs/frontend.md §4), each with where it is and its value now. */
export function settingCommands(
  query: string,
  { state, i18n, navigate }: Pick<CommandDeps, "state" | "i18n" | "navigate">,
): CommandItem[] {
  return searchSettings(query, { platform: "desktop", state, i18n }).map((hit) => ({
    id: `setting-${hit.entry.id}`,
    group: i18n.t("settingsSearch.group"),
    label: hit.label,
    detail: hit.location,
    icon: "settings",
    ...(hit.value === undefined ? {} : { hint: hit.value }),
    run: () => {
      navigate(settingRoute(hit.entry));
    },
  }));
}
