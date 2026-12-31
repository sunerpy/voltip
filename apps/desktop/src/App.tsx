import { type Backend, type UiEvent, errorEventText, resolveLocale } from "@voltip/shared";
import {
  BackendProvider,
  type FeatureShell,
  FeatureShellProvider,
  I18nProvider,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppearanceProvider } from "./app/appearance";
import { FeedbackDraftProvider } from "./app/feedback-draft";
import {
  type Route,
  RouterProvider,
  isDialogRoute,
  routePath,
  settingsPlacePath,
  useRouter,
} from "./app/router";
import {
  type SettingsWindowHost,
  tauriSettingsWindowHost,
  useSettingsWindowSupported,
} from "./app/settings-window";
import { ShellProvider, useShell } from "./app/shell-context";
import type { TrayRequestSource } from "./app/tray-requests";
import type { SeenWindow } from "./app/window-seen";
import { AppIconsProvider } from "./features/apps/app-icons";
import { WhatsNewRoute } from "./features/whats-new/WhatsNewRoute";
import { Devices } from "./pages/Devices";
import { Dictionary } from "./pages/Dictionary";
import { FeedbackDialog } from "./pages/Feedback";
import { History } from "./pages/History";
import { Home } from "./pages/Home";
import { NotFound } from "./pages/NotFound";
import { Onboarding } from "./pages/Onboarding";
import { Models } from "./pages/Models";
import {
  LIVE_STATE,
  BLANK_STATE,
  COPIED_STATE,
  Overlay,
  isOverlayWindowState,
  LEARNED_STATE,
} from "./pages/Overlay";
import { Rules } from "./pages/Rules";
import { SettingsDialog } from "./pages/settings/SettingsDialog";
import { SettingsWindow } from "./pages/settings/SettingsWindow";
import { Usage } from "./pages/Usage";
import { PageBoundary } from "./shell/PageBoundary";
import { useScrollGutter } from "./shell/page-margins";
import { PageArea, Shell } from "./shell/Shell";

/** The pill spec sheet and the single sample pills run on made-up values: `pnpm dev` only.
 *  `import.meta.env.DEV` is a build-time constant, so a release build drops the import. */
const OverlaySheet = import.meta.env.DEV ? lazy(() => import("./pages/OverlaySheet")) : undefined;

function OverlayPreview({ state }: { state?: string }) {
  if (OverlaySheet === undefined) {
    return (
      <NotFound
        path={routePath(state === undefined ? { name: "overlay" } : { name: "overlay", state })}
      />
    );
  }
  return (
    <Suspense fallback={null}>
      <OverlaySheet state={state} />
    </Suspense>
  );
}

export interface AppProps {
  backend: Backend;
  /** Memory routing for tests; the real app reads `window.location`. */
  initialPath?: string;
  /** The OS / webview language `settings.locale = "system"` follows; defaults to `navigator.language`. */
  systemLanguage?: string;
  /** The tray menu's requests; defaults to the desktop shell's `voltip://tray` event. */
  traySource?: TrayRequestSource;
  /** The window 设置's own window runs in (docs/frontend.md §4); defaults to the Tauri window,
   *  `null` outside one. Tests hand in a fake. */
  settingsWindowHost?: SettingsWindowHost | null;
  /** What the main window asks to know whether the user has it in front (`useWindowSeen`);
   *  defaults to the Tauri window, `null` outside one. Tests hand in a fake. */
  windowSeen?: () => SeenWindow | null;
}

/** `/settings/<place>`, `/feedback` and `/whats-new` are modals over the last page that was not a dialog
 *  (`background`), so the page beneath stays mounted; it is inert and hidden from assistive tech
 *  while the dialog is open, and laid out as it is without one. Where the shell can (Windows,
 *  Linux), `/settings/<place>` opens 设置 in a window of its own instead and the main window stays
 *  on `background` (docs/frontend.md §4); if the shell cannot open it, 设置 is the dialog from then
 *  on. */
