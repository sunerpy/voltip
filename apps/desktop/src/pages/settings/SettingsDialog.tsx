import {
  Icon,
  IconButton,
  type IconName,
  Lamp,
  Logo,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  SETTINGS_GROUP_IDS,
  SETTINGS_PAGES,
  type SettingHit,
  type SettingsGroupId,
} from "@voltip/shared";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { lastInputWasKeyboard } from "../../app/input-modality";
import { useScrimDismiss } from "../../app/scrim";
import { useSettingAnchor } from "../../app/setting-anchor";
import {
  type SettingsPlace,
  type SettingsSection,
  settingRoute,
  useRouter,
} from "../../app/router";
import { PAGE_MARGINS, PAGE_SCROLL } from "../../shell/page-margins";
import { AboutPane } from "./AboutPane";
import { AiPane } from "./AiPane";
import { ConnectPane } from "./ConnectPane";
import { DataPane } from "./DataPane";
import { General } from "./General";
import { McpPane } from "./McpPane";
import { ServicePane } from "./ServicePane";
import {
  SettingsSearchField,
  SettingsSearchResults,
  focusSettingsSearch,
  useSettingsSearch,
} from "./SettingsSearch";
import { SmartHomePane } from "./SmartHomePane";
import { SettingsJump } from "./SettingsJump";
import { SpeakPane } from "./SpeakPane";
import { useSettingsSurface } from "./useSettingsSurface";

const TITLE_ID = "vt-settings-title";
const BACK_ID = "vt-settings-back";

const GROUP_ICONS: Record<SettingsGroupId, IconName> = {
  speak: "mic",
  ai: "cpu",
  general: "palette",
  data: "shield",
  connect: "link",
};

/** Both the groups and About take the same space for a wrapped label. */
const ROW_CLASS =
  "settings-tab flex w-full items-center text-left text-body font-medium leading-snug";

function RowIcon({ name, current }: { name: IconName; current: boolean }) {
  return (
    <Icon
      name={name}
      size={18}
      className={`shrink-0 ${current ? "text-accent-text" : "text-fg-muted"}`}
    />
  );
}

function tabId(section: string): string {
  return `vt-settings-tab-${section}`;
}

function Page({ section, page }: Pick<SettingsPlace, "section" | "page">): ReactNode {
  switch (page) {
    case "service":
      return <ServicePane />;
    case "mcp":
      return <McpPane />;
    case "smart_home":
      return <SmartHomePane />;
    case undefined:
      break;
  }
  switch (section) {
    case "speak":
      return <SpeakPane />;
    case "ai":
      return <AiPane />;
    case "general":
      return <General />;
    case "data":
      return <DataPane />;
    case "connect":
      return <ConnectPane />;
    case "about":
      return <AboutPane />;
  }
}

/** The row under the groups: 关于与更新 with the version, and a dot before it while a newer one waits. */
function VersionLine({ current, onOpen }: { current: boolean; onOpen: () => void }) {
  const { t } = useI18n();
  const { app_version: version, update } = useUiState();
  const news =
    update.state === "available" || update.state === "downloading"
      ? t("settings.versionLine.available")
      : update.state === "ready"
        ? t("settings.versionLine.ready")
        : undefined;
  const about = t("settings.group.about");
  return (
    <button
      id={tabId("about")}
      type="button"
      aria-label={[about, news, version].filter(Boolean).join(" · ")}
      aria-current={current ? "page" : undefined}
      data-testid="settings-version"
      onClick={onOpen}
      className={ROW_CLASS}>
      <RowIcon name="info" current={current} />
      <span className="min-w-0 flex-1">{t("settings.versionLine.name")}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {news !== undefined && (
          <span title={news} className="inline-flex" data-testid="settings-version-news">
            <Lamp tone="accent" size={6} label={news} />
          </span>
        )}
        {/* On the current page's surface only the full ink reads in every theme. */}
        <span
          className={`tabular-nums text-aux font-normal ${current ? "text-fg" : "text-fg-muted"}`}>
          {version}
        </span>
      </span>
    </button>
  );
}

/** The settings: on the app's canvas, a floating column with the search, the five groups
 *  (`@voltip/shared`'s `SETTINGS_GROUP_IDS`) and 关于与更新 with the version on the left; on the right
 *  the page's name with 关闭, and a fluid scrolling form. Every setting has its full control in one place, listed in
 *  the settings catalogue (docs/frontend.md §4). A page is read in parts (`SETTINGS_PARTS`), each
 *  with its few common rows first and 更多选项 last. Three of 连接's services are second-level pages
 *  with a way back in the header; 语音模型, 润色与问答模型, 用量, 词典 and 规则 are pages of the main layout,
 *  which their part leads to. Typing in the search puts the results in the page's place; opening one
 *  brings its row into view (`place.anchor`). One language per locale: no English eyebrows or key
 *  suffixes. Esc clears the search, then closes; ↑/↓ move between groups.
 *
 *  `request` counts the places asked for from outside (a link of the main window, the tray): a new
 *  one ends a search, which would cover the place, also when it is the one open already.
 *
 *  `frame`: `window` is 设置's own window (Windows, Linux; docs/frontend.md §4), whose title row
 *  and header drag that window, so the settings move on the desktop by themselves (user reports
 *  2026-11-19 and 2026-12-02); `dialog` is the modal over the main window (macOS, the browser
 *  preview), which drags nothing: the main window never moves with it. */
