import { defaultEngineSettings, zhT } from "@voltip/shared";
import { MockBackend, type MockBackendOptions, mockOptionsFromQuery } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const t = zhT.t;
const GROQ = t("engines.provider.groq");

const retired = (query = "", more: MockBackendOptions = {}) =>
  new MockBackend({
    ...more,
    ...mockOptionsFromQuery(new URLSearchParams(`refine=retired${query}`)),
  });

const row = () => screen.findByTestId("home-polish");

describe("home without the built-in AI polish (docs/dictation.md §3.19)", () => {
  it("says the recognition goes on alone, leads to the AI services, and shows no built-in quota", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired() });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent("待配置 · 仅识别");
    });
    expect(within(polish).queryByTestId("home-refine-usage")).toBeNull();
    expect(within(polish).queryByTestId("home-privacy")).toBeNull();
    expect(screen.getByTestId("polish-toggle")).toHaveAttribute(
      "title",
      "AI 润色 · 待配置 · 仅识别 · 点击关闭",
    );
    expect(screen.getByTestId("polish-model")).toHaveTextContent(/^待配置$/);
    // One way to the services in the row, not 「配置」 beside it as well.
    expect(within(polish).queryByTestId("home-configure-llm")).toBeNull();
    await user.click(within(polish).getByRole("button", { name: "配置 AI 服务" }));
    expect(await screen.findByTestId("polish-service")).toHaveTextContent(
      t("polish.detail.builtin_retired"),
    );
    expect(screen.queryByTestId("provider-form")).toBeNull();
  });

  it("opens the form of a chosen service that lacks its key", async () => {
    const user = userEvent.setup();
    renderApp({ backend: retired("&llm=deepseek") });
    const polish = await row();
    await user.click(await within(polish).findByTestId("home-polish-setup"));
    expect(await screen.findByTestId("provider-llm-deepseek-detail")).toBeInTheDocument();
  });

  it("turned off, it says 已关闭 and recommends nothing", async () => {
    renderApp({ backend: retired("&polish=off") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent("已关闭");
    });
    expect(within(polish).queryByTestId("home-polish-setup")).toBeNull();
    expect(within(polish).queryByTestId("home-refine-model")).toBeNull();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    expect(screen.getByTestId("polish-model")).toHaveTextContent("已关闭");
  });

  it("names a personal service with its model and where the text goes", async () => {
    renderApp({ backend: retired("&llm=groq&keys=groq") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-privacy")).toHaveTextContent("api.groq.com");
    });
    expect(within(polish).getByTestId("home-refine-model")).toBeInTheDocument();
    expect(within(polish).queryByTestId("home-polish-state")).toBeNull();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
  });

  it("says that 边说边输入 is not polished", async () => {
    const { backend } = renderApp({ backend: retired("&llm=groq&keys=groq") });
    const polish = await row();
    await waitFor(() => {
      expect(within(polish).getByTestId("home-privacy")).toBeInTheDocument();
    });
    act(() => {
      backend.publish({
        type: "engines",
        ...backend.peek().engines,
        effective_output_mode: "live_inject",
      });
    });
    await waitFor(() => {
      expect(within(polish).getByTestId("home-polish-state")).toHaveTextContent(
        t("polish.state.live_inject"),
      );
    });
  });

  it("the card leads to Groq's form, the services and the scenes", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp({ backend: retired("&scenes=polish") });
    const card = await screen.findByTestId("refine-retired");
    await user.click(within(card).getByRole("button", { name: t("refineRetired.configureGroq") }));
    expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
    unmount();
    const second = renderApp({ backend: retired("&scenes=polish") });
    await user.click(await screen.findByRole("button", { name: t("refineRetired.chooseOther") }));
    expect(await screen.findByTestId("providers-llm")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-form")).toBeNull();
    second.unmount();
    renderApp({ backend: retired("&scenes=polish") });
    await user.click(await screen.findByRole("button", { name: t("refineRetired.openScenes") }));
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeInTheDocument();
  });

  it("one press on the card hands the polish to a service that is ready, and the row follows", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ backend: retired("&keys=groq") });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    await user.click(
      await screen.findByRole("button", {
        name: t("refineRetired.useConfigured", { provider: GROQ }),
      }),
    );
    expect(await screen.findByText(t("engines.used", { provider: GROQ }))).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(within(await row()).getByTestId("home-privacy")).toHaveTextContent("api.groq.com");
  });

  it("a fallback model standing in is named", async () => {
    const { backend } = renderApp({
      backend: retired("&keys=groq,aliyun", {
        settings: {
          engines: {
            ...defaultEngineSettings(),
            llm_provider: "groq",
            llm_fallback: { enabled: true, models: [{ provider: "aliyun", model: "qwen-plus" }] },
          },
        },
      }),
    });
    await row();
    act(() => {
      backend.simulateQuotaExhausted("llm", Date.now() + 3_600_000);
    });
    expect(await screen.findByTestId("home-polish-state")).toHaveTextContent(
      t("polish.state.stand_in"),
    );
  });
});