function Routes() {
  const { route, background, navigate } = useRouter();
  const { backend } = useBackend();
  const { t } = useI18n();
  const supported = useSettingsWindowSupported(backend);
  const [failed, setFailed] = useState(false);
  // Only the first request waits for the prepared window to paint. Later opens
  // can already have queued a different destination when that first one fails.
  const fallbackPlace = useRef<string | undefined>(undefined);
  // The place as text: the group, the page below it and the row to show.
  const toWindow =
    supported && !failed && route.name === "settings" ? settingsPlacePath(route) : undefined;
  const title = t("settings.windowTitle");
  useEffect(() => {
    if (toWindow === undefined) return;
    fallbackPlace.current = toWindow;
    navigate(background, { replace: true });
    const asDialog = () => {
      const place = fallbackPlace.current;
      if (place === undefined) return;
      fallbackPlace.current = undefined;
      setFailed(true);
      navigate(`/settings/${place}`);
    };
    backend.openSettingsWindow(toWindow, title).then((opened) => {
      if (!opened) asDialog();
    }, asDialog);
  }, [toWindow, background, navigate, backend, title]);
  // That window's route is drawn by `Frame`, never in the main window.
  if (route.name === "settings_window") return null;
  // Keep the page under the same parent on both edges of a dialog. Wrapping it only while
  // covered remounted it twice, losing search text and repeating its reads.
  const covered = isDialogRoute(route) && toWindow === undefined;
  const page = isDialogRoute(route) ? background : route;
  return (
    <>
      <PageArea pageName={page.name} covered={covered}>
        <Page route={page} />
      </PageArea>
      {covered && (
        // While the page is hidden from assistive technology, the dialog is the main content.
        <div role="main" className="contents">
          {route.name === "settings" ? (
            <SettingsDialog place={route} />
          ) : route.name === "whats_new" ? (
            <WhatsNewRoute />
          ) : (
            <FeedbackDialog />
          )}
        </div>
      )}
    </>
  );
}

type PageRoute = Exclude<
  Route,
  { name: "settings" | "settings_window" | "feedback" | "whats_new" }
>;

/** One page. An error in it stays in its place: the dialogs over it and the sidebar go on. */
function Page({ route }: { route: PageRoute }) {
  const { navigate } = useRouter();
  return (
    <PageBoundary
      at={routePath(route)}
      onFeedback={() => {
        navigate({ name: "feedback" });
      }}>
      <PageContent route={route} />
    </PageBoundary>
  );
}

function PageContent({ route }: { route: PageRoute }) {
  switch (route.name) {
    case "home":
      return <Home />;
    case "history":
      // Opened again on something else (a search from the command menu), it starts over on that.
      return (
        <History
          key={`${route.filter ?? ""} ${route.query ?? ""}`}
          initialFilter={route.filter}
          initialQuery={route.query}
        />
      );
    case "dictionary":
      return <Dictionary openSuggestions={route.view === "suggestions"} />;
    case "rules":
      return <Rules compose={route.compose === true} />;
    case "devices":
      return <Devices />;
    case "usage":
      return <Usage />;
    case "speech":
    case "ai":
      return <Models route={route} />;
    case "onboarding":
      return <Onboarding step={route.step} />;
    case "overlay":
      return <OverlayPreview state={route.state} />;
    case "notfound":
      return <NotFound path={route.path} />;
  }
}

/** Turns core events into toasts; identity-changed banners live on the devices page. */
function EventToasts({ onEvent }: { onEvent: (fn: (e: UiEvent) => void) => void }) {
  const shell = useShell();
  const { t, locale } = useI18n();
  const state = useUiState();
  const devices = useRef(state.devices);
  useEffect(() => {
    devices.current = state.devices;
  }, [state.devices]);
  const refusal = useRef<string | undefined>(undefined);
  useEffect(() => {
    onEvent((event) => {
      switch (event.type) {
        case "error": {
          // docs/dictation.md §39.4: each press of a second key is refused with an event of its own;
          // the newest one's toast takes the place of the one before.
          const switching = event.switch_refused !== undefined;
          if (switching && refusal.current !== undefined) shell.toasts.dismiss(refusal.current);
          const toast = shell.toast({
            message: t("app.error", { message: errorEventText(event, locale) }),
            duration: 5000,
            tone: "danger",
          });
          if (switching) refusal.current = toast;
          break;
        }
        case "trusted":
          shell.toast({ message: t("app.trusted", { name: event.name }), duration: 3000 });
          break;
        case "unpaired":
          shell.toast({ message: t("app.unpaired", { name: event.name }), duration: 5000 });
          break;
        case "message": {
          const from =
            devices.current.find((d) => d.device.public_key === event.from)?.device.name ??
            t("app.unknownDevice");
          shell.toast({ message: t("app.message", { from, body: event.body }), duration: 5000 });
          break;
        }
        case "identity_changed":
          shell.toast({
            message: t("app.identityChanged", { name: event.previous.name }),
            duration: 5000,
            tone: "danger",
          });
          break;
        case "state":
        case "identity":
        case "settings":
        case "relay":
        case "pairing":
        case "devices":
        case "hotkey":
        case "dictation":
        case "history":
        case "engines":
        case "update":
        case "models":
        case "dictionary":
        case "rules":
          break;
      }
    });
  }, [onEvent, shell, t, locale]);
  return null;
}

