import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type SettingsPageId, isSettingsSection } from "@voltip/shared";
import {
  AI_ROUTE,
  HOME_ROUTE,
  PRESETS_ROUTE,
  SETTINGS_ROUTE,
  SPEECH_ROUTE,
  RouterProvider,
  currentLocationPath,
  isBackgroundRoute,
  isDialogRoute,
  parseRoute,
  parseSettingsPlace,
  routePath,
  settingRoute,
  settingsPlacePath,
  useRouter,
} from "./router";

describe("parseRoute / routePath", () => {
  it("maps every path and round-trips", () => {
    expect(parseRoute("/")).toEqual({ name: "home" });
    expect(parseRoute("/history")).toEqual({ name: "history" });
    expect(parseRoute("/history?filter=today")).toEqual({ name: "history", filter: "today" });
    expect(parseRoute("/dictionary")).toEqual({ name: "dictionary" });
    // docs/dictation.md §35: the learn notice's 查看 opens the learning suggestions.
    expect(parseRoute("/dictionary/suggestions")).toEqual({
      name: "dictionary",
      view: "suggestions",
    });
    expect(routePath({ name: "dictionary", view: "suggestions" })).toBe("/dictionary/suggestions");
    expect(routePath({ name: "dictionary" })).toBe("/dictionary");
    expect(parseRoute("/rules")).toEqual({ name: "rules" });
    // regression (2026-09-28): 语音模型 and 润色与问答模型 are pages of the main layout, no longer settings
    // groups; every older link (the `/engines` page, the `/settings/engine`, `/settings/speech` and
    // `/settings/refine` groups) lands on its page. `/settings/ai`, once such a link too, is the
    // group AI 与模型 now, which leads to both pages. 反馈 is a dialog like 设置
    // (user decision 2026-09-28), floating over the page it was opened from.
    expect(parseRoute("/speech")).toEqual({ name: "speech" });
    expect(parseRoute("/ai")).toEqual({ name: "ai" });
    expect(parseRoute("/feedback")).toEqual({ name: "feedback" });
    expect(SPEECH_ROUTE).toEqual({ name: "speech" });
    expect(AI_ROUTE).toEqual({ name: "ai" });
    for (const legacy of ["/engines", "/settings/engine", "/settings/speech"])
      expect(parseRoute(legacy)).toEqual(SPEECH_ROUTE);
    expect(parseRoute("/settings/refine")).toEqual(AI_ROUTE);
    expect(parseRoute("/settings/ai")).toEqual({ name: "settings", section: "ai" });
    expect(routePath(SPEECH_ROUTE)).toBe("/speech");
    expect(routePath(AI_ROUTE)).toBe("/ai");
    // The presets are under 设置 › AI 与模型 (docs/frontend.md §4), which their former address and the
    // preset menus' 管理预设… (docs/dictation.md §21) open; an unknown part is the page itself.
    expect(parseRoute("/ai/presets")).toEqual(PRESETS_ROUTE);
    expect(PRESETS_ROUTE).toEqual({ name: "settings", section: "ai", anchor: "presets" });
    expect(parseRoute("/ai/other")).toEqual(AI_ROUTE);
    expect(routePath(PRESETS_ROUTE)).toBe("/settings/ai?focus=presets");
    // docs/dictation.md §3.19: the list of the services, and one provider's form; an id the app
    // does not know is the page itself.
    expect(parseRoute("/ai?focus=providers")).toEqual({ name: "ai", anchor: "providers" });
    expect(parseRoute("/ai/provider/groq")).toEqual({ name: "ai", provider: "groq" });
    for (const path of ["/ai/provider", "/ai/provider/nobody", "/ai/provider/Groq"])
      expect(parseRoute(path)).toEqual(AI_ROUTE);
    expect(routePath({ name: "feedback" })).toBe("/feedback");
    for (const section of ["refine", "engine", "speech"])
      expect(isSettingsSection(section)).toBe(false);
    expect(isBackgroundRoute(SPEECH_ROUTE)).toBe(true);
    expect(isBackgroundRoute({ name: "feedback" })).toBe(false);
    expect(isDialogRoute({ name: "feedback" })).toBe(true);
    expect(isDialogRoute({ name: "settings", section: "about" })).toBe(true);
    expect(isDialogRoute(SPEECH_ROUTE)).toBe(false);
    // regression (2026-09-25): the Bridge & MCP page was removed; its old URL is a 404, not a page.
    expect(parseRoute("/bridge")).toEqual({ name: "notfound", path: "/bridge" });
    expect(parseRoute("/devices")).toEqual({ name: "devices" });
    // docs/dictation.md §27: the usage page, and 下载本机模型's way to the on-device models.
    expect(parseRoute("/usage")).toEqual({ name: "usage" });
    expect(isBackgroundRoute({ name: "usage" })).toBe(true);
    expect(parseRoute("/speech/local")).toEqual({ name: "speech", section: "local" });
    expect(parseRoute("/speech/other")).toEqual(SPEECH_ROUTE);
    expect(parseRoute("/speech/local?focus=vad_trim")).toEqual({
      name: "speech",
      section: "local",
      anchor: "vad_trim",
    });
    expect(parseRoute("/ai?focus=fallback")).toEqual({ name: "ai", anchor: "fallback" });
    // One default group for `Ctrl ,`, the sidebar, the tray and a link that names none.
    expect(SETTINGS_ROUTE).toEqual({ name: "settings", section: "general" });
    expect(parseRoute("/settings")).toEqual(SETTINGS_ROUTE);
    expect(parseRoute("/settings/speak")).toEqual({ name: "settings", section: "speak" });
    expect(parseRoute("/settings/bogus")).toEqual(SETTINGS_ROUTE);
    expect(parseRoute("/onboarding")).toEqual({ name: "onboarding", step: 1 });
    expect(parseRoute("/onboarding?step=3")).toEqual({ name: "onboarding", step: 3 });
    expect(parseRoute("/onboarding?step=9")).toEqual({ name: "onboarding", step: 1 });
    expect(parseRoute("#/overlay?state=listening")).toEqual({
      name: "overlay",
      state: "listening",
    });
    expect(parseRoute("/overlay")).toEqual({ name: "overlay" });
    expect(parseRoute("/rules?new=1")).toEqual({ name: "rules", compose: true });
    expect(parseRoute("/rules?new=0")).toEqual({ name: "rules" });
    expect(routePath({ name: "rules", compose: true })).toBe("/rules?new=1");
    expect(routePath({ name: "rules" })).toBe("/rules");
    expect(parseRoute("/nope")).toEqual({ name: "notfound", path: "/nope" });
    for (const path of [
      "/",
      "/history",
      "/history?filter=week",
      "/dictionary",
      "/rules",
      "/devices",
      "/settings/speak",
      "/settings/general?focus=theme",
      "/settings/connect/service",
      "/settings/connect/service?focus=service_token",
      "/settings-window/connect/mcp",
      "/speech",
      "/speech/local",
      "/speech/local?focus=vad_trim",
      "/usage",
      "/ai",
      "/ai?focus=fallback",
      "/ai/provider/groq",
      "/feedback",
      "/onboarding",
      "/onboarding?step=2",
      "/overlay",
      "/overlay?state=armed",
      "/nope",
    ]) {
      expect(routePath(parseRoute(path))).toBe(path);
    }
    expect(isSettingsSection("about")).toBe(true);
    expect(isSettingsSection("x")).toBe(false);
  });

  it("regression: every former settings group opens where its settings are now", () => {
    const moved = {
      // The groups the settings had before, each at the part that has its settings now.
      recording: "speak?focus=keys",
      dictation: "speak?focus=text",
      polish: "ai?focus=polish",
      models: "ai?focus=services",
      scenes: "ai?focus=scenes",
      privacy: "data?focus=history",
      devices: "connect?focus=phones",
      network: "connect?focus=proxy",
      general: "general",
      about: "about",
      // The groups before those, and their second-level pages.
      hotkey: "speak?focus=keys",
      microphone: "speak?focus=microphone",
      scene: "ai?focus=scenes",
      appearance: "general?focus=theme",
      service: "connect/service",
      mcp: "connect/mcp",
      smart_home: "connect/smart_home",
      // Their second-level pages; the proxy is a part of 连接 itself now.
      "network/service": "connect/service",
      "network/mcp": "connect/mcp",
      "network/smart_home": "connect/smart_home",
      "network/proxy": "connect?focus=proxy",
    };
    const opened = Object.keys(moved).map((before) => {
      // 设置's own window takes the same names from the shell.
      const place = parseSettingsPlace(before);
      return [
        before,
        routePath(parseRoute(`/settings/${before}`)),
        place && settingsPlacePath(place),
      ];
    });
    expect(opened).toEqual(
      Object.entries(moved).map(([before, now]) => [before, `/settings/${now}`, now]),
    );
    // A link to a row keeps it over the group's own.
    expect(parseRoute("/settings/appearance?focus=density")).toEqual({
      name: "settings",
      section: "general",
      anchor: "density",
    });
    expect(parseSettingsPlace("recording?focus=activation")).toEqual({
      section: "speak",
      anchor: "activation",
    });
  });

  it("a second-level page belongs to its group", () => {
    expect(parseRoute("/settings/connect/mcp")).toEqual({
      name: "settings",
      section: "connect",
      page: "mcp",
    });
    expect(parseRoute("/settings/connect/bogus")).toEqual({ name: "settings", section: "connect" });
    expect(parseRoute("/settings/general/mcp")).toEqual(SETTINGS_ROUTE);
    expect(parseSettingsPlace("connect/service?focus=service_token")).toEqual({
      section: "connect",
      page: "service",
      anchor: "service_token",
    });
    // The settings window stays where it is for a group there never was.
    expect(parseSettingsPlace("")).toBeUndefined();
    expect(parseSettingsPlace("engines")).toBeUndefined();
  });

  it("every setting of the catalogue leads to its row, in the settings or on its page", () => {
    const at = (page: SettingsPageId | undefined) =>
      settingRoute({
        part: "services",
        anchor: "fallback",
        ...(page === undefined ? {} : { page }),
      });
    expect(at(undefined)).toEqual({ name: "settings", section: "ai", anchor: "fallback" });
    expect(at("speech")).toEqual({ name: "speech", anchor: "fallback" });
    expect(at("speech_local")).toEqual({ name: "speech", section: "local", anchor: "fallback" });
    expect(at("ai")).toEqual({ name: "ai", anchor: "fallback" });
    expect(at("usage")).toEqual({ name: "usage" });
    expect(at("dictionary")).toEqual({ name: "dictionary" });
    expect(at("rules")).toEqual({ name: "rules" });
    expect(at("phones")).toEqual({ name: "devices" });
    expect(settingRoute({ part: "integrations", page: "mcp", anchor: "mcp_access" })).toEqual({
      name: "settings",
      section: "connect",
      page: "mcp",
      anchor: "mcp_access",
    });
    expect(settingRoute({ part: "proxy", anchor: "proxy" })).toEqual({
      name: "settings",
      section: "connect",
      anchor: "proxy",
    });
  });

  it("prefers the hash route for the overlay window", () => {
    expect(currentLocationPath({ hash: "#/overlay?state=armed", pathname: "/", search: "" })).toBe(
      "/overlay?state=armed",
    );
    expect(currentLocationPath({ hash: "", pathname: "/history", search: "?filter=today" })).toBe(
      "/history?filter=today",
    );
  });
});

