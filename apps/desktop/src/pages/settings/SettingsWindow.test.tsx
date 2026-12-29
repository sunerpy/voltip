import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SettingsWindowHost } from "../../app/settings-window";
import type { TrayRequestSource } from "../../app/tray-requests";
import { MockBackend } from "../../test/mock";
import { flushPromises, renderApp } from "../../test/render";

/** The shell's side of the settings window, as a test holds it: what closes it, and the requests
 *  that move it to another group (`voltip://settings-section`). */
function fakeHost() {
  let request: ((section: string) => void) | undefined;
  const close = vi.fn();
  const host: SettingsWindowHost = {
    close,
    onSection: (handler) => {
      request = handler;
      return Promise.resolve(() => {
        request = undefined;
      });
    },
  };
  return {
    host,
    close,
    ask: (section: string) => {
      act(() => {
        request?.(section);
      });
    },
  };
}

/** The tray's channel to the main window, as a test fires it. */
function fakeTray() {
  let handler: ((payload: unknown) => void) | undefined;
  const source: TrayRequestSource = {
    available: () => true,
    listen: (h) => {
      handler = h;
      return Promise.resolve(() => {
        handler = undefined;
      });
    },
  };
  return {
    source,
    fire: (payload: unknown) => {
      act(() => {
        handler?.(payload);
      });
    },
  };
}

/** Let the shell's answers (the window question, the state) arrive. */
async function settle() {
  await act(flushPromises);
}

