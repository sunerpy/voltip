import { defaultEngineSettings, zhT } from "@voltip/shared";
import { MockBackend, type MockBackendOptions, mockOptionsFromQuery } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

const t = zhT.t;
const GROQ = t("engines.provider.groq");

/** A build without the built-in clean-up (docs/dictation.md §3.19). */
const retired = (query = "", more: MockBackendOptions = {}) =>
  new MockBackend({
    ...more,
    ...mockOptionsFromQuery(new URLSearchParams(`refine=retired${query}`)),
  });

const row = () => screen.findByTestId("polish-service");

describe("润色与问答模型 without the built-in AI polish (docs/dictation.md §3.19)", () => {
  it("a link opens a provider's form, closing it leaves the page, and an unknown id is the page", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp({ path: "/ai/provider/groq", backend: retired() });
    const drawer = await screen.findByTestId("provider-llm-groq-detail");
    expect(within(drawer).getByTestId("provider-form")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("provider-form")).toBeNull();
    // The same link works again: the row's button uses it.
    await user.click(
      within(await row()).getByRole("button", { name: t("refineRetired.configureGroq") }),
    );
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
    unmount();
    renderApp({ path: "/ai/provider/nobody", backend: retired() });
    expect(await screen.findByTestId("page-ai")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-form")).toBeNull();
  });

  it("has no card for the built-in service, says it stopped and what to do next", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/ai", backend: retired() });
    const guide = vi.spyOn(backend, "guideOpen");
    const status = await row();
    expect(status).toHaveTextContent(t("polish.state.builtin_retired"));
    expect(status).toHaveTextContent(t("polish.detail.builtin_retired"));
    expect(screen.queryByTestId("provider-llm-builtin")).toBeNull();
    expect(screen.getByTestId("provider-llm-groq")).toBeInTheDocument();
    await user.click(within(status).getByRole("button", { name: t("refineRetired.guide") }));
    expect(guide).toHaveBeenCalledWith("groq", "zh-CN");
  });

  it("says so with the polish turned off as well: voice edit and the presets need a service too", async () => {
    renderApp({ path: "/ai", backend: retired("&polish=off") });
    expect(await row()).toHaveTextContent(t("polish.detail.builtin_retired"));
  });

  it("names the issue of the chosen service and opens its own form", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/ai", backend: retired("&llm=openai") });
    expect(backend.peek().engines.refine_issue).toBe("key_missing");
    const status = await row();
    expect(status).toHaveTextContent(`OpenAI：${t("engines.issue.key_missing")}`);
    await user.click(within(status).getByRole("button", { name: t("polish.configure") }));
    expect(await screen.findByTestId("provider-llm-openai-detail")).toBeInTheDocument();
  });

  it("a service just made the current one can be tried at once", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/ai/provider/groq", backend: retired("&polish=off") });
    expect(screen.queryByTestId("try-polish")).toBeNull();
    const form = within(await screen.findByTestId("provider-form"));
    await user.type(form.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(form.getByRole("button", { name: t("engines.setCurrentAndPolish") }));
    expect(
      await screen.findByText(
        `${t("engines.saveResult.usedAndPolish", { provider: GROQ })}${t("engines.savedKey")}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("provider-form")).toBeNull();
    expect(backend.peek().settings.engines).toMatchObject({
      llm_provider: "groq",
      refine_enabled: true,
    });
    // A service that runs has no row of its own: its card is marked 使用中.
    await waitFor(() => {
      expect(screen.queryByTestId("polish-service")).toBeNull();
    });
    expect(within(screen.getByTestId("provider-llm-groq")).getByText("使用中")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: t("engines.tryPolish.run") }));
    expect(await screen.findByTestId("try-polish-result")).toHaveTextContent(
      t("engines.tryPolish.after"),
    );
  });

  it("the built-in polish left in the fallback list is named as stopped and can be removed", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/ai",
      backend: retired("", {
        providerKeys: [{ provider: "groq", kind: "llm" }],
        settings: {
          engines: {
            ...defaultEngineSettings(),
            llm_provider: "groq",
            llm_fallback: { enabled: true, models: [{ provider: "builtin", model: "" }] },
          },
        },
      }),
    });
    const list = await screen.findByTestId("fallback-llm-list");
    expect(list).toHaveTextContent(t("engines.fallback.state.retired"));
    await user.click(within(list).getByTestId("fallback-llm-remove"));
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_fallback?.models ?? []).toEqual([]);
    });
  });
});

describe("润色与问答模型 before the built-in AI polish closes (docs/dictation.md §3.19)", () => {
  const closing = (query: string) =>
    new MockBackend(mockOptionsFromQuery(new URLSearchParams(`reminder=reminded&${query}`)));

  it("says when in a row of its own, with the form of a service that takes its place", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/ai", backend: closing("refine=announced") });
    const status = await row();
    expect(status).toHaveTextContent("内置 AI 润色");
    expect(status).toHaveTextContent("请在此之前配置自己的 AI 服务，语音识别不受影响。");
    expect(within(status).getByTestId("closing-tag")).toHaveTextContent("1 月 15 日关闭");
    // The service still does its work: its card is marked 使用中 and has the day as well.
    const card = within(screen.getByTestId("provider-llm-builtin"));
    expect(card.getByText("使用中")).toBeInTheDocument();
    expect(card.getByTestId("closing-tag")).toBeInTheDocument();
    act(() => {
      backend.setRefineClosing("due");
    });
    expect(status).toHaveTextContent("内置 AI 润色即将停止");
    await user.click(within(status).getByRole("button", { name: "配置 Groq 密钥" }));
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
  });

  it("opens the service that is set up already, and has no row once another one is in use", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      path: "/ai",
      backend: closing("refine=announced&keys=deepseek"),
    });
    await user.click(within(await row()).getByRole("button", { name: t("polish.configure") }));
    expect(await screen.findByTestId("provider-llm-deepseek-detail")).toBeInTheDocument();
    await act(() =>
      backend.invoke("settings_patch_engines", { patch: { llm_provider: "deepseek" } }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("polish-service")).toBeNull();
    });
  });
});
