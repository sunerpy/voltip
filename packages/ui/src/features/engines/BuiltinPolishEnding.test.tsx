import { type ProviderId, zhT } from "@voltip/shared";
import {
  MOCK_SETTINGS_FAILURE,
  MockBackend,
  type MockBackendOptions,
  mockOptionsFromQuery,
} from "@voltip/shared/mock";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackendProvider, useBackend } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { FeatureShellProvider } from "../shell";
import { BuiltinPolishCard, BuiltinPolishDialog } from "./BuiltinPolishEnding";
import { ClosingTag } from "./ClosingTag";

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
          <BuiltinPolishCard onConfigure={onConfigure} onOpenScenes={onOpenScenes} />
        </FeatureShellProvider>
      </I18nProvider>
    </BackendProvider>,
  );
  await screen.findByTestId("loaded");
  return { backend, notify, onConfigure, onOpenScenes };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("the card once the built-in AI polish has stopped (docs/dictation.md §3.19)", () => {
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

/** The preview while the built-in polish still answers: `refine=announced`, `refine=due`, … */
const closingOptions = (query: string): MockBackendOptions => ({
  builtinRefine: true,
  ...mockOptionsFromQuery(new URLSearchParams(query)),
});

describe("the card before the built-in AI polish closes (docs/dictation.md §3.19)", () => {
  it("names the day and says that recognition goes on, with the same ways out", async () => {
    const user = userEvent.setup();
    const { backend, onConfigure } = await show(closingOptions("refine=announced"));
    const guide = vi.spyOn(backend, "guideOpen");
    const card = screen.getByTestId("refine-retired");
    expect(card).toHaveAttribute("data-form", "announced");
    expect(screen.getByText("内置 AI 润色将于 1 月 15 日关闭")).toBeInTheDocument();
    expect(card).toHaveTextContent("请在此之前配置自己的 AI 服务，语音识别不受影响。");
    await user.click(button("配置 Groq 密钥"));
    await user.click(button("选择其他服务"));
    expect(onConfigure.mock.calls).toEqual([["groq"], []]);
    await user.click(button("查看教程"));
    expect(guide).toHaveBeenCalledWith("groq", "zh-CN");
    // Nothing was answered, and the takes are polished as before.
    expect(backend.peek().settings.refine_reminder).toBeUndefined();
    expect(backend.peek().engines.refine_ready).toBe(true);
    backend.destroy();
  });

  it("goes once a service of the user's own took over, and once it is closed", async () => {
    const user = userEvent.setup();
    const { backend } = await show(closingOptions("refine=announced&keys=groq&reminder=reminded"));
    expect(screen.getByTestId("refine-retired-service")).toHaveTextContent("api.groq.com");
    await user.click(button(t("refineRetired.useConfigured", { provider: GROQ })));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(backend.peek().settings.refine_reminder).toBe("reminded");
    act(() => {
      void backend.invoke("settings_patch_engines", { patch: { llm_provider: "builtin" } });
    });
    await user.click(await screen.findByRole("button", { name: t("refineRetired.close") }));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    expect(backend.peek().settings.refine_reminder).toBe("dismissed");
    backend.destroy();
  });

  it("仅使用语音识别 turns the polish off and is an answer; a refused write is none", async () => {
    const user = userEvent.setup();
    const { backend, notify } = await show(closingOptions("refine=announced&settings=fail"));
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
    expect(backend.peek().settings).toMatchObject({
      engines: { refine_enabled: false },
      refine_reminder: "dismissed",
    });
    backend.destroy();
  });

  it("says that it is about to stop once the day has come, and once more when it has stopped", async () => {
    const user = userEvent.setup();
    const { backend } = await show(closingOptions("refine=due"));
    expect(screen.getByText("内置 AI 润色即将停止")).toBeInTheDocument();
    expect(screen.getByTestId("refine-retired")).toHaveAttribute("data-form", "due");
    await user.click(button(t("refineRetired.close")));
    await waitFor(() => {
      expect(screen.queryByTestId("refine-retired")).toBeNull();
    });
    act(() => {
      backend.setBuiltinRefine(false);
    });
    expect(await screen.findByText(t("refineRetired.title"))).toBeInTheDocument();
    expect(screen.getByTestId("refine-retired")).toHaveAttribute("data-form", "stopped");
    backend.destroy();
  });

  it("says nothing to who has a service of their own", async () => {
    const { backend } = await show(closingOptions("refine=announced&keys=groq&llm=groq"));
    expect(backend.peek().refine_closing).toBeDefined();
    expect(screen.queryByTestId("refine-retired")).toBeNull();
    backend.destroy();
  });
});

async function showDialog(options: MockBackendOptions, locale: "zh-CN" | "zh-TW" | "en" = "zh-CN") {
  const backend = new MockBackend(options);
  const notify = vi.fn<(message: string, tone?: "neutral" | "danger") => void>();
  const onConfigure = vi.fn<(provider?: ProviderId) => void>();
  const onAnswered = vi.fn<() => void>();
  render(
    <BackendProvider backend={backend}>
      <I18nProvider locale={locale}>
        <FeatureShellProvider shell={{ notify, confirm: () => undefined }}>
          <Loaded />
          <BuiltinPolishDialog open onAnswered={onAnswered} onConfigure={onConfigure} />
        </FeatureShellProvider>
      </I18nProvider>
    </BackendProvider>,
  );
  await screen.findByTestId("loaded");
  return { backend, notify, onConfigure, onAnswered };
}

describe("the dialog that tells of the closing (docs/dictation.md §3.19)", () => {
  it("says why, what stays and what to do; every way out answers it", async () => {
    const user = userEvent.setup();
    const { backend, onConfigure, onAnswered } = await showDialog(
      closingOptions("refine=announced"),
    );
    const dialog = screen.getByRole("dialog", {
      name: "内置 AI 润色将于 2027 年 1 月 15 日关闭",
    });
    expect(dialog).toHaveTextContent("将于 2027 年 1 月 15 日关闭。届时自动润色、翻译和 AI 助手");
    expect(dialog).toHaveTextContent("语音识别不受影响，继续免费提供，无需配置。");
    expect(dialog).toHaveTextContent("推荐申请 Groq 密钥，免费额度通常足够日常使用。");
    // A key meant for something else does not answer it.
    expect(dialog).toHaveFocus();
    await user.keyboard("{Enter}");
    // The tutorial opens in the browser: the choice is still to be made here.
    await user.click(button("查看教程"));
    expect(onAnswered).not.toHaveBeenCalled();
    await user.click(button("稍后处理"));
    await user.keyboard("{Escape}");
    expect(onAnswered).toHaveBeenCalledTimes(2);
    expect(onConfigure).not.toHaveBeenCalled();
    await user.click(button("配置 Groq 密钥"));
    await user.click(button("选择其他服务"));
    expect(onAnswered).toHaveBeenCalledTimes(4);
    expect(onConfigure.mock.calls).toEqual([["groq"], []]);
    backend.destroy();
  });

  it("offers the service that is ready instead of a new key, and is answered once it took over", async () => {
    const user = userEvent.setup();
    const { backend, notify, onAnswered } = await showDialog(
      closingOptions("refine=announced&keys=groq&settings=fail"),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("api.groq.com");
    expect(dialog).not.toHaveTextContent("推荐申请");
    const use = t("refineRetired.useConfigured", { provider: GROQ });
    await user.click(button(use));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("设置未保存"), "danger");
    });
    expect(onAnswered).not.toHaveBeenCalled();
    act(() => {
      backend.simulateSettingsFailure(null);
    });
    await user.click(button(use));
    await waitFor(() => {
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("groq");
    backend.destroy();
  });

  it("offers a menu of several services", async () => {
    const user = userEvent.setup();
    const { backend } = await showDialog(closingOptions("refine=due&keys=groq,aliyun"));
    expect(screen.getByRole("dialog", { name: "内置 AI 润色即将停止" })).toBeInTheDocument();
    await user.click(button(t("refineRetired.chooseConfigured")));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem")).toHaveLength(2);
    backend.destroy();
  });

  it("reads in English and in Traditional Chinese", async () => {
    const english = await showDialog(closingOptions("refine=announced"), "en");
    const dialog = screen.getByRole("dialog", {
      name: "The built-in AI polish closes on January 15, 2027",
    });
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/u);
    english.backend.destroy();
    cleanup();
    const traditional = await showDialog(closingOptions("refine=announced"), "zh-TW");
    expect(screen.getByRole("dialog")).toHaveTextContent("語音辨識不受影響");
    traditional.backend.destroy();
  });

  it("is nothing where no closing is known", async () => {
    const { backend } = await showDialog({});
    expect(screen.queryByRole("dialog")).toBeNull();
    backend.destroy();
  });
});

describe("the tag beside the built-in AI polish", () => {
  it("stands beside the built-in service alone, and follows the core", async () => {
    const backend = new MockBackend(closingOptions("refine=announced"));
    render(
      <BackendProvider backend={backend}>
        <I18nProvider locale="zh-CN">
          <Loaded />
          <ClosingTag provider="builtin" />
          <ClosingTag provider="groq" />
        </I18nProvider>
      </BackendProvider>,
    );
    await screen.findByTestId("loaded");
    expect(screen.getAllByTestId("closing-tag").map((e) => e.textContent)).toEqual([
      "1 月 15 日关闭",
    ]);
    act(() => {
      backend.setRefineClosing("due");
    });
    expect(await screen.findByText("即将停止")).toBeInTheDocument();
    act(() => {
      backend.setBuiltinRefine(false);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("closing-tag")).toBeNull();
    });
    backend.destroy();
  });
});
