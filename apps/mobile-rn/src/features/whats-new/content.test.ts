// The lists the app carries against the phone (docs/dictation.md §40): every screenshot a phone's
// item names is bundled, and every page or setting it leads to is one of the phone's.
import { SETTINGS_CATALOG, type TFunction, WHATS_NEW_MANIFESTS, appliesTo } from "@voltip/shared";

import type { RootNavigation } from "../../routes";
import { BUNDLED_WHATS_NEW, PHONE_PLATFORM, bundledImage } from "./content";
import { whatsNewGo } from "./navigation";
import { SWIPE_DISTANCE, SWIPE_VELOCITY, swipeStep, whatsNewPages } from "./WhatsNewDialog";

const PHONE_ENTRIES = WHATS_NEW_MANIFESTS.flatMap((block) => block.entries).filter((e) =>
  appliesTo(e, PHONE_PLATFORM),
);

describe("the bundled new features on the phone", () => {
  it("has the screenshot of every phone's item that names one", () => {
    const missing = PHONE_ENTRIES.filter(
      (e) => e.image !== undefined && bundledImage(e.image) === undefined,
    );
    expect(missing.map((e) => e.id)).toEqual([]);
    expect(bundledImage("not-a-screenshot")).toBeUndefined();
    // Not a key an object has by itself.
    expect(bundledImage("constructor")).toBeUndefined();
  });

  it("leads to the phone's settings only", () => {
    const phone = new Set(
      SETTINGS_CATALOG.filter((e) => e.platforms.includes("phone")).map((e) => e.id),
    );
    const astray = PHONE_ENTRIES.filter(
      (e) => e.goTo !== undefined && "setting" in e.goTo && !phone.has(e.goTo.setting),
    );
    expect(astray.map((e) => e.id)).toEqual([]);
  });

  it("reads an item's words from the dictionary", () => {
    const keys: string[] = [];
    const t = ((key: string) => {
      keys.push(key);
      return key;
    }) as TFunction;
    expect(BUNDLED_WHATS_NEW.text("sample" as never, t)).toEqual({
      title: "whatsNew.entries.sample.title",
      body: "whatsNew.entries.sample.body",
    });
    expect(keys).toEqual(["whatsNew.entries.sample.title", "whatsNew.entries.sample.body"]);
  });

  it("has no page without a new feature", () => {
    expect(whatsNewPages([])).toEqual([]);
    expect(whatsNewPages([{ version: "0.4.1", entries: [] }])).toEqual([]);
  });
});

describe("a swipe over the pages", () => {
  it("turns to the next page to the left and back to the right, far or fast enough", () => {
    expect(swipeStep(-SWIPE_DISTANCE, 0)).toBe(1);
    expect(swipeStep(SWIPE_DISTANCE, 0)).toBe(-1);
    expect(swipeStep(-10, -SWIPE_VELOCITY)).toBe(1);
    expect(swipeStep(10, SWIPE_VELOCITY)).toBe(-1);
    expect(swipeStep(-SWIPE_DISTANCE + 1, -SWIPE_VELOCITY + 0.01)).toBe(0);
  });
});

describe("where an item leads", () => {
  const navigation = () => {
    const dispatch = jest.fn();
    const navigate = jest.fn();
    return { dispatch, navigate, nav: { dispatch, navigate } as unknown as RootNavigation };
  };

  it("goes back to a tab, pushes a page of its own, and opens 设置 for a setting that is gone", () => {
    const { nav, dispatch, navigate } = navigation();
    whatsNewGo(nav, { page: "home" });
    whatsNewGo(nav, { page: "history" });
    whatsNewGo(nav, { page: "rules" });
    whatsNewGo(nav, { page: "usage" });
    whatsNewGo(nav, { setting: "gone" as never });
    expect(dispatch.mock.calls.map(([action]) => action as unknown)).toEqual([
      expect.objectContaining({
        type: "POP_TO",
        payload: expect.objectContaining({ name: "Tabs", params: { screen: "Talk" } }),
      }),
      expect.objectContaining({
        type: "POP_TO",
        payload: expect.objectContaining({ name: "Tabs", params: { screen: "History" } }),
      }),
      expect.objectContaining({
        type: "POP_TO",
        payload: expect.objectContaining({ name: "Tabs", params: { screen: "Settings" } }),
      }),
    ]);
    expect(navigate.mock.calls).toEqual([["Rules"], ["Usage"]]);
  });
});
