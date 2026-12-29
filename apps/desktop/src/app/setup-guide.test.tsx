// The setup guide opens by itself at a new install's first start, and only then (docs/dictation.md
// §15.1): the core marks the install (`Settings.setup_guide_pending`), this window opens the guide
// on that mark and says when it was left.
import { type UiState, createTranslator } from "@voltip/shared";
import {
  MOCK_ASR_MS,
  MOCK_REFINE_MS,
  type MockBackendOptions,
  desktopIdentity,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MockBackend } from "../test/mock";
import { type RenderAppOptions, renderApp } from "../test/render";
import { SETUP_GUIDE_WAIT_MS } from "./setup-guide";
import type { TrayRequestSource } from "./tray-requests";

/** A new install's settings: its first start, or a later one while the guide was never left. */
const PENDING = { setup_guide_pending: true } as const;
const LATER = "以后可以在「设置 › 通用与外观」中打开设置向导";
const FINISHED = "设置向导已完成";

/** Everything the main window drew since the test began, by test id: a page that is there for one
 *  frame counts. */
function watchPages() {
  const seen = new Set<string>();
  const look = () => {
    for (const id of ["page-home", "sidebar-nav", "onboarding", "page-history"])
      if (screen.queryByTestId(id) !== null) seen.add(id);
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  return { seen, look };
}

/** The window on a core whose state the test hands out itself. */
function waitingCore(mock: MockBackendOptions = {}, app: RenderAppOptions = {}) {
  const backend = new MockBackend(mock);
  let resolve: (state: UiState) => void = () => undefined;
  const read = new Promise<UiState>((done) => {
    resolve = done;
  });
  vi.spyOn(backend, "getState").mockReturnValue(read);
  const invoke = vi.spyOn(backend, "invoke");
  const view = renderApp({ ...app, backend });
  return {
    ...view,
    backend,
    invoke,
    answer: async () => {
      await act(async () => {
        resolve(backend.peek());
        await read;
      });
    },
  };
}

/** The window of an install whose guide is still to open, and the guide in it. */
async function openGuide(mock: MockBackendOptions = {}, app: RenderAppOptions = {}) {
  const backend = new MockBackend({ ...mock, settings: { ...PENDING, ...mock.settings } });
  const invoke = vi.spyOn(backend, "invoke");
  const view = renderApp({ ...app, backend });
  await screen.findByTestId("onboarding");
  return { ...view, backend, invoke };
}

/** How often the window told the core that the guide was left. */
const closes = (invoke: { mock: { calls: unknown[][] } }) =>
  invoke.mock.calls.filter(([command]) => command === "setup_guide_close").length;

/** Stands in for the shell's `voltip://tray` event. */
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
    send: async (payload: unknown) => {
      await waitFor(() => {
        expect(handler).toBeDefined();
      });
      act(() => handler?.(payload));
    },
  };
}

const stepOne = () => screen.findByRole("heading", { name: "系统权限", level: 2 });

describe("the first start of a new install", () => {
  it("opens the setup guide at its first step, and the home page is never drawn before it", async () => {
    const pages = watchPages();
    const { invoke } = await openGuide();
    pages.look();
    expect(await stepOne()).toBeInTheDocument();
    expect(pages.seen).toEqual(new Set(["onboarding"]));
    expect(closes(invoke)).toBe(0);
  });

  it("opens it once under StrictMode, which mounts everything twice", async () => {
    const user = userEvent.setup();
    const pages = watchPages();
    const { backend, invoke } = await openGuide({}, { wrapper: StrictMode });
    pages.look();
    expect(pages.seen).toEqual(new Set(["onboarding"]));
    expect(closes(invoke)).toBe(0);
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(closes(invoke)).toBe(1);
    expect(backend.peek().settings.setup_guide_pending).toBeUndefined();
  });

  it("waits for the core with the window's own frame, and neither page nor sidebar in it", async () => {
    const pages = watchPages();
    const { answer } = waitingCore({ settings: PENDING });
    expect(screen.getByTestId("title-bar")).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(screen.getByTestId("shell-starting")).toHaveTextContent("正在启动…");
    pages.look();
    expect(pages.seen).toEqual(new Set());
    await answer();
    expect(await stepOne()).toBeInTheDocument();
    expect(screen.queryByTestId("shell-starting")).toBeNull();
    pages.look();
    expect(pages.seen).toEqual(new Set(["onboarding"]));
  });

  it("a core that has answered before it was ready is waited for as well", async () => {
    const backend = new MockBackend({ settings: PENDING });
    const ready = backend.peek();
    vi.spyOn(backend, "getState").mockResolvedValue({
      ...ready,
      identity: null,
      settings: { ...ready.settings, setup_guide_pending: undefined },
    });
    const pages = watchPages();
    renderApp({ backend });
    await act(async () => {
      await Promise.resolve();
    });
    pages.look();
    expect(pages.seen).toEqual(new Set());
    act(() => backend.publish({ ...ready, type: "state" }));
    expect(await stepOne()).toBeInTheDocument();
    pages.look();
    expect(pages.seen).toEqual(new Set(["onboarding"]));
  });

  it("a core that takes long leaves the home page usable; the guide opens once it answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { answer } = waitingCore({ settings: PENDING });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETUP_GUIDE_WAIT_MS - 100);
    });
    expect(screen.queryByTestId("page-home")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-nav")).toBeInTheDocument();
    await answer();
    expect(await stepOne()).toBeInTheDocument();
    expect(screen.queryByTestId("page-home")).toBeNull();
  });

  it("not over a page that was opened while the core took its time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { answer, backend, invoke } = waitingCore({ settings: PENDING });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETUP_GUIDE_WAIT_MS);
    });
    await user.click(
      within(screen.getByTestId("sidebar-nav")).getByRole("button", { name: /^历史记录/ }),
    );
    await answer();
    expect(await screen.findByTestId("page-history")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    // It was never on screen: the next start opens it.
    expect(closes(invoke)).toBe(0);
    expect(backend.peek().settings.setup_guide_pending).toBe(true);
  });
});

