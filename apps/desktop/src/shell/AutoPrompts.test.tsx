// What the main window shows by itself (docs/dictation.md §40): what's new after an update, the
// invitation to star Voltip, the official account's card. One at a time, in their order, when the
// window is in front of the user and nothing else has it; each counts as shown at its close or after
// three seconds on screen. The closing of the built-in polish comes before them
// (`PolishClosing.test.tsx` has the rest of it).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zhT } from "@voltip/shared";
import { type MockBackendOptions, type MockPrompt, mockPrompts } from "@voltip/shared/mock";
import { PROJECT_REPOSITORY } from "../app/project-links";
import type { SeenWindow } from "../app/window-seen";
import { MockBackend } from "../test/mock";
import { renderApp } from "../test/render";
import { withWhatsNew } from "../test/whats-new";
import { IDLE_MS, UPTIME_MS } from "./AutoPrompts";

const t = zhT.t;
const WHATS_NEW = "自 0.4.0 以来的更新";
const LONG_USE = t("prompts.star.longUse.title");
const WECHAT = t("prompts.wechat.title");
const POLISH = "内置 AI 润色将于 2027 年 1 月 15 日关闭";

/** The window as the system has it; `changed` is its event. */
function fakeWindow(shown = { visible: true, minimized: false, focused: true }) {
  const handlers: (() => void)[] = [];
  const seen: SeenWindow = {
    isVisible: () => Promise.resolve(shown.visible),
    isMinimized: () => Promise.resolve(shown.minimized),
    isFocused: () => Promise.resolve(shown.focused),
    onChanged: (handler) => {
      handlers.push(handler);
      return Promise.resolve(() => undefined);
    },
  };
  return {
    shown,
    factory: () => seen,
    changed: () => {
      act(() => {
        for (const handler of handlers) handler();
      });
    },
  };
}

function open({
  due = [],
  moment,
  since = "0.4.0",
  path = "/",
  mock = {},
  windowSeen,
  systemLanguage,
}: {
  due?: MockPrompt[];
  moment?: "first_success" | "long_use" | "saved_hour";
  since?: string;
  path?: string;
  mock?: MockBackendOptions;
  windowSeen?: () => SeenWindow | null;
  systemLanguage?: string;
} = {}) {
  const backend = new MockBackend({
    ...mock,
    prompts: mockPrompts(due, { since, ...(moment === undefined ? {} : { moment }) }),
  });
  // The mock's versions are its own; the sample's lists go up to 0.4.3.
  const { prompts } = backend.peek();
  if (prompts?.whats_new !== undefined)
    backend.setPrompts({ ...prompts, whats_new: { since, running: "0.4.3" } });
  return renderApp({
    path,
    backend,
    wrapper: withWhatsNew(),
    ...(windowSeen === undefined ? {} : { windowSeen }),
    ...(systemLanguage === undefined ? {} : { systemLanguage }),
  });
}

