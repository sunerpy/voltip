// What 说话 shows by itself on the phone (docs/dictation.md §40): what's new after an update, the
// Star invitation and the official account's sheet, one at a time and one a day, when the moment
// suits one. The closing of the built-in AI polish comes before them (its own tests:
// PolishClosing.test.tsx).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { type PromptsView, type WhatsNewBlock, defaultEngineSettings } from "@voltip/shared";
import { MOCK_PROMPT_STATS, MockBackend, type MockBackendOptions } from "@voltip/shared/mock";
import { AppState, DeviceEventEmitter, Dimensions } from "react-native";

import type { SaveQrCode } from "../../backend/qr-code";
import { openTab, renderApp } from "../../test/render";
import { USED, sampleContent, withWhatsNew } from "../../test/whats-new";
import { AFTER_PAGE_MS, AFTER_TAKE_MS, SHOWN_AFTER_MS } from "./AutoPrompts";
import { STAR_CARD_MS } from "./StarPrompt";

/** What's new since 0.4.0, up to the sample's newest version. */
const WHATS_NEW: Partial<PromptsView> = { whats_new: { since: "0.4.0", running: "0.4.3" } };

/** `prompts` due to someone who used the phone before. */
const due = (prompts: Partial<PromptsView>, more: MockBackendOptions = {}): MockBackendOptions => ({
  history: [USED],
  prompts,
  ...more,
});

const star = (moment: "first_success" | "long_use" | "saved_hour"): Partial<PromptsView> => ({
  star: moment,
  stats: MOCK_PROMPT_STATS[moment],
});

/** `ms` pass; long enough by default for a prompt to have come. */
const pass = (ms = 6000) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const back = () =>
  act(async () => {
    DeviceEventEmitter.emit("hardwareBackPress");
    await Promise.resolve();
  });

/** The app's state as Android reports it, moved by the test (`move`) until `restore`. */
function fakeAppState() {
  let now = "active";
  const listeners = new Set<(state: string) => void>();
  const real = {
    currentState: Object.getOwnPropertyDescriptor(AppState, "currentState"),
    addEventListener: Object.getOwnPropertyDescriptor(AppState, "addEventListener"),
  };
  Object.defineProperty(AppState, "currentState", { configurable: true, get: () => now });
  Object.defineProperty(AppState, "addEventListener", {
    configurable: true,
    value: (_type: string, listener: (state: string) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  });
  return {
    move: (state: string) =>
      act(async () => {
        now = state;
        for (const listener of listeners) listener(state);
        await Promise.resolve();
      }),
    restore: () => {
      for (const [name, was] of Object.entries(real))
        if (was !== undefined) Object.defineProperty(AppState, name, was);
    },
  };
}

/** What `prompt_shown` was told so far. */
function shownCalls(spy: jest.SpyInstance): unknown[] {
  return spy.mock.calls.filter(([name]) => name === "prompt_shown").map(([, args]) => args);
}

/** The app on `mock`'s backend, with the sample lists; `invoke` sees every command from the start. */
async function render(mock: MockBackendOptions, more: Parameters<typeof renderApp>[0] = {}) {
  const backend = new MockBackend({ role: "phone", ...mock });
  const invoke = jest.spyOn(backend, "invoke");
  const view = await renderApp({ backend, wrapper: withWhatsNew(), ...more });
  return { ...view, invoke };
}

const prompts = (backend: MockBackend) => backend.peek().prompts;

/** A one-finger touch that moved from (0, 0) at time 0 to `(dx, dy)` at `at` ms. */
function moved(dx: number, dy: number, at: number) {
  const touch = {
    touchActive: true,
    startPageX: 0,
    startPageY: 0,
    startTimeStamp: 0,
    previousPageX: 0,
    previousPageY: 0,
    previousTimeStamp: 0,
    currentPageX: dx,
    currentPageY: dy,
    currentTimeStamp: at,
  };
  return {
    nativeEvent: { touches: [touch] },
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: at,
      touchBank: [touch],
    },
  };
}