describe("a start that opens where it always did", () => {
  it("an install that was used before opens the home page and tells the core nothing", async () => {
    const pages = watchPages();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderApp({ backend });
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-nav")).toBeInTheDocument();
    pages.look();
    expect(pages.seen).toEqual(new Set(["page-home", "sidebar-nav"]));
    expect(closes(invoke)).toBe(0);
  });

  it("a page the tray asks for before the core has answered is the page that opens", async () => {
    const tray = fakeTray();
    const { answer, backend, invoke } = waitingCore(
      { settings: PENDING },
      { traySource: tray.source },
    );
    await tray.send({ action: "history" });
    expect(await screen.findByTestId("page-history")).toBeInTheDocument();
    await answer();
    expect(screen.getByTestId("page-history")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    // The guide was not on screen, so nothing says that it was left.
    expect(backend.peek().settings.setup_guide_pending).toBe(true);
    expect(closes(invoke)).toBe(0);
  });

  it("a window opened on a page of its own stays there", async () => {
    const { invoke } = renderPending("/history");
    expect(await screen.findByTestId("page-history")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    expect(closes(invoke)).toBe(0);
  });

  it("the pill's window and 设置's own window open no guide and never say that it was left", async () => {
    const pill = renderPending("/overlay?state=live");
    await waitFor(() => {
      expect(document.body.dataset["window"]).toBe("overlay");
    });
    expect(screen.queryByTestId("onboarding")).toBeNull();
    pill.unmount();
    const settings = renderPending("/settings-window/general");
    expect(await screen.findByRole("button", { name: "打开向导" })).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    expect(closes(pill.invoke) + closes(settings.invoke)).toBe(0);
  });

  function renderPending(path: string) {
    const backend = new MockBackend({ settings: PENDING });
    const invoke = vi.spyOn(backend, "invoke");
    return { ...renderApp({ path, backend }), invoke };
  }
});

describe("leaving the guide", () => {
  /** Told once, kept by the core, and nothing brings the guide back in this start. */
  async function expectLeft({ backend, invoke }: Awaited<ReturnType<typeof openGuide>>) {
    await waitFor(() => {
      expect(screen.queryByTestId("onboarding")).toBeNull();
    });
    await waitFor(() => {
      expect(backend.peek().settings.setup_guide_pending).toBeUndefined();
    });
    expect(closes(invoke)).toBe(1);
  }

  it("稍后设置 goes home and says where the guide is", async () => {
    const user = userEvent.setup();
    const app = await openGuide();
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    expect(await screen.findByText(LATER)).toBeInTheDocument();
    expect(screen.queryByText(FINISHED)).toBeNull();
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    await expectLeft(app);
  });

  it("so does Esc", async () => {
    const user = userEvent.setup();
    const app = await openGuide();
    await user.keyboard("{Escape}");
    expect(await screen.findByText(LATER)).toBeInTheDocument();
    expect(screen.queryByText(FINISHED)).toBeNull();
    await expectLeft(app);
  });

  it("finishing it says that it is complete, with its button and, once something was written, with Esc", async () => {
    const user = userEvent.setup();
    const app = await openGuide();
    await user.click(screen.getByRole("button", { name: "继续" }));
    await user.click(await screen.findByRole("button", { name: "继续" }));
    await user.click(await screen.findByRole("button", { name: "保存并继续" }));
    await user.click(await screen.findByRole("button", { name: "完成设置" }));
    expect(await screen.findByText(FINISHED)).toBeInTheDocument();
    expect(screen.queryByText(LATER)).toBeNull();
    await expectLeft(app);
  });

  it("Esc after the trial has written something finishes it too: nothing is left for later", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderApp({ path: "/onboarding?step=4" });
    await user.click(await screen.findByRole("button", { name: "试说一句" }));
    await user.click(screen.getByRole("button", { name: "停止" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_ASR_MS + MOCK_REFINE_MS);
    });
    expect(await screen.findByTestId("trial-done")).toBeInTheDocument();
    act(() => {
      screen.getByRole("heading", { name: "试说一句", level: 2 }).focus();
    });
    // The take's own message gives way first (docs/dictation.md §13): the guide is left once idle.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await user.keyboard("{Escape}");
    expect(await screen.findByText(FINISHED)).toBeInTheDocument();
    expect(screen.queryByText(LATER)).toBeNull();
  });

  it.each([
    ["Ctrl H", "{Control>}h{/Control}", "page-history"],
    ["Ctrl ,", "{Control>},{/Control}", "page-background"],
  ] as const)("a page opened with %s leaves it as well", async (_, keys, page) => {
    const user = userEvent.setup();
    const app = await openGuide();
    await user.keyboard(keys);
    expect(await screen.findByTestId(page)).toBeInTheDocument();
    await expectLeft(app);
  });

  it("a page the tray asks for leaves it as well", async () => {
    const tray = fakeTray();
    const app = await openGuide({}, { traySource: tray.source });
    await tray.send({ action: "suggestions" });
    expect(await screen.findByTestId("page-dictionary")).toBeInTheDocument();
    await expectLeft(app);
  });

  it("does not open again in the same start, and opened by hand it is only left, not closed again", async () => {
    const user = userEvent.setup();
    const app = await openGuide();
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    await expectLeft(app);
    await user.click(
      within(screen.getByTestId("sidebar-nav")).getByRole("button", { name: /^历史记录/ }),
    );
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding")).toBeNull();
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "命令菜单" }));
    await user.type(palette.getByRole("combobox"), "设置向导");
    await user.click(await palette.findByRole("option", { name: "设置向导" }));
    expect(await stepOne()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    await waitFor(() => {
      expect(screen.queryByTestId("onboarding")).toBeNull();
    });
    expect(closes(app.invoke)).toBe(1);
  });

  it("a step of the guide is not a way out of it, and neither is closing the window: the next start opens it again", async () => {
    const user = userEvent.setup();
    const { backend, invoke, unmount } = await openGuide();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(await screen.findByRole("heading", { name: "快捷键", level: 2 })).toBeInTheDocument();
    unmount();
    expect(closes(invoke)).toBe(0);
    expect(backend.peek().settings.setup_guide_pending).toBe(true);
    renderApp({ backend });
    expect(await stepOne()).toBeInTheDocument();
  });
});