/** The UI language is the core's `settings.locale` (shared by the main window, the pill window
 *  and the phone); `system` follows the webview language. `<html lang>` follows the resolution. */
function LocaleProvider({
  systemLanguage,
  children,
}: {
  systemLanguage?: string;
  children: ReactNode;
}) {
  const { settings } = useUiState();
  const locale = resolveLocale(settings.locale, systemLanguage ?? navigator.language);
  return (
    <I18nProvider locale={locale} documentLang>
      {children}
    </I18nProvider>
  );
}

export function App({
  backend,
  initialPath,
  systemLanguage,
  traySource,
  settingsWindowHost,
  windowSeen,
}: AppProps) {
  const handler = useRef<((e: UiEvent) => void) | undefined>(undefined);
  const onEvent = useCallback((event: UiEvent) => {
    handler.current?.(event);
  }, []);
  const register = useCallback((fn: (e: UiEvent) => void) => {
    handler.current = fn;
  }, []);
  return (
    <BackendProvider backend={backend} onEvent={onEvent}>
      <LocaleProvider systemLanguage={systemLanguage}>
        <RouterProvider initialPath={initialPath}>
          <ShellProvider>
            <FeatureShellBridge>
              <AppearanceProvider>
                <EventToasts onEvent={register} />
                <Frame
                  traySource={traySource}
                  settingsWindowHost={settingsWindowHost}
                  windowSeen={windowSeen}
                />
              </AppearanceProvider>
            </FeatureShellBridge>
          </ShellProvider>
        </RouterProvider>
      </LocaleProvider>
    </BackendProvider>
  );
}

/** The shared features (`@voltip/ui`: provider cards, presets) report through the shell's toasts
 *  and confirmation dialog. */
function FeatureShellBridge({ children }: { children: ReactNode }) {
  const shell = useShell();
  const feature = useMemo<FeatureShell>(
    () => ({
      notify: (message, tone, action) => {
        shell.toast({
          message,
          // A message with something to press stays long enough to be read and reached.
          duration: tone === "danger" || action !== undefined ? 5000 : 3000,
          ...(tone === "danger" ? { tone } : {}),
          ...(action === undefined ? {} : { action }),
        });
      },
      confirm: shell.confirm,
    }),
    [shell],
  );
  return <FeatureShellProvider shell={feature}>{children}</FeatureShellProvider>;
}

/** The overlay window has no chrome, 设置's own window only the settings; every other route lives
 *  inside the shell. */
function Frame({
  traySource,
  settingsWindowHost,
  windowSeen,
}: {
  traySource?: TrayRequestSource;
  settingsWindowHost?: SettingsWindowHost | null;
  windowSeen?: () => SeenWindow | null;
}) {
  const { route } = useRouter();
  useScrollGutter();
  const host = useMemo(
    () => (settingsWindowHost === undefined ? tauriSettingsWindowHost() : settingsWindowHost),
    [settingsWindowHost],
  );
  const overlayWindow =
    route.name === "overlay" && route.state !== undefined && isOverlayWindowState(route.state);
  // `body[data-window="overlay"]` makes the document background transparent so only the pill paints.
  useEffect(() => {
    if (!overlayWindow) return;
    document.body.dataset.window = "overlay";
    return () => {
      delete document.body.dataset.window;
    };
  }, [overlayWindow]);
  if (overlayWindow) {
    return route.state === LIVE_STATE ||
      route.state === BLANK_STATE ||
      route.state === COPIED_STATE ||
      route.state === LEARNED_STATE ? (
      <Overlay state={route.state} />
    ) : (
      <OverlayPreview state={route.state} />
    );
  }
  if (route.name === "settings_window") {
    return (
      <PageBoundary at={routePath(route)}>
        <SettingsWindow place={route} host={host} />
      </PageBoundary>
    );
  }
  // The 反馈 draft belongs to the main window: the overlay window never stages files.
  return (
    <PageBoundary at="the window">
      <FeedbackDraftProvider>
        <AppIconsProvider>
          <Shell traySource={traySource} windowSeen={windowSeen}>
            {/* A dialog that fails; a page has its own boundary. */}
            <PageBoundary at={routePath(route)}>
              <Routes />
            </PageBoundary>
          </Shell>
        </AppIconsProvider>
      </FeedbackDraftProvider>
    </PageBoundary>
  );
}