type PageHandlers = Record<
  | "onStartShouldSetResponderCapture"
  | "onMoveShouldSetResponderCapture"
  | "onMoveShouldSetResponder"
  | "onResponderGrant"
  | "onResponderMove"
  | "onResponderRelease",
  (event: ReturnType<typeof moved>) => unknown
>;

/** A sideways swipe of `dx` over the dialog's pages, in the order the responder system calls the
 *  handlers: the finger goes down, moves halfway (the pages claim it), on to `dx`, and lifts. */
async function swipe(dx: number) {
  const pages = screen.getByTestId("whats-new-pages").props as PageHandlers;
  await act(async () => {
    pages.onStartShouldSetResponderCapture(moved(0, 0, 0));
    const halfway = moved(dx / 2, 2, 500);
    // The capture phase measures the move; the bubble phase decides.
    pages.onMoveShouldSetResponderCapture(halfway);
    expect(pages.onMoveShouldSetResponder(halfway)).toBe(true);
    pages.onResponderGrant(halfway);
    const to = moved(dx, 4, 1_000);
    pages.onResponderMove(to);
    pages.onResponderRelease(to);
    await Promise.resolve();
  });
}

const page = () => screen.getByTestId("whats-new-page");

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("what's new after an update", () => {
  it("comes half a second after 说话 appears, with the phone's items alone, and counts as shown after three seconds", async () => {
    const { invoke } = await render(due(WHATS_NEW));
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await pass(AFTER_PAGE_MS - 100);
    expect(screen.queryByTestId("whats-new")).toBeNull();
    await pass(200);
    const dialog = within(screen.getByTestId("whats-new"));
    // Three versions have something for the phone.
    expect(dialog.getByText("自 0.4.0 以来的更新")).toBeOnTheScreen();
    expect(page()).toHaveTextContent("1 / 4");
    expect(dialog.getByTestId("whats-new-item-phone")).toBeOnTheScreen();
    expect(dialog.getByText("标题 phone")).toHaveProp("accessibilityRole", "header");
    expect(dialog.getByText("说明 phone")).toBeOnTheScreen();
    expect(dialog.getByText("版本 0.4.3 · 新功能")).toBeOnTheScreen();
    expect(dialog.getByTestId("whats-new-image")).toHaveStyle({ aspectRatio: 540 / 960 });
    expect(dialog.getByTestId("whats-new-later")).toHaveTextContent(
      "以后可以在「设置 › 关于与更新 › 新功能介绍」中再次查看。",
    );
    expect(dialog.getByTestId("whats-new-previous")).toBeDisabled();
    expect(shownCalls(invoke)).toEqual([]);
    await pass(SHOWN_AFTER_MS);
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
    // Seen, it stays until it is closed.
    expect(screen.getByTestId("whats-new")).toBeOnTheScreen();
  });

  it("turns its pages with the buttons and with a swipe, and ends on the fixes", async () => {
    const { invoke } = await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    await fireEvent.press(screen.getByTestId("whats-new-next"));
    expect(page()).toHaveTextContent("2 / 4");
    expect(screen.getByTestId("whats-new-item-setting")).toBeOnTheScreen();
    // A placeholder where an item has no screenshot.
    expect(screen.getByTestId("whats-new-picture")).toBeOnTheScreen();
    await swipe(-120);
    expect(page()).toHaveTextContent("3 / 4");
    expect(screen.getByText("版本 0.4.2 · 新功能")).toBeOnTheScreen();
    await swipe(120);
    expect(page()).toHaveTextContent("2 / 4");
    await fireEvent.press(screen.getByTestId("whats-new-previous"));
    expect(page()).toHaveTextContent("1 / 4");
    await swipe(120);
    expect(page()).toHaveTextContent("1 / 4");
    await swipe(-120);
    await swipe(-120);
    await swipe(-120);
    await swipe(-120);
    expect(page()).toHaveTextContent("4 / 4");
    const fixes = within(screen.getByTestId("whats-new-fixes"));
    expect(fixes.getByText("标题 fixed")).toBeOnTheScreen();
    expect(fixes.getByText("标题 olderFix")).toBeOnTheScreen();
    expect(fixes.getByText("标题 onlyFix")).toBeOnTheScreen();
    expect(fixes.queryByText("标题 desktopFix")).toBeNull();
    expect(fixes.getByText("版本 0.4.1")).toBeOnTheScreen();
    // The computers' items are not the phone's.
    expect(screen.queryByText("标题 desktop")).toBeNull();
    expect(screen.getByTestId("whats-new-next")).toHaveTextContent("完成");
    await fireEvent.press(screen.getByTestId("whats-new-next"));
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new")).toBeNull();
    });
    // Closed before its three seconds: it counts as shown then.
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
    await pass();
    expect(screen.queryByTestId("whats-new")).toBeNull();
    expect(shownCalls(invoke)).toHaveLength(1);
  });

  it("a short or slow move turns no page, and an upright one is the page's to scroll", async () => {
    await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    const pages = screen.getByTestId("whats-new-pages").props as PageHandlers;
    pages.onStartShouldSetResponderCapture(moved(0, 0, 0));
    pages.onMoveShouldSetResponderCapture(moved(4, 60, 100));
    expect(pages.onMoveShouldSetResponder(moved(4, 60, 100))).toBe(false);
    await swipe(-30);
    expect(page()).toHaveTextContent("1 / 4");
  });

  it("goes to the page an item names, and Android's back closes it", async () => {
    const { invoke } = await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    await fireEvent.press(screen.getByTestId("whats-new-go"));
    expect(await screen.findByTestId("phone-history")).toBeOnTheScreen();
    expect(screen.queryByTestId("whats-new")).toBeNull();
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
  });

  it("goes to the row of the setting an item names", async () => {
    await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    await fireEvent.press(screen.getByTestId("whats-new-next"));
    await fireEvent.press(screen.getByTestId("whats-new-go"));
    expect(await screen.findByTestId("phone-about")).toBeOnTheScreen();
    expect(screen.getByTestId("setting-auto_update")).toBeOnTheScreen();
  });

  it("is closed by Android's back, this time only", async () => {
    const { invoke, backend } = await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
    expect(prompts(backend)?.whats_new).toBeUndefined();
  });

  it("opens the full release notes, and says itself when the browser did not open", async () => {
    const { backend } = await render(due(WHATS_NEW));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    await fireEvent.press(screen.getByTestId("whats-new-notes"));
    expect(backend.releasePagesOpened).toEqual(["0.4.3"]);
    jest.spyOn(backend, "releasePageOpen").mockRejectedValueOnce(new Error("没有浏览器"));
    await fireEvent.press(screen.getByTestId("whats-new-notes"));
    expect(await screen.findByTestId("whats-new-problem")).toHaveTextContent("出错了 · 没有浏览器");
    await fireEvent.press(screen.getByTestId("whats-new-notes"));
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new-problem")).toBeNull();
    });
  });

  it("says that earlier versions are on the release page when the jump passed lists the app no longer has", async () => {
    await render(due({ whats_new: { since: "0.3.0", running: "0.4.3" } }));
    expect(
      await screen.findByTestId("whats-new-earlier", undefined, { timeout: 10_000 }),
    ).toHaveTextContent("更早版本的更新，请查看完整更新说明。");
  });

  it("names its one version", async () => {
    await render(due({ whats_new: { since: "0.4.2", running: "0.4.3" } }));
    const dialog = within(await screen.findByTestId("whats-new", undefined, { timeout: 10_000 }));
    expect(dialog.getByText("Voltip 0.4.3 新功能")).toBeOnTheScreen();
    expect(page()).toHaveTextContent("1 / 3");
  });

  it("with fixes alone comes as a sheet of one page", async () => {
    const { invoke } = await render(due({ whats_new: { since: "0.4.0", running: "0.4.1" } }));
    const sheet = within(
      await screen.findByTestId("whats-new-compact-sheet", undefined, { timeout: 10_000 }),
    );
    expect(sheet.getByText("Voltip 0.4.1 问题修复")).toHaveProp("accessibilityRole", "header");
    expect(sheet.getByText("标题 onlyFix")).toBeOnTheScreen();
    expect(sheet.getByTestId("whats-new-later")).toBeOnTheScreen();
    expect(screen.queryByTestId("whats-new")).toBeNull();
    await fireEvent.press(sheet.getByTestId("whats-new-done"));
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new-compact-sheet")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
  });

  it("with nothing for the phone is marked as seen without showing it, and takes no day", async () => {
    const computers: WhatsNewBlock<string>[] = [
      { version: "0.4.3", entries: [{ id: "desktop", kind: "feature", platforms: ["desktop"] }] },
    ];
    const { invoke } = await render(due({ ...WHATS_NEW, ...star("first_success") }), {
      wrapper: withWhatsNew(sampleContent(computers)),
    });
    expect(
      await screen.findByTestId("star-card", undefined, { timeout: 10_000 }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("whats-new")).toBeNull();
    expect(shownCalls(invoke)[0]).toEqual({ kind: "whats_new", silent: true });
  });
});