const named = (name: string) => screen.queryByRole("dialog", { name });
const starToast = () => screen.queryByTestId("star-toast");
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const setupUser = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe("the prompts the main window shows by itself", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("what's new", () => {
    it("comes as the window opens after an update, with this computer's items, and counts after three seconds", async () => {
      const { backend } = open({ due: ["whats_new", "star"] });
      const shown = await screen.findByRole("dialog", { name: WHATS_NEW });
      const rail = within(shown).getByTestId("whats-new-rail");
      expect(rail).toHaveTextContent("标题 rail");
      expect(rail).toHaveTextContent("标题 older");
      // Windows' and the phone's own are not this computer's.
      expect(rail).not.toHaveTextContent("标题 windows");
      expect(rail).not.toHaveTextContent("标题 phone");
      expect(within(shown).getByTestId("whats-new-later")).toBeInTheDocument();
      expect(backend.peek().prompts?.whats_new).toBeDefined();
      await wait(3100);
      // Seen, and the day is taken: the Star invitation waits for another day.
      expect(backend.peek().prompts?.star).toBeUndefined();
      expect(backend.peek().prompts?.whats_new).toBeUndefined();
      expect(named(WHATS_NEW)).toBeInTheDocument();
      const user = setupUser();
      await user.keyboard("{Escape}");
      await wait(1000);
      expect(named(WHATS_NEW)).toBeNull();
      expect(starToast()).toBeNull();
    });

    it("counts when it is closed before three seconds", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["whats_new"] });
      await screen.findByRole("dialog", { name: WHATS_NEW });
      await user.keyboard("{Escape}");
      expect(named(WHATS_NEW)).toBeNull();
      expect(backend.peek().prompts?.whats_new).toBeUndefined();
    });

    it("is one version's when one is new", async () => {
      open({ due: ["whats_new"], since: "0.4.2" });
      expect(
        await screen.findByRole("dialog", { name: "Voltip 0.4.3 新功能" }),
      ).toBeInTheDocument();
      expect(screen.getByTestId("whats-new-rail")).not.toHaveTextContent("标题 older");
    });

    it("leads to what an item names, and is gone", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["whats_new"] });
      await screen.findByRole("dialog", { name: WHATS_NEW });
      await user.click(screen.getByTestId("whats-new-go"));
      expect(await screen.findByTestId("page-history")).toBeInTheDocument();
      expect(named(WHATS_NEW)).toBeNull();
      expect(backend.peek().prompts?.whats_new).toBeUndefined();
    });

    it("opens the version's release page, or offers its link when the browser does not open", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["whats_new"] });
      const shown = await screen.findByRole("dialog", { name: WHATS_NEW });
      await user.click(within(shown).getByRole("button", { name: t("whatsNew.fullNotes") }));
      expect(backend.releasePagesOpened).toEqual(["0.4.3"]);
      expect(named(WHATS_NEW)).toBeInTheDocument();
      vi.spyOn(backend, "releasePageOpen").mockRejectedValue(new Error("no browser"));
      await user.click(within(shown).getByRole("button", { name: t("whatsNew.fullNotes") }));
      expect(await screen.findByText(t("shell.prompts.openFailed"))).toBeInTheDocument();
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      await user.click(screen.getByRole("button", { name: t("shell.prompts.copyLink") }));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(`${PROJECT_REPOSITORY}/releases/tag/v0.4.3`);
      });
      expect(await screen.findByText(t("shell.prompts.linkCopied"))).toBeInTheDocument();
    });

    it("is seen without being shown when nothing in it is for this computer, and takes no day", async () => {
      const backend = new MockBackend({
        prompts: mockPrompts(["whats_new", "star"], { moment: "first_success" }),
      });
      const { prompts } = backend.peek();
      // A version with no list at all.
      backend.setPrompts({ ...prompts, whats_new: { since: "0.4.3", running: "0.4.4" } });
      renderApp({ backend, wrapper: withWhatsNew() });
      await waitFor(() => {
        expect(backend.peek().prompts?.whats_new).toBeUndefined();
      });
      expect(named(WHATS_NEW)).toBeNull();
      // The day is still free.
      expect(await screen.findByTestId("star-toast")).toBeInTheDocument();
    });

    it("gives way to what the user opens, and comes back after it has counted", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["whats_new"] });
      await screen.findByRole("dialog", { name: WHATS_NEW });
      await user.keyboard("{ArrowRight}");
      await wait(3100);
      expect(backend.peek().prompts?.whats_new).toBeUndefined();
      await user.keyboard("{Control>}k{/Control}");
      expect(await screen.findByRole("dialog", { name: "命令菜单" })).toBeInTheDocument();
      expect(named(WHATS_NEW)).toBeNull();
      await user.keyboard("{Escape}");
      const back = await screen.findByRole("dialog", { name: WHATS_NEW });
      // Where it was.
      expect(within(back).getByTestId("whats-new-page")).toHaveTextContent("2 / 4");
    });

    it("is the main window's alone", async () => {
      const settings = open({ due: ["whats_new"], path: "/settings-window/general" });
      await screen.findByTestId("settings-window");
      await wait(2000);
      expect(screen.queryByTestId("whats-new")).toBeNull();
      expect(settings.backend.peek().prompts?.whats_new).toBeDefined();
      settings.unmount();
      open({ due: ["whats_new"], path: "/overlay?state=live" });
      await screen.findByTestId("overlay-drag");
      await wait(2000);
      expect(screen.queryByTestId("whats-new")).toBeNull();
    });
  });

  describe("when", () => {
    it("waits for a window the user has in front: shown, not minimized, focused", async () => {
      const win = fakeWindow({ visible: false, minimized: false, focused: false });
      open({ due: ["whats_new"], windowSeen: win.factory });
      await screen.findByTestId("home-polish");
      await wait(2000);
      expect(named(WHATS_NEW)).toBeNull();
      win.shown.visible = true;
      win.changed();
      await wait(2000);
      expect(named(WHATS_NEW)).toBeNull();
      win.shown.focused = true;
      win.shown.minimized = true;
      win.changed();
      await wait(2000);
      expect(named(WHATS_NEW)).toBeNull();
      win.shown.minimized = false;
      win.changed();
      expect(await screen.findByRole("dialog", { name: WHATS_NEW })).toBeInTheDocument();
    });

    it("regression: counts the eight seconds left alone from when the window came to the front", async () => {
      // Started hidden and opened from the tray after the first minute: the Star dialog came up the
      // moment the window was in front, before the user had done anything in it.
      const win = fakeWindow({ visible: false, minimized: false, focused: false });
      // The window answers once the page has rendered what it heard.
      const focus = async (focused: boolean) => {
        win.shown.focused = focused;
        win.changed();
        await wait(10);
      };
      open({ due: ["star"], moment: "long_use", windowSeen: win.factory });
      await screen.findByTestId("home-polish");
      await wait(UPTIME_MS + IDLE_MS + 1000);
      expect(named(LONG_USE)).toBeNull();
      win.shown.visible = true;
      await focus(true);
      await wait(IDLE_MS - 1000);
      expect(named(LONG_USE)).toBeNull();
      // Away again before the eight seconds were up, and back: they start over.
      await focus(false);
      await wait(IDLE_MS + 1000);
      expect(named(LONG_USE)).toBeNull();
      await focus(true);
      await wait(IDLE_MS - 1000);
      expect(named(LONG_USE)).toBeNull();
      await wait(1500);
      expect(await screen.findByRole("dialog", { name: LONG_USE })).toBeInTheDocument();
    });

    it("waits for a running take", async () => {
      const backend = new MockBackend({ prompts: mockPrompts(["star"], { moment: "saved_hour" }) });
      await backend.invoke("dictation_start");
      renderApp({ backend, wrapper: withWhatsNew() });
      await screen.findByTestId("home-polish");
      await wait(1000);
      expect(starToast()).toBeNull();
      await act(async () => {
        await backend.invoke("dictation_stop");
      });
      expect(starToast()).toBeNull();
      // Recognised and polished.
      await wait(5000);
      expect(["listening", "processing"]).not.toContain(backend.peek().dictation.phase.phase);
      await wait(1000);
      expect(starToast()).toBeInTheDocument();
      backend.destroy();
    });

    it("does not come over 设置, nor while a message is up", async () => {
      const user = setupUser();
      const first = open({ due: ["whats_new"], path: "/settings" });
      await screen.findByRole("dialog", { name: "设置" });
      await wait(2000);
      expect(named(WHATS_NEW)).toBeNull();
      await user.keyboard("{Escape}");
      expect(await screen.findByRole("dialog", { name: WHATS_NEW })).toBeInTheDocument();
      first.unmount();
      const { backend } = open({ due: ["whats_new"] });
      act(() => {
        backend.publish({ type: "error", message: "磁盘已满" });
      });
      expect(await screen.findByText(/磁盘已满/)).toBeInTheDocument();
      await wait(1000);
      expect(named(WHATS_NEW)).toBeNull();
      await wait(5000);
      expect(screen.queryByText(/磁盘已满/)).toBeNull();
      expect(await screen.findByRole("dialog", { name: WHATS_NEW })).toBeInTheDocument();
    });

    it("comes after the closing of the built-in polish, which takes the day", async () => {
      const user = setupUser();
      const { backend } = open({
        due: ["whats_new"],
        mock: { refineClosing: "announced" },
      });
      expect(await screen.findByRole("dialog", { name: POLISH })).toBeInTheDocument();
      expect(named(WHATS_NEW)).toBeNull();
      await user.keyboard("{Escape}");
      await wait(2000);
      expect(named(POLISH)).toBeNull();
      expect(named(WHATS_NEW)).toBeNull();
      expect(backend.peek().prompts?.whats_new).toBeUndefined();
    });

    it("lets the closing of the built-in polish go when the core no longer tells it", async () => {
      const { backend } = open({ mock: { refineClosing: "announced" } });
      expect(await screen.findByRole("dialog", { name: POLISH })).toBeInTheDocument();
      act(() => {
        backend.setRefineClosing(null);
      });
      await waitFor(() => {
        expect(named(POLISH)).toBeNull();
      });
      await wait(2000);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("takes the day here too, whatever the core says after", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["star"], moment: "first_success" });
      expect(await screen.findByTestId("star-toast")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: t("prompts.star.later") }));
      expect(starToast()).toBeNull();
      // A core that went on asking: the day was taken all the same.
      act(() => {
        backend.setPrompts(mockPrompts(["star", "whats_new"], { moment: "saved_hour" }));
      });
      await wait(UPTIME_MS + IDLE_MS + 1000);
      expect(starToast()).toBeNull();
      expect(screen.queryByTestId("whats-new")).toBeNull();
    });
  });

  describe("the Star invitation", () => {
    it("comes in the corner after the first takes, takes no focus and goes after 20 s", async () => {
      const { backend } = open({ due: ["star"], moment: "first_success" });
      const toast = await screen.findByTestId("star-toast");
      expect(toast).toHaveTextContent("已完成 3 次听写");
      expect(toast).toHaveTextContent(t("prompts.star.firstSuccess.body"));
      expect(toast).not.toContainElement(document.activeElement as HTMLElement | null);
      expect(screen.queryByRole("dialog")).toBeNull();
      await wait(3100);
      expect(backend.peek().prompts?.star).toBeUndefined();
      await wait(17_500);
      expect(starToast()).toBeNull();
      expect(backend.peek().prompts?.star_opened).toBe(false);
    });

    it("waits while the pointer is on it", async () => {
      open({ due: ["star"], moment: "saved_hour" });
      const toast = await screen.findByTestId("star-toast");
      expect(toast).toHaveTextContent("Voltip 已为你节省 1 小时 2 分");
      await wait(5000);
      fireEvent.mouseEnter(toast);
      await wait(30_000);
      expect(starToast()).toBeInTheDocument();
      fireEvent.mouseLeave(toast);
      await wait(14_000);
      expect(starToast()).toBeInTheDocument();
      await wait(1500);
      expect(starToast()).toBeNull();
    });

    it("waits while the focus is on it", async () => {
      open({ due: ["star"], moment: "first_success" });
      const toast = await screen.findByTestId("star-toast");
      const later = within(toast).getByRole("button", { name: t("prompts.star.later") });
      const star = within(toast).getByRole("button", { name: t("prompts.star.open") });
      act(() => {
        later.focus();
      });
      await wait(15_000);
      // From one of its buttons to the other.
      act(() => {
        star.focus();
      });
      await wait(15_000);
      expect(starToast()).toBeInTheDocument();
      act(() => {
        star.blur();
      });
      // Its 20 s, nearly all of them still to run.
      await wait(18_500);
      expect(starToast()).toBeInTheDocument();
      await wait(2000);
      expect(starToast()).toBeNull();
    });

    it("waits while a text field has the focus", async () => {
      open({ due: ["star"], moment: "first_success", path: "/history" });
      const search = await screen.findByRole("textbox", { name: t("history.search.label") });
      act(() => {
        search.focus();
      });
      await wait(2000);
      expect(starToast()).toBeNull();
      act(() => {
        search.blur();
      });
      expect(await screen.findByTestId("star-toast")).toBeInTheDocument();
    });

    it("✕ closes it for this time only", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["star"], moment: "first_success" });
      const toast = await screen.findByTestId("star-toast");
      await user.click(within(toast).getByRole("button", { name: t("prompts.star.close") }));
      expect(starToast()).toBeNull();
      expect(backend.linksOpened).toEqual([]);
      expect(backend.peek().prompts?.star).toBeUndefined();
      expect(backend.peek().prompts?.star_opened).toBe(false);
    });

    it("opens the project's page, and does not ask again once the browser has it", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["star"], moment: "first_success" });
      const toast = await screen.findByTestId("star-toast");
      await user.click(within(toast).getByRole("button", { name: t("prompts.star.open") }));
      expect(backend.linksOpened).toEqual(["source"]);
      expect(await screen.findByText(t("prompts.star.thanks"))).toBeInTheDocument();
      expect(backend.peek().prompts?.star_opened).toBe(true);
    });

    it("offers the link when the browser does not open, and asks again another time", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["star"], moment: "first_success" });
      vi.spyOn(backend, "projectLinkOpen").mockRejectedValue(new Error("no browser"));
      const toast = await screen.findByTestId("star-toast");
      await user.click(within(toast).getByRole("button", { name: t("prompts.star.open") }));
      expect(await screen.findByText(t("shell.prompts.openFailed"))).toBeInTheDocument();
      expect(starToast()).toBeNull();
      expect(backend.peek().prompts?.star_opened).toBe(false);
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      await user.click(screen.getByRole("button", { name: t("shell.prompts.copyLink") }));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(PROJECT_REPOSITORY);
      });
    });

    it("after a while of use is a dialog with the figures, once the user has left the window alone", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["star"], moment: "long_use" });
      await screen.findByTestId("home-polish");
      await wait(UPTIME_MS - 2000);
      expect(named(LONG_USE)).toBeNull();
      // Still at work in the window.
      fireEvent.pointerMove(document.body);
      await wait(IDLE_MS - 1000);
      expect(named(LONG_USE)).toBeNull();
      fireEvent.keyDown(document.body, { key: "a" });
      await wait(IDLE_MS - 1000);
      expect(named(LONG_USE)).toBeNull();
      await wait(1500);
      const asked = await screen.findByRole("dialog", { name: LONG_USE });
      expect(within(asked).getByTestId("star-dialog")).toHaveTextContent(
        "你已使用 Voltip 12 天，完成了 86 次听写，大约节省了 34 分 12 秒。",
      );
      const later = within(asked).getByRole("button", { name: t("prompts.star.later") });
      await waitFor(() => {
        expect(later).toHaveFocus();
      });
      await user.click(within(asked).getByRole("button", { name: t("prompts.star.open") }));
      expect(named(LONG_USE)).toBeNull();
      expect(backend.linksOpened).toEqual(["source"]);
      await waitFor(() => {
        expect(backend.peek().prompts?.star_opened).toBe(true);
      });
    });
  });

  describe("the official account's card", () => {
    it("comes in a Chinese interface once the window is left alone, with its code and lines", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["wechat"] });
      await wait(UPTIME_MS + IDLE_MS + 500);
      const card = await screen.findByRole("dialog", { name: WECHAT });
      expect(within(card).getByRole("img", { name: t("prompts.wechat.qr") })).toBeInTheDocument();
      for (const line of ["scan", "search", "free"] as const)
        expect(card).toHaveTextContent(t(`prompts.wechat.${line}`));
      const later = within(card).getByRole("button", { name: t("prompts.wechat.later") });
      await waitFor(() => {
        expect(later).toHaveFocus();
      });
      await user.click(within(card).getByRole("button", { name: t("prompts.wechat.followed") }));
      expect(named(WECHAT)).toBeNull();
      expect(await screen.findByText(t("prompts.wechat.thanks"))).toBeInTheDocument();
      expect(backend.peek().prompts).toMatchObject({ wechat: false, wechat_followed: true });
    });

    it("以后再说 closes it for this time only", async () => {
      const user = setupUser();
      const { backend } = open({ due: ["wechat"], systemLanguage: "zh-TW" });
      await wait(UPTIME_MS + IDLE_MS + 500);
      const card = await screen.findByRole("dialog", { name: "關注公眾號 FirLab" });
      await user.click(within(card).getByRole("button", { name: "以後再說" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(backend.peek().prompts?.wechat_followed).toBe(false);
    });

    it("does not come in an English interface", async () => {
      const { backend } = open({ due: ["wechat"], systemLanguage: "en-US" });
      await screen.findByTestId("home-polish");
      await wait(UPTIME_MS + IDLE_MS + 2000);
      expect(screen.queryByTestId("wechat-card")).toBeNull();
      expect(backend.peek().prompts?.wechat).toBe(true);
    });
  });
});