export function SettingsPanel({
  place,
  request,
  frame,
  onClose: close,
}: {
  place: SettingsPlace;
  request: number;
  frame: "dialog" | "window";
  onClose: () => void;
}) {
  const { section, page, anchor } = place;
  const content = useRef<HTMLDivElement>(null);
  const { navigate } = useRouter();
  const { t } = useI18n();
  // A new settings webview starts before the first core_state read. Keep its frame (drag,
  // Esc, close) usable if the shell shows it on timeout, without building a whole form for
  // empty settings or starting its device queries ahead of the read.
  const { state, error } = useBackend();
  const waiting = frame === "window" && state === undefined;
  const search = useSettingsSearch();
  const { searching, clear } = search;
  const { panel, nav, horizontal, glass, showWave, dark } = useSettingsSurface(
    searching ? undefined : section,
  );
  // While rendering, so that the page is there when the anchor below looks for its row.
  const [answered, setAnswered] = useState(request);
  if (answered !== request) {
    setAnswered(request);
    clear();
  }
  const drag = frame === "window" ? { "data-tauri-drag-region": "deep" } : {};

  // The page a modal covers stays mounted. Give back its focus when closing, unless something
  // else (another dialog or a page we navigated to) took over.
  useEffect(() => {
    if (frame !== "dialog") return undefined;
    const from = document.activeElement;
    return () => {
      if (
        from instanceof HTMLElement &&
        from.isConnected &&
        document.activeElement === document.body
      )
        from.focus({ preventScroll: true });
    };
  }, [frame]);

  // Opening the dialog (and moving between groups) lands focus on the active tab, or on 关于与更新;
  // on a second-level page, on the way back. The ring shows only to who uses the keyboard.
  useEffect(() => {
    document
      .getElementById(page === undefined ? tabId(section) : BACK_ID)
      ?.focus({ focusVisible: lastInputWasKeyboard() });
  }, [section, page]);

  // After the focus above: the setting asked for takes it.
  const shown = useCallback(() => {
    navigate(
      { name: "settings", section, ...(page === undefined ? {} : { page }) },
      { replace: true },
    );
  }, [navigate, section, page]);
  useSettingAnchor(anchor, shown);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The palette handles its own Esc first and marks it; the hotkey recorder swallows Esc; an
      // input method's Esc drops what it is composing.
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      e.stopPropagation();
      if (searching) {
        clear();
        focusSettingsSearch();
      } else close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [close, searching, clear]);

  const open = (next: SettingsSection) => {
    clear();
    navigate({ name: "settings", section: next });
  };
  const openHit = (hit: SettingHit) => {
    clear();
    navigate(settingRoute(hit.entry));
  };
  // On 关于与更新, which is no tab, the keys start from the last group.
  const tab: SettingsGroupId = section === "about" ? "connect" : section;
  const onTabKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    const at = SETTINGS_GROUP_IDS.indexOf(tab);
    const last = SETTINGS_GROUP_IDS.length - 1;
    const to =
      e.key === (horizontal ? "ArrowRight" : "ArrowDown")
        ? at === last
          ? 0
          : at + 1
        : e.key === (horizontal ? "ArrowLeft" : "ArrowUp")
          ? at === 0
            ? last
            : at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : undefined;
    const next = to === undefined ? undefined : SETTINGS_GROUP_IDS[to];
    if (next !== undefined) {
      e.preventDefault();
      open(next);
    } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing starts a search: the character goes to the field that now has the focus.
      focusSettingsSearch();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal={frame === "dialog" ? true : undefined}
      aria-labelledby={TITLE_ID}
      ref={panel}
      data-frame={frame}
      data-material={glass ? "glass" : "solid"}
      data-tone={dark ? "dark" : "light"}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          focusSettingsSearch();
        }
      }}
      className="settings-panel app-canvas flex overflow-clip">
      {glass && (
        <>
          <div className="pointer-events-none absolute inset-0 -z-1 overflow-clip">
            <i className="settings-light" aria-hidden />
          </div>
          {frame === "dialog" && (
            <div className="settings-rim overflow-clip" aria-hidden>
              <i className="settings-edge" />
            </div>
          )}
        </>
      )}
      <nav
        ref={nav}
        className="settings-nav flex shrink-0 flex-col rounded-panel border border-panel-edge bg-panel shadow-panel">
        <i aria-hidden data-nav-highlight="" className="settings-selection" />
        {/* In its own window the title row and the header drag that window (docs/frontend.md §4). */}
        <div {...drag} className="settings-brand flex select-none items-center">
          <Logo className="settings-logo" size={31} />
          <h2 id={TITLE_ID} className="text-section font-semibold text-fg">
            {t("settings.title")}
          </h2>
        </div>
        <div className="settings-find">
          <SettingsSearchField
            search={search}
            disabled={waiting}
            onOpen={openHit}
            onLeave={() => {
              document.getElementById(tabId(tab))?.focus();
            }}
          />
        </div>
        <ul
          role="tablist"
          aria-label={t("settings.groupsLabel")}
          aria-orientation={horizontal ? "horizontal" : "vertical"}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1"
          onKeyDown={onTabKey}>
          {SETTINGS_GROUP_IDS.map((id) => {
            const current = id === tab;
            const active = id === section && !searching;
            return (
              <li key={id}>
                <button
                  id={tabId(id)}
                  type="button"
                  role="tab"
                  aria-label={t(`settings.group.${id}`)}
                  title={horizontal ? t(`settings.group.${id}`) : undefined}
                  aria-selected={active}
                  tabIndex={current ? 0 : -1}
                  onClick={() => {
                    open(id);
                  }}
                  className={ROW_CLASS}>
                  <RowIcon name={GROUP_ICONS[id]} current={active} />
                  <span className="min-w-0">{t(`settings.group.${id}`)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {showWave && (
          <div aria-hidden className="settings-art">
            <div className="settings-wave" />
          </div>
        )}
        <div className="settings-version border-t border-border">
          <VersionLine
            current={section === "about" && !searching}
            onOpen={() => {
              open("about");
            }}
          />
        </div>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header {...drag} className="settings-header flex shrink-0 select-none items-center">
          <div className="flex min-w-0 items-center gap-2 leading-tight font-semibold text-fg">
            {!searching && page !== undefined && (
              <IconButton
                id={BACK_ID}
                icon="chevronLeft"
                size={28}
                className="-ml-2"
                label={t("settings.back", { name: t(`settings.group.${section}`) })}
                data-testid="settings-back"
                onClick={() => {
                  open(section);
                }}
              />
            )}
            <h2 className="settings-heading" data-testid="settings-heading">
              {searching
                ? t("settingsSearch.results")
                : page === undefined
                  ? t(`settings.group.${section}`)
                  : t(SETTINGS_PAGES[page].label)}
            </h2>
          </div>
          {searching && (
            <span className="text-aux text-fg-subtle" data-testid="settings-search-count">
              {t("settingsSearch.count", { n: search.hits.length })}
            </span>
          )}
          <div className="settings-actions ml-auto flex shrink-0 items-center">
            {!waiting && !searching && !page && section !== "about" && (
              <SettingsJump section={section} content={content} />
            )}
            <IconButton
              icon="close"
              className="settings-close"
              size={28}
              label={t("settings.close")}
              // While searching, Esc clears the search first: the line under the results says so.
              title={searching ? t("settings.close") : t("settings.closeTitle")}
              onClick={close}
            />
          </div>
        </header>
        {searching ? (
          <SettingsSearchResults search={search} onOpen={openHit} />
        ) : (
          // One scroll area per page (the key): a page always opens at its top. A shared one
          // kept the offset the previous one was read to, and WebKit could leave the panel
          // empty after the content under that offset got shorter.
          <div
            key={`${section}/${page ?? ""}`}
            ref={content}
            role="tabpanel"
            aria-labelledby={tabId(section)}
            aria-busy={waiting || undefined}
            className={`settings-content relative min-h-0 flex-1 ${PAGE_SCROLL} ${PAGE_MARGINS}`}
            data-testid="settings-content"
            data-section={section}
            data-page={page}>
            {waiting ? (
              <p role="status" className="text-body text-fg-muted">
                {error === undefined ? t("shell.readout.waitingCore") : t("shell.broken.title")}
              </p>
            ) : (
              <Page section={section} page={page} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Settings as a modal over the page beneath (`/settings/:section`): Esc, 关闭 and a click on the
 *  scrim close back to the router's `background`. Where the shell can, 设置 opens in a window of
 *  its own instead (`SettingsWindow`, docs/frontend.md §4). */
export function SettingsDialog({ place }: { place: SettingsPlace }) {
  const { navigate, background, visits } = useRouter();
  const close = useCallback(() => {
    navigate(background);
  }, [navigate, background]);
  const scrim = useScrimDismiss(close);
  return (
    <div
      className="settings-scrim fixed inset-0 z-50 flex items-center justify-center scrim"
      {...scrim}
      data-testid="settings-scrim">
      <SettingsPanel place={place} request={visits} frame="dialog" onClose={close} />
    </div>
  );
}