describe("one prompt at a time, one a day", () => {
  it("the built-in AI polish's closing comes first, and takes the day", async () => {
    const { invoke } = await render(due(WHATS_NEW, { refineClosing: "announced" }));
    const sheet = await screen.findByTestId("polish-closing-sheet", undefined, { timeout: 10_000 });
    expect(screen.queryByTestId("whats-new")).toBeNull();
    await fireEvent.press(within(sheet).getByTestId("polish-closing-later"));
    await waitFor(() => {
      expect(screen.queryByTestId("polish-closing-sheet")).toBeNull();
    });
    await pass();
    expect(screen.queryByTestId("whats-new")).toBeNull();
    expect(shownCalls(invoke)).toEqual([]);
  });

  it("what's new before the Star, which takes the day from it", async () => {
    const { invoke } = await render(due({ ...WHATS_NEW, ...star("long_use"), wechat: true }));
    await screen.findByTestId("whats-new", undefined, { timeout: 10_000 });
    expect(screen.queryByTestId("star-dialog")).toBeNull();
    await back();
    await pass();
    expect(screen.queryByTestId("star-dialog")).toBeNull();
    expect(screen.queryByTestId("wechat-sheet")).toBeNull();
    expect(shownCalls(invoke)).toEqual([{ kind: "whats_new" }]);
  });

  it("the Star before the official account", async () => {
    await render(due({ ...star("long_use"), wechat: true }));
    expect(
      await screen.findByTestId("star-dialog", undefined, { timeout: 10_000 }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("wechat-sheet")).toBeNull();
  });

  it("the account's sheet in a Chinese interface only", async () => {
    await render(due({ wechat: true }), { language: "en-US" });
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await pass();
    expect(screen.queryByTestId("wechat-sheet")).toBeNull();
  });

  it("nothing the Star page or the account was answered with comes again", async () => {
    await render(
      due({ ...star("long_use"), wechat: true, star_opened: true, wechat_followed: true }),
    );
    expect(await screen.findByTestId("phone-mic")).toBeOnTheScreen();
    await pass();
    expect(screen.queryByTestId("star-dialog")).toBeNull();
    expect(screen.queryByTestId("wechat-sheet")).toBeNull();
  });

  it("does not come over the first-run page of someone new", async () => {
    // Nothing counted, nothing in the history, no computer: an update from a version without the
    // record that was never used.
    await render({ prompts: WHATS_NEW });
    expect(await screen.findByTestId("phone-welcome")).toBeOnTheScreen();
    await pass();
    expect(screen.queryByTestId("whats-new")).toBeNull();
  });

  it("regression: comes after someone's first visit once the app is back from the background", async () => {
    // The first take made the visit a first one for as long as 说话 stayed open: in a phone app
    // that is days, and the first success was gone before it could come.
    const app = fakeAppState();
    try {
      const { backend } = await render({});
      expect(await screen.findByTestId("phone-welcome")).toBeOnTheScreen();
      await act(async () => {
        await backend.invoke("dictation_start");
      });
      await pass(1000);
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      await waitFor(() => {
        expect(backend.peek().dictation.phase.phase).toBe("done");
      });
      // The core counted three takes.
      await act(async () => {
        backend.setPrompts(star("first_success"));
        await Promise.resolve();
      });
      await pass();
      expect(screen.queryByTestId("star-card")).toBeNull();
      await app.move("background");
      await pass();
      expect(screen.queryByTestId("star-card")).toBeNull();
      await app.move("active");
      expect(
        await screen.findByTestId("star-card", undefined, { timeout: 10_000 }),
      ).toBeOnTheScreen();
    } finally {
      app.restore();
    }
  });

  /** A phone with its own recognition service and the history off: nothing in the history and
   *  nothing on the built-in services' meter, however much it was used. */
  const own: MockBackendOptions = {
    settings: {
      history: { enabled: false, keep: 20_000 },
      engines: { ...defaultEngineSettings(), asr_provider: "groq" },
    },
  };

  it("regression: comes to someone with their own recognition service and the history off", async () => {
    // 86 successful takes on 12 days made a first visit, and no prompt ever came.
    await render({ ...own, prompts: { ...WHATS_NEW, ...star("long_use") } });
    expect(
      await screen.findByTestId("whats-new", undefined, { timeout: 10_000 }),
    ).toBeOnTheScreen();
  });

  it("regression: the Star dialog comes to such a phone too", async () => {
    await render({ ...own, prompts: star("long_use") });
    expect(
      await screen.findByTestId("star-dialog", undefined, { timeout: 10_000 }),
    ).toBeOnTheScreen();
  });

  it("the polish's closing waits for the first-run page such a phone keeps, and what comes after it does not", async () => {
    await render({ ...own, prompts: star("long_use"), refineClosing: "announced" });
    expect(
      await screen.findByTestId("star-dialog", undefined, { timeout: 10_000 }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("polish-closing-sheet")).toBeNull();
  });

  it("waits while a take runs, and leaves its result to be read first", async () => {
    const { backend } = await render(due(star("first_success")));
    await screen.findByTestId("phone-mic");
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await pass();
    expect(screen.queryByTestId("star-card")).toBeNull();
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    await waitFor(() => {
      expect(backend.peek().dictation.phase.phase).toBe("done");
    });
    await pass(AFTER_TAKE_MS - 1000);
    expect(screen.queryByTestId("star-card")).toBeNull();
    expect(await screen.findByTestId("star-card")).toBeOnTheScreen();
  });

  it("comes over 说话 alone, gives way to a page opened over it and comes back with it", async () => {
    await render(due(star("saved_hour")));
    await openTab("settings");
    await pass();
    expect(screen.queryByTestId("star-card")).toBeNull();
    await openTab("talk");
    expect(await screen.findByTestId("star-card")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("open-this-device"));
    expect(await screen.findByTestId("phone-device")).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.queryByTestId("star-card")).toBeNull();
    });
    await back();
    expect(await screen.findByTestId("star-card")).toBeOnTheScreen();
  });
});