function Probe() {
  const { path, route, background, navigate } = useRouter();
  return (
    <div>
      <span data-testid="path">{path}</span>
      <span data-testid="route">{route.name}</span>
      <span data-testid="background">{routePath(background)}</span>
      <button
        onClick={() => {
          navigate("/history");
        }}>
        go
      </button>
      <button
        onClick={() => {
          navigate({ name: "settings", section: "speak" });
        }}>
        settings
      </button>
    </div>
  );
}

describe("RouterProvider", () => {
  it("navigates in memory mode without touching history", async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, "pushState");
    render(
      <RouterProvider initialPath="/devices">
        <Probe />
      </RouterProvider>,
    );
    expect(screen.getByTestId("route")).toHaveTextContent("devices");
    await user.click(screen.getByText("go"));
    expect(screen.getByTestId("path")).toHaveTextContent("/history");
    await user.click(screen.getByRole("button", { name: "settings" }));
    expect(screen.getByTestId("path")).toHaveTextContent("/settings/speak");
    expect(push).not.toHaveBeenCalled();
  });

  it("uses window.location and history in browser mode, following popstate and hash routes", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/rules");
    const { unmount } = render(
      <RouterProvider>
        <Probe />
      </RouterProvider>,
    );
    expect(screen.getByTestId("route")).toHaveTextContent("rules");
    await user.click(screen.getByText("go"));
    expect(window.location.pathname).toBe("/history");
    act(() => {
      window.history.pushState(null, "", "/devices");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("route")).toHaveTextContent("devices");
    unmount();
    window.location.hash = "#/overlay";
    render(
      <RouterProvider>
        <Probe />
      </RouterProvider>,
    );
    expect(screen.getByTestId("route")).toHaveTextContent("overlay");
    await user.click(screen.getByText("go"));
    expect(window.location.hash).toBe("#/history");
    window.location.hash = "";
    window.history.replaceState(null, "", "/");
  });

  it("regression: background tracks the last non-settings route and ignores onboarding / overlay / notfound", async () => {
    const user = userEvent.setup();
    function Walk() {
      const { navigate } = useRouter();
      return (
        <>
          {["/onboarding?step=2", "/overlay?state=armed", "/nope", "/history?filter=today"].map(
            (p) => (
              <button
                key={p}
                onClick={() => {
                  navigate(p);
                }}>
                {p}
              </button>
            ),
          )}
        </>
      );
    }
    // A deep link straight into settings sits over home.
    render(
      <RouterProvider initialPath="/settings/hotkey">
        <Probe />
        <Walk />
      </RouterProvider>,
    );
    expect(screen.getByTestId("route")).toHaveTextContent("settings");
    expect(screen.getByTestId("background")).toHaveTextContent("/");
    // Chrome-less routes never become the background.
    for (const p of ["/onboarding?step=2", "/overlay?state=armed", "/nope"]) {
      await user.click(screen.getByText(p));
      expect(screen.getByTestId("path")).toHaveTextContent(p);
      expect(screen.getByTestId("background")).toHaveTextContent(/^\/$/);
    }
    // A real page does, including its query, and stays while settings is open.
    await user.click(screen.getByText("/history?filter=today"));
    expect(screen.getByTestId("background")).toHaveTextContent("/history?filter=today");
    await user.click(screen.getByRole("button", { name: "settings" }));
    expect(screen.getByTestId("route")).toHaveTextContent("settings");
    expect(screen.getByTestId("background")).toHaveTextContent("/history?filter=today");
    await user.click(screen.getByRole("button", { name: "settings" }));
    expect(screen.getByTestId("background")).toHaveTextContent("/history?filter=today");
    await user.click(screen.getByText("go"));
    expect(screen.getByTestId("background")).toHaveTextContent(/^\/history$/);

    expect(HOME_ROUTE).toEqual({ name: "home" });
    expect(isBackgroundRoute({ name: "devices" })).toBe(true);
    expect(isBackgroundRoute({ name: "settings", section: "about" })).toBe(false);
    expect(isBackgroundRoute({ name: "onboarding", step: 1 })).toBe(false);
    expect(isBackgroundRoute({ name: "overlay" })).toBe(false);
    expect(isBackgroundRoute({ name: "notfound", path: "/x" })).toBe(false);
  });

  it("regression: /engines opens the 语音模型 page, which becomes the background a settings dialog floats over", async () => {
    const user = userEvent.setup();
    function Engines() {
      const { navigate } = useRouter();
      return (
        <button
          onClick={() => {
            navigate("/engines");
          }}>
          engines
        </button>
      );
    }
    render(
      <RouterProvider initialPath="/engines">
        <Probe />
        <Engines />
      </RouterProvider>,
    );
    expect(screen.getByTestId("route")).toHaveTextContent("speech");
    expect(screen.getByTestId("background")).toHaveTextContent(/^\/speech$/);
    await user.click(screen.getByText("go"));
    expect(screen.getByTestId("route")).toHaveTextContent("history");
    await user.click(screen.getByRole("button", { name: "engines" }));
    expect(screen.getByTestId("route")).toHaveTextContent("speech");
    expect(screen.getByTestId("background")).toHaveTextContent(/^\/speech$/);
    // Settings float over the model page like over any other page.
    await user.click(screen.getByRole("button", { name: "settings" }));
    expect(screen.getByTestId("route")).toHaveTextContent("settings");
    expect(screen.getByTestId("background")).toHaveTextContent(/^\/speech$/);
  });

  it("guards hook usage", () => {
    expect(() => render(<Probe />)).toThrow("useRouter must be used inside <RouterProvider>");
  });
});
