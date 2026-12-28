// The settings catalogue against the pages (docs/frontend.md §4): every entry's anchor is a row of
// the page it names, the search and Ctrl K bring that row into view, and no page but that one has
// the row or a control of its name. A setting that moves has to move in the catalogue too, and a
// second form of one fails here.
import {
  SETTINGS_CATALOG,
  SETTINGS_SECTION_IDS,
  SETTINGS_SUBPAGE_IDS,
  type SettingEntry,
  createTranslator,
  defaultRecordingSettings,
  searchSettings,
  settingsFor,
} from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { type Route, routePath, settingRoute } from "../../app/router";
import { renderApp } from "../../test/render";

const zh = createTranslator("zh-CN");
const DESKTOP = SETTINGS_CATALOG.filter((e) => e.platforms.includes("desktop"));

/** A core with everything a page can show: both sources at once, the shortcut's threshold, a proxy
 *  of its own and a session whose shortcuts do not reach every window, on the mock's desktop with
 *  the built-in service. */
function everything() {
  const backend = new MockBackend({
    settings: {
      activation: "hold_or_toggle",
      recording: { ...defaultRecordingSettings(), source: "mixed" },
      proxy: { mode: "manual", server: "http://127.0.0.1:7890", username: null, no_proxy: "" },
    },
  });
  const { hotkey } = backend.peek();
  if (hotkey.capabilities)
    backend.publish({
      type: "hotkey",
      ...hotkey,
      capabilities: { ...hotkey.capabilities, everywhere: false },
    });
  return backend;
}

/** Where an entry's row is, without the row itself; one key per page. */
function pageOf(entry: SettingEntry): string {
  return routePath(place(entry));
}
function place(entry: SettingEntry): Route {
  const route = settingRoute(entry);
  if ("anchor" in route) {
    const { anchor: _anchor, ...rest } = route;
    return rest;
  }
  return route;
}

/** The part of the document that is this page: the settings dialog's content, an open drawer, or
 *  the page itself; never what lies inert beneath a dialog. */
function scope(): HTMLElement {
  return (
    screen.queryByTestId("settings-content") ??
    screen.queryByRole("dialog") ??
    screen.getByRole("main")
  );
}

function rows(): HTMLElement[] {
  return [...scope().querySelectorAll<HTMLElement>("[data-setting]")];
}

/** What can be set here, by the names a screen reader gives the controls. */
function controls(): string[] {
  const names = new Set<string>();
  for (const role of ["switch", "radiogroup", "listbox", "spinbutton", "combobox", "textbox"])
    within(scope()).queryAllByRole(role, {
      name: (name) => {
        names.add(name);
        return true;
      },
    });
  return [...names];
}

/** Controls that go by what they hold or by their state, not by a setting's name: the switch of each
 *  scene, the text the presets are tried on, what the pill's preview shows, and the clean-up's
 *  switch, whose row has the name. */
const NAMED_OTHERWISE = [
  /^启用 /,
  zh.t("presets.editor.trial.sample"),
  zh.t("settings.appearance.overlayStyle.preview.kind"),
  zh.t("engines.refineOn"),
];

async function openPage(path: string) {
  const { backend } = renderApp({ path, backend: everything() });
  await screen.findByRole("main");
  if (path.startsWith("/settings")) await screen.findByTestId("settings-content");
  if (path === "/speech/local") await screen.findByTestId("local-models");
  // The microphones come from the native side a moment later.
  if (path === "/settings/speak")
    await screen.findByRole("combobox", { name: zh.t("settings.microphone.device") });
  return backend;
}

/** A page of its own (用量, 词典, 规则, 手机) is the setting: it has no row to point at. */
const whole = (entry: SettingEntry) => !("anchor" in settingRoute(entry));

const PAGES = [...new Set(DESKTOP.map(pageOf))];