describe("the Star invitation", () => {
  it("after the first takes is a card over the page that goes by itself", async () => {
    const { invoke, backend } = await render(due(star("first_success")));
    const card = within(await screen.findByTestId("star-card", undefined, { timeout: 10_000 }));
    expect(card.getByText("已完成 3 次听写")).toBeOnTheScreen();
    expect(
      card.getByText("如果 Voltip 对你有帮助，欢迎在 GitHub 上为它点 Star。"),
    ).toBeOnTheScreen();
    await pass(SHOWN_AFTER_MS);
    expect(shownCalls(invoke)).toEqual([{ kind: "star", moment: "first_success" }]);
    await pass(STAR_CARD_MS);
    expect(screen.queryByTestId("star-card")).toBeNull();
    expect(backend.linksOpened).toEqual([]);
    expect(prompts(backend)?.star_opened).toBe(false);
  });

  it("去 GitHub Star opens the project's page, tells the core and thanks", async () => {
    const { backend } = await render(due(star("saved_hour")));
    const card = within(await screen.findByTestId("star-card", undefined, { timeout: 10_000 }));
    expect(card.getByText(/^Voltip 已为你节省 /)).toBeOnTheScreen();
    await fireEvent.press(card.getByTestId("star-open"));
    await waitFor(() => {
      expect(screen.queryByTestId("star-card")).toBeNull();
    });
    expect(backend.linksOpened).toEqual(["source"]);
    await waitFor(() => {
      expect(prompts(backend)?.star_opened).toBe(true);
    });
    expect(await screen.findByText("感谢你的支持")).toBeOnTheScreen();
  });

  it("a page that did not open says why, and the Star stays to be asked another time", async () => {
    const { backend, invoke } = await render(due(star("first_success")));
    await screen.findByTestId("star-card", undefined, { timeout: 10_000 });
    jest.spyOn(backend, "projectLinkOpen").mockRejectedValueOnce(new Error("没有浏览器"));
    await fireEvent.press(screen.getByTestId("star-open"));
    expect(await screen.findByText("出错了 · 没有浏览器")).toBeOnTheScreen();
    expect(invoke.mock.calls.some(([name]) => name === "star_opened")).toBe(false);
  });

  it("beside the rail of a phone on its side, the card keeps clear of it", async () => {
    const before = Dimensions.get("window");
    const side = { ...before, width: 915, height: 412 };
    Dimensions.set({ window: side, screen: side });
    try {
      await render(due(star("first_success")), {
        metrics: {
          frame: { x: 0, y: 0, width: 915, height: 412 },
          insets: { top: 0, right: 24, bottom: 16, left: 0 },
        },
      });
      await screen.findByTestId("star-card", undefined, { timeout: 10_000 });
      expect(screen.getByTestId("star-card-place")).toHaveStyle({
        left: 16 + 72 + 16,
        right: 40,
        bottom: 24,
      });
    } finally {
      await act(async () => {
        Dimensions.set({ window: before, screen: before });
        await Promise.resolve();
      });
    }
  });

  it("says a refusal that is no error object as it came", async () => {
    const { backend } = await render(due(star("first_success")));
    await screen.findByTestId("star-card", undefined, { timeout: 10_000 });
    jest.spyOn(backend, "projectLinkOpen").mockRejectedValueOnce("打不开");
    await fireEvent.press(screen.getByTestId("star-open"));
    expect(await screen.findByText("出错了 · 打不开")).toBeOnTheScreen();
  });

  it("✕ and 以后再说 close it this time only", async () => {
    const { invoke } = await render(due(star("first_success")));
    await fireEvent.press(await screen.findByTestId("star-close", undefined, { timeout: 10_000 }));
    await waitFor(() => {
      expect(screen.queryByTestId("star-card")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "star", moment: "first_success" }]);
  });

  it("after a while of use is a dialog with the figures, which back answers with 以后再说", async () => {
    const { invoke, backend } = await render(due(star("long_use")));
    const dialog = within(await screen.findByTestId("star-dialog", undefined, { timeout: 10_000 }));
    expect(dialog.getByText("Voltip 用得还顺手吗？")).toBeOnTheScreen();
    expect(
      dialog.getByText(/^你已使用 Voltip 12 天，完成了 86 次听写，大约节省了 /),
    ).toBeOnTheScreen();
    await back();
    await waitFor(() => {
      expect(screen.queryByTestId("star-dialog")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "star", moment: "long_use" }]);
    expect(backend.linksOpened).toEqual([]);
  });

  it("the dialog's 去 GitHub Star opens the page", async () => {
    const { backend } = await render(due(star("long_use")));
    await screen.findByTestId("star-dialog", undefined, { timeout: 10_000 });
    await fireEvent.press(screen.getByTestId("star-open"));
    await waitFor(() => {
      expect(backend.linksOpened).toEqual(["source"]);
    });
  });
});