describe("the first screen of a new install on Linux, in English", () => {
  // The AppImage catalogue starts the app on an empty home in the C locale and reads the words of
  // its first screen: one that sounds like a crash fails the listing.
  const ALARMS =
    /traceback|exception|fatal|not installed|permission denied|no such file|could not (?:load|find|open|start)|failed to|cannot (?:load|find|open)|unable to|command not found|error|failed|failure|cannot|not found/i;

  /** The words on screen, in order: what only a screen reader hears is left out. */
  function words(): string[] {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (text !== "" && node.parentElement?.closest(".sr-only, style, script") === null)
        out.push(text);
    }
    return out;
  }

  it("says what step 1 is and that there is nothing to grant, in words that sound like no crash", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await openGuide(
      {
        identity: { ...desktopIdentity(), platform: "linux", name: "ThinkPad" },
        permissions: {
          platform: "linux",
          microphone: "not_applicable",
          accessibility: "not_applicable",
        },
        settings: { locale: "system" },
      },
      { systemLanguage: "en-US" },
    );
    await screen.findByTestId("nothing-to-grant");
    const seen = new Set<string>();
    // The picture goes from the voice to the text and round again: every word it shows counts.
    for (let i = 0; i < 12; i += 1) {
      for (const word of words()) seen.add(word);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    expect([...seen]).toEqual([
      "Voltip",
      "Setup guide",
      "1",
      "Permissions",
      "2",
      "Shortcut",
      "3",
      "Speech model",
      "4",
      "Try it",
      "System permissions",
      "Voltip asks only for the permissions it needs and shows their actual state in the system.",
      // The picture's document, before the text has come.
      "Work plan",
      "Monday: the new sign-in page is done.",
      "Ready to start",
      "Nothing to grant on Linux; continue.",
      "Set up later",
      "Continue",
      // The picture once the text has come, and its pill.
      "Send the installer to the testers before Wednesday and check it on the old laptop.",
      "Inserted",
    ]);
    // What stands there until the system has said which permissions there are.
    const { t } = createTranslator("en");
    seen.add(t("onboarding.permission.summary.reading"));
    seen.add(t("onboarding.permission.status.reading"));
    expect([...seen].filter((word) => ALARMS.test(word))).toEqual([]);
  });
});