describe("设置 in a window of its own (user request 2026-12-02)", () => {
  // 2026-12-26: the hidden settings window built the whole form against empty settings, before
  // the core was even asked for its state. On 说话 that also started device enumeration.
  it("regression: the settings frame can close while the form waits for the first state", async () => {
    const { host, close } = fakeHost();
    const backend = new MockBackend({ settingsWindow: true });
    let answer: () => void = () => undefined;
    vi.spyOn(backend, "getState").mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve(backend.peek());
      }),
    );
    const devices = vi.spyOn(backend, "audioDevices");
    renderApp({ path: "/settings-window/speak?focus=source", backend, settingsWindowHost: host });
    await settle();
    expect(devices).not.toHaveBeenCalled();
    expect(screen.queryByTestId("speak-pane")).toBeNull();
    expect(screen.getByTestId("settings-content")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("settings-search")).toBeDisabled();
    expect(backend.settingsWindowReadies).toBe(0);
    await userEvent.setup().keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer();
    });
    expect(screen.getByTestId("speak-pane")).toBeInTheDocument();
    expect(screen.getByTestId("settings-search")).toBeEnabled();
    expect(screen.getByTestId("settings-content")).not.toHaveAttribute("aria-busy");
    expect(document.querySelector('[data-setting="source"]')).toHaveAttribute("data-setting-shown");
    expect(devices).toHaveBeenCalledTimes(1);
    expect(backend.settingsWindowReadies).toBe(1);
  });

  it("keeps the window closable after a failed read and draws the form when the retry succeeds", async () => {
    const { host, close } = fakeHost();
    const backend = new MockBackend({ settingsWindow: true });
    vi.spyOn(backend, "getState").mockRejectedValueOnce(new Error("busy"));
    vi.useFakeTimers();
    try {
      renderApp({ path: "/settings-window/general", backend, settingsWindowHost: host });
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(screen.getByTestId("settings-content")).toHaveTextContent("界面出现问题");
      expect(screen.getByRole("button", { name: "关闭" })).toBeEnabled();
      expect(close).not.toHaveBeenCalled();
      expect(backend.settingsWindowReadies).toBe(0);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByTestId("general-pane")).toBeInTheDocument();
      expect(backend.settingsWindowReadies).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // The desktop browser preview remounted the background page on both edges of the dialog,
  // repeating its reads and losing anything typed into the history search.
  it("regression: a settings dialog leaves the same history search and scroll position in place", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/history" });
    const field = await screen.findByRole("textbox", { name: "搜索历史" });
    await user.type(field, "latency");
    const log = screen.getByTestId("history-log");
    log.scrollTop = 180;
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByTestId("page-background")).toContainElement(field);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("textbox", { name: "搜索历史" })).toBe(field);
    expect(field).toHaveValue("latency");
    expect(field).toHaveFocus();
    expect(log.scrollTop).toBe(180);
  });

  /** User 2026-12-02: 「让设置框可以拖拽移动，不能再与主窗口一起移动。」 Settings were a dialog in the
   *  main window: its header dragged the main window along (ed4c62d5, for the report of
   *  2026-11-19), and in a window of the size it had by default then (1152×720) the dialog (1104×660) had about
   *  24 px to move in. Where the shell can (Windows, Linux), settings open in a window of their own,
   *  and the main window stays on its page, usable. */
  it("regression: opening settings asks the shell for their own window, and the main window stays on its page", async () => {
    const user = userEvent.setup();
    const tray = fakeTray();
    const backend = new MockBackend({ settingsWindow: true });
    renderApp({ backend, traySource: tray.source });
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await settle();

    await user.keyboard("{Control>},{/Control}");
    await waitFor(() => {
      expect(backend.settingsWindowOpens).toEqual([{ section: "general", title: "设置 - Voltip" }]);
    });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.queryByTestId("page-background")).toBeNull();
    expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeInTheDocument();

    // The sidebar's 设置, the tray's 设置… and a page's link to a group open it the same way.
    await user.click(screen.getByTestId("sidebar-settings"));
    tray.fire({ action: "settings" });
    await user.click(screen.getByTestId("home-activation"));
    await waitFor(() => {
      expect(backend.settingsWindowOpens.map((o) => o.section)).toEqual([
        "general",
        "general",
        "general",
        "speak?focus=activation",
      ]);
    });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    // The main window is not held behind anything: it still takes the keyboard (Ctrl+H, history).
    await user.keyboard("{Control>}h{/Control}");
    expect(await screen.findByRole("heading", { name: "历史记录", level: 1 })).toBeInTheDocument();
  });

  it("where the shell cannot open the window, settings open as the dialog after all", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ settingsWindow: true });
    vi.spyOn(backend, "openSettingsWindow").mockRejectedValue(new Error("no window"));
    renderApp({ backend });
    await screen.findByRole("heading", { name: "首页", level: 1 });
    await settle();
    await user.click(screen.getByTestId("sidebar-settings"));
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "通用与外观" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  // 2026-12-28: only the first open waits for the prepared window to paint.
  // A later request can already be queued when that first call reports a timeout.
  it("regression: a late settings window failure opens the dialog on the last requested row", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ settingsWindow: true });
    let timeout: () => void = () => undefined;
    const first = new Promise<boolean>((resolve) => {
      timeout = () => resolve(false);
    });
    const open = vi.spyOn(backend, "openSettingsWindow").mockReturnValueOnce(first);
    const { unmount } = renderApp({ backend });
    try {
      await screen.findByRole("heading", { name: "首页", level: 1 });
      await settle();
      await user.click(screen.getByTestId("sidebar-settings"));
      await user.click(screen.getByTestId("home-activation"));
      await waitFor(() => {
        expect(open.mock.calls.map(([place]) => place)).toEqual([
          "general",
          "speak?focus=activation",
        ]);
      });
      expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
      await act(async () => {
        timeout();
      });
      const dialog = await screen.findByRole("dialog", { name: "设置" });
      expect(within(dialog).getByRole("tab", { selected: true })).toHaveAccessibleName("说话");
      expect(dialog.querySelector('[data-setting="activation"]')).toHaveAttribute(
        "data-setting-shown",
      );
    } finally {
      unmount();
      timeout();
      backend.destroy();
    }
  });

  it("a page the settings window hands over opens in the main window", async () => {
    const tray = fakeTray();
    renderApp({ traySource: tray.source });
    await screen.findByRole("heading", { name: "首页", level: 1 });
    tray.fire({ action: "navigate", path: "/feedback" });
    expect(await screen.findByRole("dialog", { name: "反馈" })).toBeInTheDocument();
  });

  it("the window holds the settings alone: no scrim and no main window around them, and it shows once its state is in", async () => {
    const { host } = fakeHost();
    const backend = new MockBackend({ settingsWindow: true });
    renderApp({ path: "/settings-window/speak", backend, settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    expect(panel).toHaveAttribute("data-frame", "window");
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(within(panel).getByTestId("speak-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-scrim")).toBeNull();
    expect(screen.queryByTestId("sidebar-settings")).toBeNull();
    expect(screen.queryByRole("heading", { name: "首页", level: 1 })).toBeNull();
    await waitFor(() => {
      expect(backend.settingsWindowReadies).toBe(1);
    });
    // The system's window list names it in the UI language.
    expect(document.title).toBe("设置 - Voltip");
  });

  /** Review of 2026-12-03: a group asked for while the window's page was still loading went to a
   *  page that was not listening yet. The page says it has painted only once it listens, and the
   *  shell's answer is the group asked for meanwhile. */
  it("regression: says it has painted only once it listens for the shell, and shows the group handed back", async () => {
    let listening: ((stop: () => void) => void) | undefined;
    const host: SettingsWindowHost = {
      close: vi.fn(),
      onSection: () =>
        new Promise((resolve) => {
          listening = resolve;
        }),
    };
    const backend = new MockBackend({ settingsWindow: true });
    const ready = vi.spyOn(backend, "settingsWindowReady").mockResolvedValue("recording");
    renderApp({ path: "/settings-window/general", backend, settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    await settle();
    expect(ready).not.toHaveBeenCalled();
    act(() => {
      listening?.(() => undefined);
    });
    await waitFor(() => {
      expect(within(panel).getByRole("tab", { name: "说话" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
    expect(ready).toHaveBeenCalledTimes(1);
  });

  /** User report 2026-11-19 (Paseo agent smart-cougar): 「設定視窗無法自由移動」. In their own window,
   *  the title row and the header drag that window (`data-tauri-drag-region="deep"`, read by Tauri's
   *  drag.js as on the title bar), so the settings move on the desktop by themselves; × and the
   *  groups stay buttons. */
  it("regression: the window's title row and header drag that window; × and the groups stay buttons", async () => {
    const { host } = fakeHost();
    renderApp({ path: "/settings-window/general", settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    const header = panel.querySelector("header");
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(header).toHaveClass("select-none");
    const titleRow = within(panel)
      .getByRole("heading", { name: "设置", level: 2 })
      .closest("[data-tauri-drag-region]");
    expect(titleRow).toHaveAttribute("data-tauri-drag-region", "deep");
    const close = within(panel).getByRole("button", { name: "关闭" });
    expect(close.tagName).toBe("BUTTON");
    for (const tab of within(panel).getAllByRole("tab")) {
      expect(tab.closest("[data-tauri-drag-region]")).toBeNull();
    }
    expect(
      within(panel).getByTestId("settings-content").closest("[data-tauri-drag-region]"),
    ).toBeNull();
    expect(
      within(panel).getByTestId("settings-content").querySelector("[data-tauri-drag-region]"),
    ).toBeNull();
  });

  it("switches its groups in place, follows the shell's request for another group, and × and Esc close the window", async () => {
    const user = userEvent.setup();
    const { host, close, ask } = fakeHost();
    renderApp({ path: "/settings-window/general", settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    await user.click(within(panel).getByRole("tab", { name: "说话" }));
    expect(within(panel).getByRole("tab", { name: "说话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    ask("connect");
    expect(within(panel).getByRole("tab", { name: "连接" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // A second-level page, and the row it is about.
    ask("connect/service?focus=service_token");
    expect(within(panel).getByTestId("service-pane")).toBeInTheDocument();
    expect(within(panel).getByTestId("settings-content")).toHaveAttribute("data-page", "service");
    ask("connect");
    // A request for a group there is not leaves the window where it is.
    ask("engines");
    expect(within(panel).getByRole("tab", { name: "连接" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(close).not.toHaveBeenCalled();
    await user.click(within(panel).getByRole("button", { name: "关闭" }));
    expect(close).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(2);
  });

  // The window stays open behind the main one with a search typed in it: 管理预设…, 录音来源设置… and
  // Ctrl K ask the shell for a row, 设置… for the page that may be open already.
  it("regression: a request from the shell ends a search and shows the page and the row asked for", async () => {
    const user = userEvent.setup();
    const { host, ask } = fakeHost();
    renderApp({ path: "/settings-window/general", settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    const field = within(panel).getByRole("combobox", { name: "搜索设置" });
    await settle();
    await user.type(field, "主题");
    expect(within(panel).getByTestId("settings-heading")).toHaveTextContent("搜索结果");
    ask("speak?focus=source");
    expect(field).toHaveValue("");
    expect(within(panel).getByTestId("settings-heading")).toHaveTextContent("说话");
    await waitFor(() => {
      expect(panel.querySelector('[data-setting="source"]')).toHaveAttribute("data-setting-shown");
    });
    // Dropping the anchor is the page's own doing: it leaves what is typed next alone.
    await user.type(field, "主题");
    await settle();
    expect(field).toHaveValue("主题");
    // The page that is open already, without a row.
    ask("speak");
    expect(field).toHaveValue("");
    expect(within(panel).getByTestId("speak-pane")).toBeInTheDocument();
    // A group there is not changes nothing.
    await user.type(field, "主题");
    ask("engines");
    expect(field).toHaveValue("主题");
  });

  it("hands a page of the main window over to it and closes: 反馈 from 关于与更新, the guide from 通用与外观", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ settingsWindow: true });
    const first = fakeHost();
    const { unmount } = renderApp({
      path: "/settings-window/about",
      backend,
      settingsWindowHost: first.host,
    });
    await user.click(await screen.findByTestId("about-feedback"));
    expect(backend.mainNavigations).toEqual(["/feedback"]);
    expect(first.close).toHaveBeenCalledTimes(1);
    unmount();

    const second = fakeHost();
    renderApp({ path: "/settings-window/general", backend, settingsWindowHost: second.host });
    await user.click(await screen.findByRole("button", { name: "打开向导" }));
    expect(backend.mainNavigations).toEqual(["/feedback", "/onboarding"]);
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it("shows its own messages: a theme switched in 通用与外观 offers its undo in the window", async () => {
    const user = userEvent.setup();
    const { host } = fakeHost();
    renderApp({ path: "/settings-window/appearance", settingsWindowHost: host });
    const panel = await screen.findByRole("dialog", { name: "设置" });
    const tiles = within(within(panel).getByRole("radiogroup", { name: "主题" })).getAllByRole(
      "radio",
    );
    const other = tiles.find((tile) => tile.getAttribute("aria-checked") !== "true");
    expect(other).toBeDefined();
    if (other !== undefined) await user.click(other);
    const message = await screen.findByRole("status");
    expect(within(message).getByRole("button", { name: "撤销" })).toBeInTheDocument();
  });
});