describe("the official account's sheet", () => {
  const saved = (answer: Awaited<ReturnType<SaveQrCode>> = "saved") =>
    jest.fn<ReturnType<SaveQrCode>, []>(() => Promise.resolve(answer));

  it("puts the name to search for first, saves the code, and 已关注 ends it for good", async () => {
    const save = saved();
    const { backend, invoke } = await render(due({ wechat: true }), { saveQrCode: save });
    const sheet = within(await screen.findByTestId("wechat-sheet", undefined, { timeout: 10_000 }));
    expect(sheet.getByText("关注公众号 FirLab")).toHaveProp("accessibilityRole", "header");
    expect(sheet.getByText("在公众号 FirLab 了解 Voltip 的新版本和使用方法。")).toBeOnTheScreen();
    expect(sheet.getByLabelText("公众号 FirLab 的二维码")).toBeOnTheScreen();
    expect(sheet.getByText("复制名称后，在微信中搜索「FirLab」即可找到。")).toBeOnTheScreen();
    expect(sheet.getByText("也可以保存二维码，再用微信「扫一扫」识别。")).toBeOnTheScreen();
    expect(sheet.getByText("关注与否不影响 Voltip 的任何功能")).toBeOnTheScreen();
    await fireEvent.press(sheet.getByRole("button", { name: "复制“FirLab”" }));
    // The page's messages lie behind the sheet: it says so itself.
    expect(await sheet.findByTestId("wechat-said")).toHaveTextContent(
      "已复制“FirLab”，请在微信中搜索",
    );
    expect(backend.phoneClipboard).toBe("FirLab");
    await fireEvent.press(sheet.getByTestId("wechat-save"));
    await waitFor(() => {
      expect(sheet.getByTestId("wechat-said")).toHaveTextContent("二维码已保存到相册");
    });
    expect(save).toHaveBeenCalledTimes(1);
    // Neither answers it.
    expect(screen.getByTestId("wechat-sheet")).toBeOnTheScreen();
    await fireEvent.press(sheet.getByTestId("wechat-followed"));
    await waitFor(() => {
      expect(screen.queryByTestId("wechat-sheet")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "wechat" }]);
    await waitFor(() => {
      expect(prompts(backend)?.wechat_followed).toBe(true);
    });
    expect(await screen.findByText("感谢关注")).toBeOnTheScreen();
  });

  it("the share sheet before Android 10 says nothing more; a failure says so", async () => {
    const save = saved("shared");
    const { backend } = await render(due({ wechat: true }), { saveQrCode: save });
    const sheet = within(await screen.findByTestId("wechat-sheet", undefined, { timeout: 10_000 }));
    await fireEvent.press(sheet.getByTestId("wechat-save"));
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    expect(sheet.queryByTestId("wechat-said")).toBeNull();
    save.mockRejectedValueOnce(new Error("no gallery"));
    await fireEvent.press(sheet.getByTestId("wechat-save"));
    expect(await sheet.findByText("无法保存二维码")).toBeOnTheScreen();
    jest
      .spyOn(backend, "pasteText")
      .mockResolvedValueOnce({ kind: "failed", reason: "inject" })
      .mockRejectedValueOnce(new Error("gone"));
    await fireEvent.press(sheet.getByTestId("wechat-copy"));
    await waitFor(() => {
      expect(sheet.getByTestId("wechat-said")).toHaveTextContent("复制失败");
    });
    save.mockResolvedValueOnce("saved");
    await fireEvent.press(sheet.getByTestId("wechat-save"));
    await waitFor(() => {
      expect(sheet.getByTestId("wechat-said")).toHaveTextContent("二维码已保存到相册");
    });
    await fireEvent.press(sheet.getByTestId("wechat-copy"));
    await waitFor(() => {
      expect(sheet.getByTestId("wechat-said")).toHaveTextContent("复制失败");
    });
  });

  it("without a way to save the code offers the name alone; 以后再说 closes it this time only", async () => {
    const { backend, invoke } = await render(due({ wechat: true }), { language: "zh-TW" });
    const sheet = within(await screen.findByTestId("wechat-sheet", undefined, { timeout: 10_000 }));
    expect(sheet.getByText("關注公眾號 FirLab")).toBeOnTheScreen();
    expect(sheet.queryByTestId("wechat-save")).toBeNull();
    expect(sheet.queryByText(/掃一掃/)).toBeNull();
    await fireEvent.press(sheet.getByTestId("wechat-later"));
    await waitFor(() => {
      expect(screen.queryByTestId("wechat-sheet")).toBeNull();
    });
    expect(shownCalls(invoke)).toEqual([{ kind: "wechat" }]);
    expect(prompts(backend)?.wechat_followed).toBe(false);
  });
});
