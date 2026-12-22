import { type ProviderId, zhT } from "@voltip/shared";
import {
  MOCK_SETTINGS_FAILURE,
  MockBackend,
  type MockBackendOptions,
  mockOptionsFromQuery,
} from "@voltip/shared/mock";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackendProvider, useBackend } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { FeatureShellProvider } from "../shell";
import { RefineRetired } from "./RefineRetired";

const t = zhT.t;
const GROQ = t("engines.provider.groq");
const GROQ_KEY = { provider: "groq", kind: "llm" } as const;

function Loaded() {
  return useBackend().state === undefined ? null : <span data-testid="loaded" />;
}

async function show(options: MockBackendOptions = {}, locale: "zh-CN" | "en" = "zh-CN") {
  const backend = new MockBackend({ builtinRefine: false, ...options });
  const notify = vi.fn<(message: string, tone?: "neutral" | "danger") => void>();
  const onConfigure = vi.fn<(provider?: ProviderId) => void>();
  const onOpenScenes = vi.fn<() => void>();
  render(
    <BackendProvider backend={backend}>
      <I18nProvider locale={locale}>
        <FeatureShellProvider shell={{ notify, confirm: () => undefined }}>
          <Loaded />
          <RefineRetired onConfigure={onConfigure} onOpenScenes={onOpenScenes} />
        </FeatureShellProvider>
      </I18nProvider>
    </BackendProvider>,
  );
  await screen.findByTestId("loaded");
  return { backend, notify, onConfigure, onOpenScenes };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("the stopped built-in AI polish's card (docs/dictation.md §3.19)", () => {
  it("shows only while the core reports it", async () => {
    const { backend } = await show({ builtinRefine: true });
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    act(() => {
      backend.setBuiltinRefine(false);
    });
    expect(await screen.findByText(t("refineRetired.title"))).toBeInTheDocument();
    backend.destroy();
  });

  it("leads to Groq's form, the list and the tutorial when no service is set up", async () => {
    const user = userEvent.setup();
    const { backend, onConfigure } = await show();
    const guide = vi.spyOn(backend, "guideOpen");
    await user.click(button(t("refineRetired.configureGroq")));
    await user.click(button(t("refineRetired.chooseOther")));
    expect(onConfigure.mock.calls).toEqual([["groq"], []]);
    await user.click(button(t("refineRetired.guide")));
    expect(guide).toHaveBeenCalledWith("groq", "zh-CN");
    expect(screen.queryByTestId("refine-retired-scenes")).toBeNull();
    backend.destroy();
  });

  it("offers the one service that is ready, says where the text goes, and switches only on a press", async () => {
    const user = userEvent.setup();
    const { backend, notify, onConfigure } = await show({ providerKeys: [GROQ_KEY] });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    expect(screen.getByTestId("refine-retired-service")).toHaveTextContent(
      t("engines.privacy.textSent", { target: "api.groq.com" }),
    );
    expect(screen.queryByRole("button", { name: t("refineRetired.configureGroq") })).toBeNull();
    await user.click(button(t("refineRetired.configureOther")));
    expect(onConfigure).toHaveBeenCalledWith();
    await user.click(button(t("refineRetired.useConfigured", { provider: GROQ })));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(backend.peek().engines).toMatchObject({ llm_provider: "groq", refine_ready: true });
    expect(notify.mock.calls).toEqual([[t("engines.used", { provider: GROQ })]]);
    backend.destroy();
  });

  it("lists the services with their models when several are ready", async () => {
    const user = userEvent.setup();
    const { backend } = await show(
      mockOptionsFromQuery(new URLSearchParams("refine=retired&keys=groq,aliyun")),
    );
    expect(screen.queryByTestId("refine-retired-service")).toBeNull();
    await user.click(button(t("refineRetired.chooseConfigured")));
    const rows = within(screen.getByRole("menu")).getAllByRole("menuitem");
    const model = (id: ProviderId) =>
      backend.peek().engines.providers.find((p) => p.id === id)?.llm?.model ?? "";
    expect(rows.map((r) => r.textContent)).toEqual([
      `${GROQ} · ${model("groq")}`,
      `${t("engines.provider.aliyun")} · ${model("aliyun")}`,
    ]);
    await user.click(rows[1] as HTMLElement);
    await waitFor(() => {
      expect(backend.peek().settings.engines.llm_provider).toBe("aliyun");
    });
    backend.destroy();
  });

  it("仅使用语音识别 turns the polish off and says so; a refused write keeps the card and the reason", async () => {
    const user = userEvent.setup();
    const { backend, notify } = await show({ settingsFailure: MOCK_SETTINGS_FAILURE });
    await user.click(button(t("refineRetired.recognitionOnly")));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("设置未保存"), "danger");
    });
    expect(screen.getByTestId("refine-retired")).toBeInTheDocument();
    act(() => {
      backend.simulateSettingsFailure(null);
    });
    await user.click(button(t("refineRetired.recognitionOnly")));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(notify).toHaveBeenLastCalledWith(t("refineRetired.turnedOff"));
    expect(backend.peek().settings.engines).toMatchObject({
      refine_enabled: false,
      llm_provider: "builtin",
    });
    backend.destroy();
  });

  it("names the scenes that turn the polish on by themselves, and stays for them after 仅使用语音识别", async () => {
    const user = userEvent.setup();
    const { backend, onOpenScenes } = await show(
      mockOptionsFromQuery(new URLSearchParams("refine=retired&scenes=polish")),
    );
    const scenes = screen.getByTestId("refine-retired-scenes");
    expect(scenes).toHaveTextContent("另有 1 个场景单独开启了 AI 润色");
    await user.click(within(scenes).getByRole("button", { name: t("refineRetired.openScenes") }));
    expect(onOpenScenes).toHaveBeenCalledTimes(1);
    await user.click(button(t("refineRetired.recognitionOnly")));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: t("refineRetired.recognitionOnly") })).toBeNull();
    });
    expect(screen.getByTestId("refine-retired-scenes")).toBeInTheDocument();
    backend.destroy();
  });

  it("closes through the core for good", async () => {
    const user = userEvent.setup();
    const { backend } = await show();
    await user.click(button(t("refineRetired.close")));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(backend.peek().settings.refine_retired_seen).toBe(true);
    backend.destroy();
  });

  it("reads in English", async () => {
    const { backend } = await show({ providerKeys: [GROQ_KEY] }, "en");
    expect(screen.getByTestId("refine-retired").textContent).not.toMatch(/[\u4e00-\u9fff]/u);
    backend.destroy();
  });
});