describe("the settings catalogue and the pages", () => {
  it("covers every page of the settings, the second-level ones and the pages they lead to", () => {
    const state = everything().peek();
    expect(settingsFor("desktop", state).map((e) => e.id)).toEqual(DESKTOP.map((e) => e.id));
    expect(PAGES.filter((p) => p.startsWith("/settings"))).toEqual(
      SETTINGS_SECTION_IDS.flatMap((section) => [
        `/settings/${section}`,
        ...(section === "connect"
          ? SETTINGS_SUBPAGE_IDS.map((id) => `/settings/connect/${id}`)
          : []),
      ]),
    );
    expect(PAGES.filter((p) => !p.startsWith("/settings"))).toEqual([
      "/speech",
      "/ai",
      "/speech/local",
      "/usage",
      "/dictionary",
      "/rules",
      "/devices",
    ]);
  });

  it.each(PAGES)("%s has the row of every entry that names it", async (path) => {
    await openPage(path);
    const entries = DESKTOP.filter((e) => pageOf(e) === path);
    // A page that is a setting as a whole is there by its own name.
    if (entries.every(whole)) await screen.findByTestId(`page-${path.slice(1)}`);
    const anchors = rows().map((el) => el.dataset.setting);
    const missing = entries.filter((e) => !whole(e) && !anchors.includes(e.anchor));
    expect(missing.map((e) => e.id)).toEqual([]);
    // One row each, and every marked row is in the catalogue: the search can find it.
    expect(anchors.filter((a, i) => anchors.indexOf(a) !== i)).toEqual([]);
    const known = new Set(DESKTOP.map((e) => e.anchor));
    expect(anchors.filter((a) => a !== undefined && !known.has(a))).toEqual([]);
  });

  it("gives every setting its full form on one page only", async () => {
    const rowsAt = new Map<string, Set<string>>();
    const controlsAt = new Map<string, Set<string>>();
    const note = (map: Map<string, Set<string>>, key: string, path: string) =>
      map.set(key, (map.get(key) ?? new Set()).add(path));
    for (const path of PAGES) {
      await openPage(path);
      for (const row of rows()) note(rowsAt, row.dataset.setting ?? "", path);
      for (const name of controls()) note(controlsAt, name, path);
      cleanup();
    }
    const twice = (map: Map<string, Set<string>>) =>
      [...map].filter(([, at]) => at.size > 1).map(([name, at]) => [name, ...at]);
    expect(twice(rowsAt)).toEqual([
      // The same section of two pages, one per service.
      ["providers", "/speech", "/ai"],
      ["fallback", "/speech", "/ai"],
    ]);
    expect(twice(controlsAt)).toEqual([
      // The fallback form of either service, and the port of either local server.
      ["额度用完后改用备用模型", "/speech", "/ai"],
      ["服务出错时也改用备用模型", "/speech", "/ai"],
      ["服务商", "/speech", "/ai"],
      ["模型", "/speech", "/ai"],
      ["端口", "/settings/connect/service", "/settings/connect/mcp"],
    ]);
    expect(controlsAt.size).toBeGreaterThan(40);
  });

  it.each(PAGES.filter((path) => DESKTOP.some((e) => pageOf(e) === path && !whole(e))))(
    "regression: %s is found by the name of each control on it",
    async (path) => {
      const backend = await openPage(path);
      const names = controls().filter(
        (name) => !NAMED_OTHERWISE.some((o) => (typeof o === "string" ? o === name : o.test(name))),
      );
      const found = (name: string) =>
        searchSettings(name, { platform: "desktop", state: backend.peek(), i18n: zh }).some(
          (hit) => pageOf(hit.entry) === path,
        );
      expect(names.filter((name) => !found(name))).toEqual([]);
    },
  );

  it.each(DESKTOP.filter((e) => !whole(e)).map((e) => [e.id, e] as const))(
    "%s: its link opens the page with the row in view, unfolded and focused",
    async (_, entry) => {
      const path = routePath(settingRoute(entry));
      expect(path).toContain(`focus=${entry.anchor}`);
      renderApp({ path, backend: everything() });
      const row = () => rows().find((el) => el.dataset.setting === entry.anchor);
      await waitFor(() => {
        expect(row()).toHaveAttribute("data-setting-shown");
      });
      expect(row()?.contains(document.activeElement)).toBe(true);
      expect(row()?.closest("details:not([open])") ?? null).toBeNull();
    },
  );
});
