// The dialog that tells of the built-in AI polish's closing in the main window (docs/dictation.md
// §3.19): once, to who uses it, and only while nothing else has the window.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zhT } from "@voltip/shared";
import { MockBackend, type MockBackendOptions, mockOptionsFromQuery } from "@voltip/shared/mock";
import { renderApp } from "../test/render";

const t = zhT.t;
const TITLE = "内置 AI 润色将于 2027 年 1 月 1 日关闭";

const open = (query = "refine=announced", path = "/", more: MockBackendOptions = {}) =>
  renderApp({
    path,
    backend: new MockBackend({ ...more, ...mockOptionsFromQuery(new URLSearchParams(query)) }),
  });

const dialog = () => screen.queryByRole("dialog", { name: TITLE });

/** Long past the moment the dialog would have come. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(2000));
const setupUser = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe("the dialog about the built-in AI polish's closing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("comes when the main window opens and goes for good with Esc; the home card stays", async () => {
    const user = setupUser();
    const { backend } = open();
    const asked = await screen.findByRole("dialog", { name: TITLE });
    expect(screen.getByTestId("refine-retired")).toBeInTheDocument();
    await waitFor(() => {
      expect(asked).toHaveFocus();
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(backend.peek().settings.refine_reminder).toBe("reminded");
    expect(screen.getByTestId("refine-retired")).toHaveTextContent("请在此之前配置自己的 AI 服务");
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    await user.click(screen.getByRole("button", { name: /^首页$/ }));
    await settle();
    expect(dialog()).toBeNull();
  });

  it("comes on the closing day itself, and says so", async () => {
    open("refine=due");
    expect(await screen.findByRole("dialog", { name: "内置 AI 润色即将停止" })).toBeInTheDocument();
  });

  it("leads to Groq's form, or to the services", async () => {
    const user = setupUser();
    const first = open();
    const groq = await screen.findByRole("dialog", { name: TITLE });
    await user.click(within(groq).getByRole("button", { name: "配置 Groq 密钥" }));
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
    expect(first.backend.peek().settings.refine_reminder).toBe("reminded");
    first.unmount();
    open();
    const other = await screen.findByRole("dialog", { name: TITLE });
    await user.click(within(other).getByRole("button", { name: "选择其他服务" }));
    expect(await screen.findByTestId("providers-llm")).toBeInTheDocument();
    expect(dialog()).toBeNull();
  });

  it("hands the polish to a service that is ready, and is gone with the card", async () => {
    const user = setupUser();
    const { backend } = open("refine=announced&keys=groq");
    const asked = await screen.findByRole("dialog", { name: TITLE });
    await user.click(
      within(asked).getByRole("button", {
        name: t("refineRetired.useConfigured", { provider: t("engines.provider.groq") }),
      }),
    );
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    expect(backend.peek().settings).toMatchObject({
      engines: { llm_provider: "groq" },
      refine_reminder: "reminded",
    });
  });

  // The answer is kept in the settings file, which a full disk refuses: it only comes back with the
  // next start then.
  it.each<[string, (user: ReturnType<typeof setupUser>, asked: HTMLElement) => Promise<void>]>([
    ["Esc", (user) => user.keyboard("{Escape}")],
    ["a press beside it", (user) => user.click(screen.getByTestId("dialog-scrim"))],
    [
      "later",
      (user, asked) =>
        user.click(within(asked).getByRole("button", { name: t("refineClosing.later") })),
    ],
    [
      "Groq's form",
      (user, asked) => user.click(within(asked).getByRole("button", { name: "配置 Groq 密钥" })),
    ],
    [
      "the services",
      (user, asked) => user.click(within(asked).getByRole("button", { name: "选择其他服务" })),
    ],
  ])("regression: goes with %s even if the answer cannot be saved", async (_what, answer) => {
    const user = setupUser();
    const { backend } = open("refine=announced&settings=fail");
    const asked = await screen.findByRole("dialog", { name: TITLE });
    // It listens to Esc from the moment it has the focus.
    await waitFor(() => {
      expect(asked).toHaveFocus();
    });
    await answer(user, asked);
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    await settle();
    expect(dialog()).toBeNull();
    expect(backend.peek().settings.refine_reminder ?? "unseen").toBe("unseen");
    expect(backend.peek().refine_closing?.reminder).toBe("dialog");
  });

  it("regression: Esc in its menu of services closes the menu, and answers nothing", async () => {
    const user = setupUser();
    const { backend } = open("refine=announced&keys=groq,deepseek");
    const asked = await screen.findByRole("dialog", { name: TITLE });
    await user.click(within(asked).getByTestId("refine-retired-choose"));
    expect(within(asked).getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(within(asked).queryByRole("menu")).toBeNull();
    await settle();
    expect(dialog()).toBeInTheDocument();
    expect(backend.peek().settings.refine_reminder ?? "unseen").toBe("unseen");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(backend.peek().settings.refine_reminder).toBe("reminded");
  });

  it.each([
    ["a service of the user's own", "refine=announced&keys=groq&llm=groq"],
    ["a dialog that was answered", "refine=announced&reminder=reminded"],
    ["a card that was closed", "refine=announced&reminder=dismissed"],
    ["a service that has stopped", "refine=closed"],
    ["a new install on the day itself", "refine=due&polish=off"],
    ["nothing announced", ""],
  ])("does not come with %s", async (_what, query) => {
    open(query);
    await screen.findByTestId("home-polish");
    await settle();
    expect(screen.queryByTestId("polish-closing")).toBeNull();
  });

  it("waits until the setup guide is left", async () => {
    const user = setupUser();
    open("refine=announced", "/onboarding?step=1");
    await screen.findByTestId("onboarding-footer");
    await settle();
    expect(dialog()).toBeNull();
    await user.click(screen.getByRole("button", { name: "稍后设置" }));
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
  });

  it("does not come over 设置, the command menu, the update dialog or a drawer", async () => {
    const user = setupUser();
    // 设置, a dialog of the main window here.
    const first = open("refine=announced", "/settings");
    await screen.findByRole("dialog", { name: "设置" });
    await settle();
    expect(dialog()).toBeNull();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
    first.unmount();
    // A provider's drawer: a layer the shell knows nothing of.
    open("refine=announced", "/ai/provider/deepseek");
    const drawer = await screen.findByTestId("provider-llm-deepseek-detail");
    await settle();
    expect(dialog()).toBeNull();
    await user.click(within(drawer).getByRole("button", { name: "关闭" }));
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
    // What is opened over it takes its place, and gives it back.
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("dialog", { name: "命令菜单" })).toBeInTheDocument();
    expect(dialog()).toBeNull();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
  });

  it("does not come over the update dialog", async () => {
    const user = setupUser();
    let request: ((payload: unknown) => void) | undefined;
    renderApp({
      backend: new MockBackend(mockOptionsFromQuery(new URLSearchParams("refine=announced"))),
      traySource: {
        available: () => true,
        listen: (handler) => {
          request = handler;
          return Promise.resolve(() => undefined);
        },
      },
    });
    await screen.findByRole("dialog", { name: TITLE });
    act(() => {
      request?.({ action: "update" });
    });
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: TITLE })).toBeInTheDocument();
  });

  it("waits for a running take, and one that starts meanwhile leaves it", async () => {
    const backend = new MockBackend(mockOptionsFromQuery(new URLSearchParams("refine=announced")));
    await backend.invoke("dictation_start");
    renderApp({ backend });
    await screen.findByTestId("home-polish");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    expect(dialog()).toBeNull();
    await act(async () => {
      await backend.invoke("dictation_stop");
    });
    expect(dialog()).toBeNull();
    // Recognised and polished.
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(dialog()).toBeInTheDocument();
    expect(["listening", "processing"]).not.toContain(backend.peek().dictation.phase.phase);
    await act(async () => {
      await backend.invoke("dictation_start");
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    expect(dialog()).toBeInTheDocument();
    backend.destroy();
  });

  it("is the main window's alone", async () => {
    const settings = open("refine=announced", "/settings-window/general");
    await waitFor(() => {
      expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
    });
    await settle();
    expect(screen.queryByTestId("polish-closing")).toBeNull();
    settings.unmount();
    open("refine=announced", "/overlay?state=live");
    await screen.findByTestId("overlay-drag");
    await settle();
    expect(screen.queryByTestId("polish-closing")).toBeNull();
  });
});
