import {
  type Backend,
  type ProviderId,
  type ServiceKind,
  defaultEngineSettings,
  setupPageLabel,
  setupSteps,
  zhCN,
  zhT,
} from "@voltip/shared";
import {
  MOCK_ENGINE_BUILTIN,
  MOCK_MODELS_ROOT,
  MOCK_MODEL_CATALOGUE,
  MOCK_PROBE_MS,
  MOCK_STREAMING_MODEL_ID,
  MockBackend,
} from "@voltip/shared/mock";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BackendProvider, useUiState } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { PresentationProvider } from "../../presentation/PresentationProvider";
import { type FeatureShell, FeatureShellProvider } from "../shell";
import { ProviderCards, ProviderDetail } from "./ProviderCard";
import { PROBE_WAIT_MS, useProviderProbe } from "./useProviderProbe";

const t = zhT.t;

/** A release build's built-in service, which previews itself (docs/dictation.md §11.8). */
const PREVIEWING = {
  asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
  llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
};

/** The Live preview model, downloaded (docs/dictation.md §11). */
const STREAMING_INSTALLED = {
  kind: "installed" as const,
  path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
  installed_at: 1_758_600_000,
};

/** The settings drawer of `id` once the backend's state has loaded, as a card opens it. */
function Detail({
  id,
  kind,
  localBody,
  previews,
  onClose,
}: {
  id: ProviderId;
  kind: ServiceKind;
  localBody?: ReactNode;
  previews?: boolean;
  onClose: () => void;
}) {
  const state = useUiState();
  const provider = state.engines.providers.find((p) => p.id === id);
  if (provider === undefined) return null;
  return (
    <ProviderDetail
      provider={provider}
      kind={kind}
      localBody={localBody}
      previews={previews ?? false}
      onClose={onClose}
    />
  );
}

/** Every card on the page, those under 更多服务商 included. */
const cardsShown = () => screen.getAllByRole("article");

/** The cards of every provider of `kind`; `previews` as on the desktop. */
function Cards({
  kind,
  layout = "grid",
  previews = false,
}: {
  kind: ServiceKind;
  layout?: "grid" | "rows";
  previews?: boolean;
}) {
  const state = useUiState();
  const providers = state.engines.providers.filter((p) => p[kind] !== undefined);
  return (
    <ProviderCards
      kind={kind}
      layout={layout}
      providers={providers}
      label="服务商"
      previews={previews}
    />
  );
}

function shell(backend: Backend, ui: ReactNode) {
  const notify = vi.fn<FeatureShell["notify"]>();
  render(
    <BackendProvider backend={backend}>
      <I18nProvider locale="zh-CN">
        <FeatureShellProvider shell={{ notify, confirm: () => undefined }}>
          {ui}
        </FeatureShellProvider>
      </I18nProvider>
    </BackendProvider>,
  );
  return notify;
}

function renderCard(
  backend: Backend,
  props: { id: ProviderId; kind: ServiceKind; localBody?: ReactNode; previews?: boolean },
) {
  const onClose = vi.fn();
  const notify = shell(backend, <Detail {...props} onClose={onClose} />);
  return Object.assign(notify, { onClose });
}

describe("ProviderCards (desktop model pages and phone settings)", () => {
  // The credential check returns preset models even though no list was fetched.
  it("regression: reports only verified credentials for a saved service without model listing", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ providerKeys: [{ provider: "tencent", kind: "asr" }] });
    const invoke = vi.spyOn(backend, "invoke");
    shell(backend, <Cards kind="asr" layout="rows" />);
    const row = within(await screen.findByTestId("provider-asr-tencent"));
    expect(invoke).not.toHaveBeenCalledWith("provider_probe", expect.anything());
    await user.click(row.getByRole("button", { name: t("engines.probe") }));
    expect(invoke).toHaveBeenCalledWith("provider_probe", {
      provider: "tencent",
      kind: "asr",
      baseUrl: null,
      key: null,
      model: null,
    });
    expect(await row.findByRole("status", {}, { timeout: MOCK_PROBE_MS * 20 })).toHaveTextContent(
      t("engines.probeResult.okChecked", { ms: MOCK_PROBE_MS }),
    );
    backend.destroy();
  });

  // #311: deepseek-flash used up a short answer's budget on reasoning. The drawer
  // needs the model's controls and a per-request limit, independent of the key.
  it("regression: Chat controls use the draft endpoint and model and save only that pair", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const lookup = vi.spyOn(backend, "chatThinkingOptions");
    renderCard(backend, { id: "deepseek", kind: "llm" });
    const form = within(await screen.findByTestId("provider-form"));
    const toggle = form.getByRole("button", { name: t("engines.chat.advanced") });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(lookup).not.toHaveBeenCalled();
    await user.type(form.getByLabelText(t("engines.field.key")), "test-key");
    await user.click(toggle);
    const thinking = await form.findByRole("combobox", { name: t("engines.chat.thinking") });
    expect(lookup).toHaveBeenCalledWith({
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
    });
    expect(thinking).toHaveValue("auto");
    expect(within(thinking).queryByRole("option", { name: t("engines.chat.mode.on") })).toBeNull();
    await user.selectOptions(thinking, "off");
    const output = form.getByRole("combobox", { name: t("engines.chat.maxTokens") });
    await user.selectOptions(output, "custom");
    const input = form.getByLabelText(t("engines.chat.customTokens"));
    await user.type(input, "255");
    const save = form.getByRole("button", { name: t("engines.save") });
    await user.click(toggle);
    await user.click(save);
    expect(backend.peek().settings.engines.providers?.deepseek).toBeUndefined();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(form.getByRole("alert")).toHaveTextContent(t("engines.chat.invalidTokens"));
    const custom = form.getByLabelText(t("engines.chat.customTokens"));
    await user.clear(custom);
    await user.type(custom, "5000");
    await user.click(save);
    const row = {
      base_url: "https://api.deepseek.com",
      model: "deepseek-flash",
      thinking: "off",
      max_tokens: 5000,
    };
    await waitFor(() =>
      expect(backend.peek().settings.engines.providers?.deepseek?.chat_options).toEqual([row]),
    );
    const model = form.getByRole("combobox", { name: t("engines.field.model") });
    await user.selectOptions(model, "deepseek-v4-pro");
    expect(await form.findByRole("combobox", { name: t("engines.chat.thinking") })).toHaveValue(
      "auto",
    );
    const limit = form.getByRole("combobox", { name: t("engines.chat.maxTokens") });
    expect(limit).toHaveValue("auto");
    await user.selectOptions(limit, "8192");
    await user.click(save);
    await waitFor(() =>
      expect(backend.peek().settings.engines.providers?.deepseek?.chat_options).toEqual([
        row,
        { base_url: row.base_url, model: "deepseek-v4-pro", max_tokens: 8192 },
      ]),
    );
    await user.selectOptions(model, row.model);
    expect(form.getByLabelText(t("engines.chat.customTokens"))).toHaveValue("5000");
    await user.click(form.getByRole("button", { name: t("engines.chat.reset") }));
    await user.click(save);
    expect(backend.peek().settings.engines.providers?.deepseek?.chat_options).toEqual([
      { base_url: row.base_url, model: "deepseek-v4-pro", max_tokens: 8192 },
    ]);
    backend.destroy();
  });

  // #311: the provider stopped at the output limit before returning the requested text.
  it("regression: a small reasoning budget warns without blocking the Chat save", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    renderCard(backend, { id: "deepseek", kind: "llm" });
    const form = within(await screen.findByTestId("provider-form"));
    await user.type(form.getByLabelText(t("engines.field.key")), "test-key");
    await user.click(form.getByRole("button", { name: t("engines.chat.advanced") }));
    const thinking = await form.findByRole("combobox", { name: t("engines.chat.thinking") });
    const output = form.getByRole("combobox", { name: t("engines.chat.maxTokens") });
    const warning = () => form.queryByText(t("engines.chat.reasoningWarning"));
    await user.selectOptions(thinking, "high");
    expect(warning()).toBeNull();
    await user.selectOptions(output, "custom");
    const input = form.getByLabelText(t("engines.chat.customTokens"));
    await user.type(input, "2047");
    expect(warning()).toHaveAttribute("role", "status");
    await user.click(form.getByRole("button", { name: t("engines.save") }));
    expect(backend.peek().settings.engines.providers?.deepseek?.chat_options?.[0]).toMatchObject({
      thinking: "high",
      max_tokens: 2047,
    });
    await user.selectOptions(thinking, "off");
    expect(warning()).toBeNull();
    await user.selectOptions(thinking, "auto");
    expect(warning()).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "2048");
    expect(warning()).toBeNull();
    backend.destroy();
  });

  it("ignores old thinking answers after changing the address and hides Chat for Responses", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    let resolve!: (modes: ["off"]) => void;
    const lookup = vi
      .spyOn(backend, "chatThinkingOptions")
      .mockImplementationOnce(
        () =>
          new Promise<["off"]>((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValue([]);
    renderCard(backend, { id: "custom", kind: "llm" });
    const form = within(await screen.findByTestId("provider-form"));
    await user.type(form.getByLabelText(t("engines.field.modelCustom")), "draft");
    const url = form.getByLabelText(t("engines.field.baseUrl"));
    await user.type(url, "https://api.example.test/v1/");
    await user.click(form.getByRole("button", { name: t("engines.chat.advanced") }));
    expect(lookup).toHaveBeenCalledWith({ baseUrl: "https://api.example.test/v1", model: "draft" });
    await user.type(url, "new");
    expect(lookup).toHaveBeenLastCalledWith({
      baseUrl: "https://api.example.test/v1/new",
      model: "draft",
    });
    await act(async () => {
      resolve(["off"]);
    });
    expect(form.queryByRole("combobox", { name: t("engines.chat.thinking") })).toBeNull();
    expect(form.getByRole("combobox", { name: t("engines.chat.maxTokens") })).toHaveValue("auto");
    await user.selectOptions(
      form.getByRole("combobox", { name: t("engines.field.api") }),
      "responses",
    );
    expect(form.queryByRole("button", { name: t("engines.chat.advanced") })).toBeNull();
    expect(form.getByRole("combobox", { name: t("engines.field.reasoning") })).toBeInTheDocument();
    backend.destroy();
  });

  it("the touch drawer never looks up a private URL and can save a limit when thinking is unavailable", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      role: "phone",
      settings: {
        engines: {
          ...defaultEngineSettings(),
          providers: {
            custom: {
              llm_url: "https://user:password@example.test/v1?key=test",
              llm_model: "small",
            },
          },
        },
      },
    });
    const lookup = vi
      .spyOn(backend, "chatThinkingOptions")
      .mockRejectedValue(new Error("unavailable"));
    shell(
      backend,
      <PresentationProvider value="touch">
        <Detail id="custom" kind="llm" onClose={vi.fn()} />
      </PresentationProvider>,
    );
    const form = within(await screen.findByTestId("provider-form"));
    const toggle = { name: t("engines.chat.advanced") };
    expect(form.queryByRole("button", toggle)).toBeNull();
    const url = form.getByLabelText(t("engines.field.baseUrl"));
    await user.clear(url);
    await user.type(url, "https://example.test/v1");
    await user.click(form.getByRole("button", toggle));
    expect(lookup.mock.calls).toEqual([[{ baseUrl: "https://example.test/v1", model: "small" }]]);
    expect(form.queryByRole("button", { name: t("engines.chat.thinking") })).toBeNull();
    await user.click(form.getByRole("button", { name: t("engines.chat.maxTokens") }));
    await user.click(screen.getByRole("option", { name: "32768" }));
    await user.click(form.getByRole("button", { name: t("engines.saveAndUse") }));
    expect(backend.peek().settings.engines.providers?.custom?.chat_options).toEqual([
      { base_url: "https://example.test/v1", model: "small", max_tokens: 32768 },
    ]);
    backend.destroy();
  });

  it("saves a vendor's model and key, deletes the key and resets the card", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    const notify = renderCard(backend, { id: "groq", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    await user.selectOptions(
      within(form).getByRole("combobox", { name: t("engines.field.model") }),
      t("engines.field.modelOther"),
    );
    await user.type(within(form).getByLabelText(t("engines.field.modelCustom")), "my-whisper");
    await user.type(within(form).getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { providers: { groq: { asr_model: "my-whisper" } } },
    });
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "groq",
      kind: "asr",
      value: "gsk_test",
    });
    expect(notify).toHaveBeenLastCalledWith(
      `${t("engines.saved", { provider: t("engines.provider.groq") })}${t("engines.savedKey")}`,
    );
    const deleteKey = await screen.findByRole("button", { name: t("engines.deleteKey") });
    await user.click(deleteKey);
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "groq",
      kind: "asr",
      value: null,
    });
    expect(notify).toHaveBeenLastCalledWith(
      t("engines.keyDeleted", { provider: t("engines.provider.groq") }),
    );
    await user.click(screen.getByRole("button", { name: t("engines.reset") }));
    expect(invoke).toHaveBeenLastCalledWith("settings_patch_engines", {
      patch: { providers: { groq: null } },
    });
    expect(notify).toHaveBeenLastCalledWith(
      t("engines.resetDone", { provider: t("engines.provider.groq") }),
    );
    backend.destroy();
  });

  it("docs/dictation.md §3.15: a credential of several fields is saved as one value, a blank field keeping its stored value", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "tencent", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).queryByLabelText(t("engines.field.key"))).toBeNull();
    expect(within(form).getByTestId("credential-help")).toHaveTextContent(
      t("engines.credential.help.tencent"),
    );
    const appId = within(form).getByLabelText(t("engines.credential.app_id"));
    const secretId = within(form).getByLabelText(t("engines.credential.secret_id"));
    const secretKey = within(form).getByLabelText(t("engines.credential.secret_key"));
    expect(appId).toHaveAttribute("type", "text");
    expect(secretKey).toHaveAttribute("type", "password");
    await user.click(within(form).getByRole("button", { name: t("engines.credential.show") }));
    expect(secretKey).toHaveAttribute("type", "text");
    // Nothing stored yet: every field is needed, and nothing is saved without them.
    await user.type(appId, "1250000000");
    const save = within(form).getByRole("button", { name: t("engines.save") });
    await user.click(save);
    expect(screen.getByTestId("provider-problem")).toHaveTextContent("请填写 SecretId、SecretKey");
    expect(invoke).not.toHaveBeenCalledWith("provider_key_set", expect.anything());
    await user.type(secretId, "test-sid");
    await user.type(secretKey, "sktest");
    await user.click(save);
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "tencent",
      kind: "asr",
      value: '{"set":"default","app_id":"1250000000","secret_id":"test-sid","secret_key":"sktest"}',
    });
    // Stored: the fields are empty again, a blank one keeps its value, and one field goes alone.
    await waitFor(() => {
      expect(appId).toHaveAttribute("placeholder", t("engines.credential.saved"));
    });
    expect(appId).toHaveValue("");
    await user.type(secretKey, "new-secret-key");
    await user.click(save);
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "tencent",
      kind: "asr",
      value: '{"set":"default","secret_key":"new-secret-key"}',
    });
    backend.destroy();
  });

  it("switches 豆包语音 between its new and old console credentials, a new set needing all its fields", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    await backend.invoke("provider_key_set", {
      provider: "volcengine_speech",
      kind: "asr",
      value: '{"set":"app_token","app_id":"app","access_token":"tok"}',
    });
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "volcengine_speech", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    const sets = within(form).getByRole("radiogroup", { name: t("engines.credential.setLabel") });
    // The stored set first, its fields blank and keeping their values.
    expect(
      within(sets).getByRole("radio", { name: t("engines.credential.set.app_token") }),
    ).toHaveAttribute("aria-checked", "true");
    expect(within(form).getByLabelText(t("engines.credential.access_token"))).toHaveAttribute(
      "placeholder",
      t("engines.credential.saved"),
    );
    await user.click(
      within(sets).getByRole("radio", { name: t("engines.credential.set.api_key") }),
    );
    expect(within(form).queryByLabelText(t("engines.credential.app_id"))).toBeNull();
    const key = within(form).getByLabelText(t("engines.credential.api_key"));
    expect(key).toHaveAttribute("placeholder", "");
    const save = within(form).getByRole("button", { name: t("engines.save") });
    await user.click(save);
    expect(screen.getByTestId("provider-problem")).toHaveTextContent("请填写 API Key");
    await user.type(key, "volc-key");
    await user.click(save);
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "volcengine_speech",
      kind: "asr",
      value: '{"set":"api_key","api_key":"volc-key"}',
    });
    backend.destroy();
  });

  it("tests a vendor without a model list with the form's credential and model, and says the credential was accepted", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "baidu", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).getByTestId("provider-model-help")).toHaveTextContent(
      t("engines.field.modelHelpPresets"),
    );
    await user.selectOptions(
      within(form).getByRole("combobox", { name: t("engines.field.model") }),
      "1537",
    );
    await user.type(within(form).getByLabelText(t("engines.credential.app_id")), "123456");
    await user.type(within(form).getByLabelText(t("engines.credential.api_key")), "bd-key");
    await user.click(within(form).getByRole("button", { name: t("engines.probe") }));
    expect(invoke).toHaveBeenCalledWith("provider_probe", {
      provider: "baidu",
      kind: "asr",
      baseUrl: null,
      key: '{"set":"default","app_id":"123456","api_key":"bd-key"}',
      model: "1537",
    });
    expect(
      await screen.findByTestId("probe-result", {}, { timeout: MOCK_PROBE_MS * 20 }),
    ).toHaveTextContent(t("engines.probeResult.okChecked", { ms: MOCK_PROBE_MS }));
    backend.destroy();
  });

  it("regression: 测试连接 with a credential field left empty names the fields and sends nothing", async () => {
    // 2026-11-04, the packaged app: with the old console's fields empty, 测试连接 answered
    // 请先填写 API 密钥, a field this form does not have.
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "volcengine_speech", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    const sets = within(form).getByRole("radiogroup", { name: t("engines.credential.setLabel") });
    await user.click(
      within(sets).getByRole("radio", { name: t("engines.credential.set.app_token") }),
    );
    const probe = within(form).getByRole("button", { name: t("engines.probe") });
    await user.click(probe);
    expect(screen.getByTestId("probe-result")).toHaveTextContent("请填写 App ID、Access Token");
    expect(invoke).not.toHaveBeenCalledWith("provider_probe", expect.anything());
    await user.type(within(form).getByLabelText(t("engines.credential.app_id")), "app");
    await user.type(within(form).getByLabelText(t("engines.credential.access_token")), "tok");
    await user.click(probe);
    expect(invoke).toHaveBeenCalledWith("provider_probe", {
      provider: "volcengine_speech",
      kind: "asr",
      baseUrl: null,
      key: '{"set":"app_token","app_id":"app","access_token":"tok"}',
      model: null,
    });
    expect(
      await screen.findByText(
        t("engines.probeResult.okChecked", { ms: MOCK_PROBE_MS }),
        {},
        { timeout: MOCK_PROBE_MS * 20 },
      ),
    ).toBeInTheDocument();
    backend.destroy();
  });

  /** The ability labels on the recognition card of `id`, in order. */
  const abilitiesOf = async (id: ProviderId) => {
    const row = within(await screen.findByTestId(`provider-asr-${id}`)).queryByTestId(
      "provider-abilities",
    );
    return row === null ? [] : Array.from(row.children, (label) => label.textContent);
  };

  it("names on each recognition card whether it recognises while you speak and takes hot words", async () => {
    const backend = new MockBackend();
    shell(backend, <Cards kind="asr" />);
    const realtime = t("engines.ability.realtime");
    const hotwords = t("engines.ability.hotwords");
    expect(await abilitiesOf("volcengine_speech")).toEqual([realtime, hotwords]);
    expect(await abilitiesOf("baidu")).toEqual([realtime]);
    expect(await abilitiesOf("glm")).toEqual([hotwords]);
    expect(await abilitiesOf("mimo")).toEqual([]);
    expect(await abilitiesOf("local")).toEqual([]);
    // Cards of a shell without live previews (the phone's): the built-in service has none.
    expect(await abilitiesOf("builtin")).toEqual([hotwords]);
    backend.destroy();
  });

  it("names the built-in service's live preview on the desktop's cards", async () => {
    const backend = new MockBackend();
    shell(backend, <Cards kind="asr" previews />);
    expect(await abilitiesOf("builtin")).toEqual([
      t("engines.ability.preview"),
      t("engines.ability.hotwords"),
    ]);
    backend.destroy();
  });

  it("marks the realtime models and says under the model how it hears a take, as the model changes", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    renderCard(backend, { id: "stepfun", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    const model = within(form).getByRole("combobox", { name: t("engines.field.model") });
    expect(
      within(model)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "stepaudio-2.5-asr",
      t("engines.field.modelRealtime", { model: "stepaudio-2.5-asr-stream" }),
      t("engines.field.modelOther"),
    ]);
    const help = within(form).getByTestId("provider-abilities-help");
    expect(help).toHaveTextContent(t("engines.ability.wholeHelp"));
    expect(help).toHaveTextContent(t("engines.ability.hotwordsHelp"));
    await user.selectOptions(model, "stepaudio-2.5-asr-stream");
    expect(help).toHaveTextContent(t("engines.ability.realtimeHelp"));
    expect(help).toHaveTextContent(t("engines.ability.promptHelp"));
    backend.destroy();
  });

  it("says on the desktop what the built-in service and the Live preview model show while you speak", async () => {
    const backend = new MockBackend();
    shell(
      backend,
      <>
        <Detail id="builtin" kind="asr" previews onClose={() => undefined} />
        <Detail id="mimo" kind="asr" previews onClose={() => undefined} />
      </>,
    );
    const builtin = await screen.findByTestId("provider-asr-builtin-detail");
    expect(within(builtin).getByTestId("provider-abilities-help")).toHaveTextContent(
      t("engines.ability.previewHelp"),
    );
    const mimo = await screen.findByTestId("provider-asr-mimo-detail");
    const help = within(mimo).getByTestId("provider-abilities-help");
    expect(help).toHaveTextContent(t("engines.ability.wholePreviewHelp"));
    expect(help).toHaveTextContent(t("engines.ability.noGlossaryHelp"));
    backend.destroy();
  });

  it("follows the live preview switches (docs/dictation.md §11.10): the built-in service's preview off, a realtime model's words hidden", async () => {
    const backend = new MockBackend({
      settings: {
        engines: {
          ...defaultEngineSettings(),
          provider_preview: false,
          local_preview: false,
          providers: { stepfun: { asr_model: "stepaudio-2.5-asr-stream" } },
        },
      },
    });
    shell(
      backend,
      <>
        <Detail id="builtin" kind="asr" previews onClose={() => undefined} />
        <Detail id="stepfun" kind="asr" previews onClose={() => undefined} />
      </>,
    );
    const builtin = await screen.findByTestId("provider-asr-builtin-detail");
    expect(within(builtin).getByTestId("provider-abilities-help")).toHaveTextContent(
      t("engines.ability.wholePreviewHelp"),
    );
    const stepfun = await screen.findByTestId("provider-asr-stepfun-detail");
    expect(within(stepfun).getByTestId("provider-abilities-help")).toHaveTextContent(
      t("engines.ability.realtimeHiddenHelp"),
    );
    backend.destroy();
  });

  it("regression: says in 边说边识别 and 边说边输入 that the built-in service recognises each sentence, and what shows while you speak as the switches change (docs/dictation.md §3.15, §11.10)", async () => {
    // Review of the 2026-11-23 change (the built-in service writes the text of the streaming
    // output modes whatever 服务商的实时文字 says): its drawer still said 「松开后识别整段录音」 there.
    const backend = new MockBackend({
      builtIn: PREVIEWING,
      models: { [MOCK_STREAMING_MODEL_ID]: STREAMING_INSTALLED },
      settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
    });
    shell(backend, <Detail id="builtin" kind="asr" previews onClose={() => undefined} />);
    const builtin = await screen.findByTestId("provider-asr-builtin-detail");
    const help = within(builtin).getByTestId("provider-abilities-help");
    expect(help).not.toHaveTextContent("录音结束后识别整段录音");
    expect(help).toHaveTextContent(t("engines.ability.streamingPreviewHelp"));
    const set = async (engines: Partial<ReturnType<typeof defaultEngineSettings>>) => {
      await act(async () => {
        await backend.invoke("settings_set_engines", {
          engines: { ...backend.peek().settings.engines, ...engines },
        });
      });
    };
    // 服务商的实时文字 off: the Live preview model shows the words, then nothing once it is off.
    await set({ provider_preview: false });
    expect(help).toHaveTextContent(t("engines.ability.streamingLocalHelp"));
    await set({ local_preview: false });
    expect(help).toHaveTextContent(t("engines.ability.streamingHiddenHelp"));
    // 整段输出: the whole recording after release, as before.
    await set({ output_mode: "whole_take" });
    expect(help).toHaveTextContent(t("engines.ability.wholePreviewHelp"));
    backend.destroy();
  });

  it("regression: while a fallback model stands in for the built-in service, its drawer still says what it does in the streaming mode the settings choose (docs/dictation.md §3.5, §3.15)", async () => {
    // The review of 2026-11-24: the line followed the mode in effect, 整段输出 while the fallback
    // model stands in, and promised the built-in service's preview, which no take gets then.
    const backend = new MockBackend({
      builtIn: PREVIEWING,
      providerKeys: [{ provider: "groq", kind: "asr" }],
      models: { [MOCK_STREAMING_MODEL_ID]: STREAMING_INSTALLED },
      settings: {
        engines: {
          ...defaultEngineSettings(),
          output_mode: "streaming_final",
          asr_fallback: {
            enabled: true,
            models: [{ provider: "groq", model: "whisper-large-v3" }],
          },
        },
      },
    });
    shell(backend, <Detail id="builtin" kind="asr" previews onClose={() => undefined} />);
    const builtin = await screen.findByTestId("provider-asr-builtin-detail");
    const help = within(builtin).getByTestId("provider-abilities-help");
    expect(help).toHaveTextContent(t("engines.ability.streamingPreviewHelp"));
    act(() => {
      backend.simulateQuotaExhausted("asr", Date.now() + 86_400_000);
    });
    await waitFor(() => {
      expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    });
    expect(help).toHaveTextContent(t("engines.ability.streamingPreviewHelp"));
    expect(help).not.toHaveTextContent("录音结束后识别整段录音");
    backend.destroy();
  });

  it("says what the built-in service would do in the output mode the settings choose while another provider is in use (docs/dictation.md §3.15)", async () => {
    // A realtime model runs 整段输出 as 边说边识别 (§11.9), which the built-in service would not.
    const backend = new MockBackend({
      builtIn: PREVIEWING,
      providerKeys: [{ provider: "stepfun", kind: "asr" }],
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "stepfun",
          providers: { stepfun: { asr_model: "stepaudio-2.5-asr-stream" } },
        },
      },
    });
    shell(backend, <Detail id="builtin" kind="asr" previews onClose={() => undefined} />);
    const builtin = await screen.findByTestId("provider-asr-builtin-detail");
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "stepfun",
      effective_output_mode: "streaming_final",
    });
    expect(within(builtin).getByTestId("provider-abilities-help")).toHaveTextContent(
      t("engines.ability.previewHelp"),
    );
    backend.destroy();
  });

  it("switches Kimi between its China and international sites, each with its own key page", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "kimi", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    const sites = within(form).getByRole("radiogroup", { name: t("engines.field.site") });
    const china = within(sites).getByRole("radio", { name: t("engines.site.cn") });
    const intl = within(sites).getByRole("radio", { name: t("engines.site.intl") });
    // The default site while the URL field is empty.
    expect(china).toHaveAttribute("aria-checked", "true");
    const url = within(form).getByLabelText(t("engines.field.baseUrl"));
    expect(url).toHaveAttribute("placeholder", "https://api.moonshot.cn/v1");
    await user.click(intl);
    expect(url).toHaveValue("https://api.moonshot.ai/v1");
    expect(intl).toHaveAttribute("aria-checked", "true");
    await user.click(within(form).getByRole("button", { name: t("engines.getKey") }));
    expect(backend.consolesOpened).toEqual(["kimi"]);
    expect(backend.consoleSites).toEqual(["intl"]);
    await user.type(within(form).getByLabelText(t("engines.field.key")), "sk-test");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { providers: { kimi: { llm_url: "https://api.moonshot.ai/v1" } } },
    });
    // Back to the default site: the field empties, so the catalogue's address follows.
    await user.click(china);
    expect(url).toHaveValue("");
    // Any other address is neither site.
    await user.type(url, "https://proxy.example.test/v1");
    expect(china).toHaveAttribute("aria-checked", "false");
    expect(intl).toHaveAttribute("aria-checked", "false");
    backend.destroy();
  });

  it("shows no site switch for a vendor with one address", async () => {
    const backend = new MockBackend();
    renderCard(backend, { id: "volcengine", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).queryByTestId("provider-site")).toBeNull();
    expect(
      within(within(form).getByRole("combobox", { name: t("engines.field.model") }))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "doubao-seed-2-1-lite-260915",
      "doubao-seed-2-1-turbo-260628",
      "doubao-seed-2-0-mini-260428",
      t("engines.field.modelOther"),
    ]);
    backend.destroy();
  });

  it("offers Model Studio's realtime model first and explains its workspace address", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "aliyun", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    const model = within(form).getByRole("combobox", { name: t("engines.field.model") });
    expect(model).toHaveValue("qwen-audio-3.1-asr-flash-streaming");
    expect(
      within(model)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      // docs/dictation.md §3.15: the realtime models are marked.
      t("engines.field.modelRealtime", { model: "qwen-audio-3.1-asr-flash-streaming" }),
      "qwen-audio-3.1-asr-flash",
      t("engines.field.modelRealtime", { model: "fun-asr-realtime" }),
      t("engines.field.modelOther"),
    ]);
    expect(form).toHaveTextContent(t("engines.field.baseUrlHelpAliyun"));
    const url = within(form).getByLabelText(t("engines.field.baseUrl"));
    expect(url).toHaveAttribute("placeholder", "https://dashscope.aliyuncs.com/compatible-mode/v1");
    await user.type(url, "https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
    await user.type(within(form).getByLabelText(t("engines.field.key")), "sk-test");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: {
        providers: {
          aliyun: { asr_url: "https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1" },
        },
      },
    });
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "aliyun",
      kind: "asr",
      value: "sk-test",
    });
    backend.destroy();
  });

  it("docs/dictation.md §3.7: the custom clean-up card chooses Responses and an effort; others have no such fields", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "custom", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    const api = within(form).getByRole("combobox", { name: t("engines.field.api") });
    expect(api).toHaveValue("chat_completions");
    expect(within(form).queryByRole("combobox", { name: t("engines.field.reasoning") })).toBeNull();
    await user.selectOptions(api, "Responses");
    const effort = within(form).getByRole("combobox", { name: t("engines.field.reasoning") });
    expect(effort).toHaveValue("");
    expect(screen.getByTestId("provider-api-help")).toHaveTextContent(
      t("engines.field.reasoningHelp"),
    );
    await user.selectOptions(effort, "high");
    await user.type(
      within(form).getByLabelText(t("engines.field.baseUrl")),
      "http://127.0.0.1:8787/v1",
    );
    // The custom provider has no model list: the field is a plain one.
    await user.type(within(form).getByLabelText(t("engines.field.modelCustom")), "claude-opus-5-5");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: {
        providers: {
          custom: {
            llm_url: "http://127.0.0.1:8787/v1",
            llm_model: "claude-opus-5-5",
            llm_api: "responses",
            llm_reasoning: "high",
          },
        },
      },
    });
    backend.destroy();
  });

  it("shows no interface choice on a vendor's clean-up card or the custom recognition card", async () => {
    const backend = new MockBackend();
    renderCard(backend, { id: "openai", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).queryByRole("combobox", { name: t("engines.field.api") })).toBeNull();
    expect(screen.queryByTestId("provider-api-help")).toBeNull();
    backend.destroy();
  });

  it("refuses a draft the checks reject and saves nothing", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    const notify = renderCard(backend, { id: "custom", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(screen.getByTestId("provider-problem")).toHaveTextContent(t("engines.check.missingUrl"));
    expect(invoke).not.toHaveBeenCalledWith("settings_patch_engines", expect.anything());
    expect(notify).not.toHaveBeenCalled();
    backend.destroy();
  });

  it("设为当前 in the drawer saves the draft, switches the service to the provider and closes", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    const notify = renderCard(backend, { id: "groq", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    // Groq needs its key: the checks refuse first, and nothing is switched.
    await user.click(within(form).getByRole("button", { name: t("engines.saveAndUse") }));
    expect(within(form).getByTestId("provider-problem")).toHaveTextContent(
      t("engines.check.missingKey"),
    );
    expect(invoke).not.toHaveBeenCalledWith("settings_patch_engines", expect.anything());
    expect(notify.onClose).not.toHaveBeenCalled();
    await user.type(within(form).getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(within(form).getByRole("button", { name: t("engines.saveAndUse") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { llm_provider: "groq" },
    });
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "groq",
      kind: "llm",
      value: "gsk_test",
    });
    expect(notify).toHaveBeenLastCalledWith(
      `${t("engines.used", { provider: t("engines.provider.groq") })}${t("engines.savedKey")}`,
      "neutral",
      { label: t("engines.undo"), onClick: expect.any(Function) as () => void },
    );
    expect(notify.onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: t("engines.getKey") }));
    expect(backend.consolesOpened).toEqual(["groq"]);
    backend.destroy();
  });

  it("a card names the provider, its host or what it is, its state and its model; 设为当前 switches without opening it", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ providerKeys: [{ provider: "groq", kind: "asr" }] });
    const invoke = vi.spyOn(backend, "invoke");
    const notify = shell(backend, <Cards kind="asr" />);
    await screen.findByTestId("provider-asr-groq");
    expect(cardsShown().map((c) => c.getAttribute("aria-label"))).toEqual([
      "内置服务",
      "本机",
      "Groq",
      "OpenAI",
      "xAI Grok",
      "Mistral AI",
      "硅基流动",
      "阿里云百炼",
      "火山引擎豆包语音",
      "腾讯云语音识别",
      "讯飞语音听写",
      "讯飞实时语音转写",
      "百度智能云语音",
      "阶跃星辰",
      "智谱 GLM",
      "小米 MiMo",
      "自定义接口",
    ]);
    const builtin = screen.getByTestId("provider-asr-builtin");
    expect(builtin).toHaveAttribute("data-selected", "true");
    expect(builtin).toHaveTextContent("随应用提供，无需密钥");
    expect(within(builtin).getByText("使用中")).toBeInTheDocument();
    expect(within(builtin).queryByText("就绪")).toBeNull();
    // 使用中 says it once.
    expect(within(builtin).queryByRole("button", { name: t("engines.setCurrent") })).toBeNull();
    expect(within(builtin).getByTestId("provider-model")).toHaveTextContent("Qwen/Qwen3-ASR-1.7B");
    // The in-use block is a soft accent one, never a solid fill (user feedback 2026-10-10).
    const block = builtin.querySelector("[data-mark]")?.parentElement;
    expect(block?.className).toContain("bg-accent-soft");
    expect(block?.className).not.toMatch(/(^|\s)bg-accent(\s|$)/);
    const groq = screen.getByTestId("provider-asr-groq");
    expect(groq).toHaveTextContent("api.groq.com");
    expect(within(groq).getByText("就绪")).toBeInTheDocument();
    expect(screen.getByTestId("provider-asr-openai")).toHaveTextContent("未配置");
    expect(within(groq).getByTestId("provider-model")).toHaveTextContent("whisper-large-v3-turbo");
    expect(screen.getByTestId("provider-asr-custom")).toHaveTextContent("OpenAI 兼容接口");
    expect(
      within(screen.getByTestId("provider-asr-local")).getByText("模型未下载"),
    ).toBeInTheDocument();
    await user.click(within(groq).getByRole("button", { name: t("engines.setCurrent") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { asr_provider: "groq" },
    });
    expect(notify).toHaveBeenCalledWith(t("engines.used", { provider: "Groq" }), "neutral", {
      label: t("engines.undo"),
      onClick: expect.any(Function) as () => void,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("provider-asr-groq")).toHaveAttribute("data-selected", "true");
    });
    expect(screen.getByTestId("provider-asr-builtin")).not.toHaveAttribute("data-selected");
    backend.destroy();
  });

  // With no key saved, 设为当前 on the OpenAI card made it the recognition service at once:
  // `asr_ready` went from true to false and the message still read as a success.
  it("regression: a provider without its key is not switched to; its card opens the form on the key", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    const notify = shell(backend, <Cards kind="asr" />);
    const openai = await screen.findByTestId("provider-asr-openai");
    const ready = backend.peek().engines.asr_ready;
    expect(within(openai).queryByRole("button", { name: t("engines.setCurrent") })).toBeNull();
    await user.click(within(openai).getByRole("button", { name: t("engines.fill.key") }));
    const drawer = await screen.findByRole("dialog", { name: "OpenAI" });
    expect(within(drawer).getByLabelText(t("engines.field.key"))).toHaveFocus();
    expect(invoke).not.toHaveBeenCalledWith("settings_patch_engines", expect.anything());
    expect(notify).not.toHaveBeenCalled();
    expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    expect(backend.peek().engines.asr_ready).toBe(ready);
    // Esc leads back to the button that opened it.
    await user.keyboard("{Escape}");
    expect(within(openai).getByRole("button", { name: t("engines.fill.key") })).toHaveFocus();
    // The form's own action saves what is missing and only then switches.
    await user.click(within(openai).getByRole("button", { name: t("engines.fill.key") }));
    const form = within(await screen.findByTestId("provider-form"));
    await user.type(form.getByLabelText(t("engines.field.key")), "sk-test");
    await user.click(form.getByRole("button", { name: t("engines.saveAndUse") }));
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("openai");
    });
    expect(backend.peek().engines.asr_issue).toBeUndefined();
    // The card is among those set up now, and has the focus again.
    const list = screen.getByRole("list", { name: "服务商" });
    await waitFor(() => {
      expect(within(list).getByRole("button", { name: "OpenAI" })).toHaveFocus();
    });
    backend.destroy();
  });

  it.each([
    ["custom", "asr", "url", () => screen.getByLabelText(t("engines.field.baseUrl"))],
    ["ollama", "llm", "model", () => screen.getByLabelText(t("engines.field.modelCustom"))],
    ["tencent", "asr", "key", () => screen.getByTestId("credential-app_id")],
  ] as const)(
    "%s's card opens its form on what it still needs",
    async (id, kind, field, focused) => {
      const user = userEvent.setup();
      const backend = new MockBackend();
      shell(backend, <Cards kind={kind} />);
      const card = await screen.findByTestId(`provider-${kind}-${id}`);
      await user.click(within(card).getByRole("button", { name: t(`engines.fill.${field}`) }));
      await screen.findByTestId("provider-form");
      expect(focused()).toHaveFocus();
      backend.destroy();
    },
  );

  it("the on-device provider without a model leads to its library instead of switching", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    shell(backend, <Cards kind="asr" />);
    const local = await screen.findByTestId("provider-asr-local");
    await user.click(within(local).getByRole("button", { name: t("engines.fill.local_model") }));
    const drawer = await screen.findByRole("dialog", { name: "本机" });
    expect(within(drawer).queryByRole("button", { name: t("engines.setCurrent") })).toBeNull();
    expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    backend.destroy();
  });

  it("a switch from a card can be undone from its message", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({ providerKeys: [{ provider: "groq", kind: "asr" }] });
    const notify = shell(backend, <Cards kind="asr" />);
    const groq = await screen.findByTestId("provider-asr-groq");
    await user.click(within(groq).getByRole("button", { name: t("engines.setCurrent") }));
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith("已切换到 Groq", "neutral", {
        label: "撤销",
        onClick: expect.any(Function),
      });
    });
    expect(backend.peek().settings.engines.asr_provider).toBe("groq");
    act(() => {
      notify.mock.calls[0]?.[2]?.onClick();
    });
    await waitFor(() => {
      expect(backend.peek().settings.engines.asr_provider).toBe("builtin");
    });
    backend.destroy();
  });

  // Eight of the nine cards on the AI page carried an orange 缺少密钥 although nobody had meant to
  // use them, so the one that needed attention could not be told apart.
  it("regression: only a provider in use or on the fallback list is marked in orange; one never set up is 未配置, under 更多服务商", async () => {
    const backend = new MockBackend({
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_fallback: { enabled: true, models: [{ provider: "openai", model: "whisper-1" }] },
          providers: { siliconflow: { asr_model: "FunAudioLLM/SenseVoiceSmall" } },
        },
      },
      providerKeys: [{ provider: "groq", kind: "asr" }],
    });
    shell(backend, <Cards kind="asr" />);
    const set = await screen.findByRole("list", { name: "服务商" });
    const more = screen.getByRole("list", { name: t("engines.moreProviders") });
    const names = (list: HTMLElement) =>
      within(list)
        .getAllByRole("article")
        .map((c) => c.getAttribute("aria-label"));
    // In use, on this computer, on the fallback list, with a saved key, with a saved model.
    expect(names(set)).toEqual(["内置服务", "本机", "OpenAI", "Groq", "硅基流动"]);
    expect(names(more)).toContain("xAI Grok");
    const badge = (id: ProviderId, text: string) =>
      within(screen.getByTestId(`provider-asr-${id}`)).getByText(text);
    expect(badge("openai", "缺少密钥")).toHaveAttribute("data-tone", "warn");
    expect(badge("siliconflow", "缺少密钥")).toHaveAttribute("data-tone", "neutral");
    expect(badge("xai", "未配置")).toHaveAttribute("data-tone", "muted");
    expect(badge("xai", "未配置").className).not.toMatch(/\bbg-|\bborder\b/);
    expect(screen.queryAllByText("缺少密钥")).toHaveLength(2);
    backend.destroy();
  });

  it("a click on a card opens its drawer, which Esc closes, back on the card", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      models: { [MOCK_MODEL_CATALOGUE[0]?.id ?? ""]: STREAMING_INSTALLED },
    });
    shell(backend, <Cards kind="asr" />);
    const groq = await screen.findByTestId("provider-asr-groq");
    const open = within(groq).getByRole("button", { name: "Groq" });
    expect(open).toHaveAttribute("aria-haspopup", "dialog");
    expect(open).toHaveAttribute("aria-expanded", "false");
    await user.click(open);
    const drawer = screen.getByRole("dialog", { name: "Groq" });
    expect(drawer).toHaveAttribute("data-testid", "provider-asr-groq-detail");
    expect(drawer).toHaveAccessibleDescription(t("engines.providerNote.groq"));
    expect(within(drawer).getByText("未配置")).toBeInTheDocument();
    expect(groq).toHaveAttribute("data-open", "true");
    expect(open).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(groq).not.toHaveAttribute("data-open");
    expect(open).toHaveFocus();
    // The on-device drawer is wider: its model cards come two to a row.
    await user.click(
      within(screen.getByTestId("provider-asr-local")).getByRole("button", { name: "本机" }),
    );
    const local = screen.getByRole("dialog", { name: "本机" });
    expect(local.style.width).toMatch(/^min\(720px, .*100vw/);
    // 设为当前 there switches to the on-device models.
    await user.click(within(local).getByRole("button", { name: t("engines.setCurrent") }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(async () => {
      expect((await backend.getState()).settings.engines.asr_provider).toBe("local");
    });
    backend.destroy();
  });

  it("regression: a long model id wraps in its own row, never beside the endpoint field", async () => {
    // User report 2026-10-10: the model select was never narrower than its longest option and
    // sat beside the endpoint field in one grid row, so a long id covered part of the address.
    const long = "FunAudioLLM/SenseVoiceSmall-2026-09-preview-int8-streaming";
    const backend = new MockBackend({
      settings: {
        engines: { ...defaultEngineSettings(), providers: { siliconflow: { asr_model: long } } },
      },
    });
    renderCard(backend, { id: "siliconflow", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    const model = within(form).getByRole("combobox", { name: t("engines.field.model") });
    expect(model).toHaveValue(long);
    // The chosen id is drawn in full on as many lines as it takes; no copy sets a width.
    expect(form.querySelector("[data-select-face]")).toHaveTextContent(long);
    expect(form.querySelector("[data-select-sizer]")).toBeNull();
    // One field per row: nothing in the drawer lays fields out in columns.
    for (const el of [form, ...form.querySelectorAll("[class]")])
      expect(el.getAttribute("class") ?? "").not.toMatch(/grid-template-columns|grid-cols-/);
    const url = within(form).getByLabelText(t("engines.field.baseUrl"));
    expect(model.closest("section")).not.toBe(url.closest("section"));
    backend.destroy();
  });

  it("tests the connection and offers the listed models", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      providerKeys: [{ provider: "groq", kind: "asr" }],
      probeModels: { groq: ["whisper-x"] },
    });
    renderCard(backend, { id: "groq", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    await user.click(within(form).getByRole("button", { name: t("engines.probe") }));
    expect(
      await screen.findByTestId("probe-result", {}, { timeout: MOCK_PROBE_MS * 20 }),
    ).toHaveTextContent(t("engines.probeResult.ok", { n: 1, ms: MOCK_PROBE_MS }));
    expect(within(form).getByRole("option", { name: "whisper-x" })).toBeInTheDocument();
    backend.destroy();
  });

  it("regression: with a saved key the model list has every model the provider lists, under 测试连接's count", async () => {
    // User report 2026-10-12: the select offered the few suggested models while 测试连接 counted
    // many, and the user had to type a model id.
    const user = userEvent.setup();
    const listed = [
      "qwen/qwen3.8-27b",
      "openai/gpt-oss-120b",
      "moonshotai/kimi-k3",
      "meta/llama-5",
    ];
    const backend = new MockBackend({ probeModels: { groq: listed } });
    await backend.invoke("provider_key_set", { provider: "groq", kind: "llm", value: "gsk_saved" });
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "groq", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    // The drawer asks for the latest list as it opens: from an effect, which a slow machine runs
    // after the form is on the page (main's CI, 2026-10-13), so the test waits for the call.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("provider_models_refresh", {
        provider: "groq",
        kind: "llm",
      });
    });
    const select = within(form).getByTestId("provider-model-select");
    const offered = await within(select).findByRole(
      "group",
      { name: t("engines.field.modelOffered", { n: 4 }) },
      { timeout: MOCK_PROBE_MS * 20 },
    );
    expect(
      within(offered)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["meta/llama-5", "moonshotai/kimi-k3", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
    // The suggested models first, then 其他模型…, then the provider's: what arrives goes last.
    expect(
      within(select)
        .getAllByRole("option")
        .slice(0, 4)
        .map((o) => o.textContent),
    ).toEqual([
      "qwen/qwen3.8-27b",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      t("engines.field.modelOther"),
    ]);
    expect(within(form).getByTestId("provider-model-help")).toHaveTextContent(
      "列表包含服务商提供的 4 个可用模型，每次打开列表时更新。",
    );
    // 测试连接 counts the same models.
    await user.click(within(form).getByRole("button", { name: t("engines.probe") }));
    expect(
      await screen.findByTestId("probe-result", {}, { timeout: MOCK_PROBE_MS * 20 }),
    ).toHaveTextContent(t("engines.probeResult.ok", { n: 4, ms: MOCK_PROBE_MS }));
    // Each time the list opens it is asked again, and a listed model can be chosen and saved.
    invoke.mockClear();
    await user.pointer({ keys: "[MouseLeft>]", target: select });
    expect(invoke).toHaveBeenCalledWith("provider_models_refresh", {
      provider: "groq",
      kind: "llm",
    });
    await user.selectOptions(select, "moonshotai/kimi-k3");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { providers: { groq: { llm_model: "moonshotai/kimi-k3" } } },
    });
    backend.destroy();
  });

  it("a saved key's list follows a save, and Model Studio's drawer links its quota page", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend({
      probeModels: { aliyun: ["qwen3.8-flash", "qwen-plus-latest"] },
    });
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "aliyun", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    // No key yet: the select has the suggestions only, and says where the rest come from.
    expect(within(form).getByTestId("provider-model-help")).toHaveTextContent(
      t("engines.field.modelHelp"),
    );
    await user.type(within(form).getByLabelText(t("engines.field.key")), "sk-test");
    invoke.mockClear();
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    // The list is asked for once the key is stored, after it.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("provider_models_refresh", {
        provider: "aliyun",
        kind: "llm",
      });
    });
    const order = invoke.mock.calls.map(([name]) => name);
    expect(order.indexOf("provider_key_set")).toBeLessThan(
      order.indexOf("provider_models_refresh"),
    );
    expect(
      await within(form).findByRole(
        "group",
        { name: t("engines.field.modelOffered", { n: 2 }) },
        { timeout: MOCK_PROBE_MS * 20 },
      ),
    ).toBeInTheDocument();
    // docs/dictation.md §3.5: the quota is read in the console; the drawer says so and links it.
    expect(within(form).getByTestId("provider-quota-help")).toHaveTextContent(
      t("engines.quotaHelp"),
    );
    await user.click(within(form).getByTestId("provider-quota"));
    expect(backend.quotaPagesOpened).toEqual(["aliyun"]);
    backend.destroy();
  });

  it("a vendor's card and drawer show its own mark; the built-in one the app's, the on-device and custom ones the app's icons", async () => {
    // User request 2026-10-12: the providers' real icons.
    const user = userEvent.setup();
    const backend = new MockBackend();
    shell(backend, <Cards kind="asr" />);
    await screen.findByTestId("provider-asr-groq");
    const marks = cardsShown().map((card) => [
      card.getAttribute("aria-label"),
      card.querySelector("[data-mark]")?.getAttribute("data-mark") ??
        card.querySelector("[data-icon]")?.getAttribute("data-icon"),
    ]);
    expect(marks).toEqual([
      ["内置服务", "builtin"],
      ["本机", "cpu"],
      ["OpenAI", "openai"],
      ["Groq", "groq"],
      ["xAI Grok", "xai"],
      ["Mistral AI", "mistral"],
      ["硅基流动", "siliconflow"],
      ["阿里云百炼", "aliyun"],
      ["火山引擎豆包语音", "volcengine_speech"],
      ["腾讯云语音识别", "tencent"],
      ["讯飞语音听写", "iflytek"],
      ["讯飞实时语音转写", "iflytek_rtasr"],
      ["百度智能云语音", "baidu"],
      ["阶跃星辰", "stepfun"],
      ["智谱 GLM", "glm"],
      ["小米 MiMo", "mimo"],
      ["自定义接口", "link"],
    ]);
    // The marks are decorative: the provider's name says who it is.
    const groq = screen.getByRole("article", { name: "Groq" });
    expect(groq.querySelector("[data-mark]")).toHaveAttribute("aria-hidden", "true");
    await user.click(within(groq).getByRole("button", { name: "Groq" }));
    const drawer = await screen.findByTestId("provider-asr-groq-detail");
    expect(drawer.querySelector("header [data-mark='groq']")).not.toBeNull();
    backend.destroy();
  });

  it("picks one of the built-in clean-up's models, the first kept as no choice", async () => {
    // User request 2026-10-08: the built-in service offers the Qwen and GPT-OSS models its
    // gateway serves.
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    const notify = renderCard(backend, { id: "builtin", kind: "llm" });
    const select = await screen.findByRole("combobox", { name: t("engines.field.model") });
    expect([...select.querySelectorAll("option")].map((o) => o.value)).toEqual([
      "qwen/qwen3.8-27b",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
    ]);
    await user.selectOptions(select, "openai/gpt-oss-120b");
    expect(invoke).toHaveBeenLastCalledWith("settings_patch_engines", {
      patch: { providers: { builtin: { llm_model: "openai/gpt-oss-120b" } } },
    });
    expect(notify).toHaveBeenLastCalledWith(
      t("engines.saved", { provider: t("engines.provider.builtin") }),
    );
    await waitFor(async () => {
      expect((await backend.getState()).engines.refine_model).toBe("openai/gpt-oss-120b");
    });
    expect(screen.getByRole("combobox", { name: t("engines.field.model") })).toHaveValue(
      "openai/gpt-oss-120b",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: t("engines.field.model") }),
      "qwen/qwen3.8-27b",
    );
    expect(invoke).toHaveBeenLastCalledWith("settings_patch_engines", {
      patch: { providers: { builtin: null } },
    });
    // Recognition offers one model: named, not chosen.
    backend.destroy();
    const one = new MockBackend();
    renderCard(one, { id: "builtin", kind: "asr" });
    expect(
      await screen.findByText(t("engines.model", { model: "Qwen/Qwen3-ASR-1.7B" })),
    ).toBeInTheDocument();
    one.destroy();
  });

  it("offers Google AI Studio's Gemini models for polish, with the user's own key", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const invoke = vi.spyOn(backend, "invoke");
    renderCard(backend, { id: "google", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    const select = within(form).getByRole("combobox", { name: t("engines.field.model") });
    expect([...select.querySelectorAll("option")].map((o) => o.value)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.1-flash-lite",
      "__other__",
    ]);
    expect(screen.getByText(t("engines.providerNote.google"))).toBeInTheDocument();
    await user.selectOptions(select, "gemini-3.8-flash");
    await user.type(within(form).getByLabelText(t("engines.field.key")), "AIza-test");
    await user.click(within(form).getByRole("button", { name: t("engines.save") }));
    expect(invoke).toHaveBeenCalledWith("settings_patch_engines", {
      patch: { providers: { google: { llm_model: "gemini-3.8-flash" } } },
    });
    expect(invoke).toHaveBeenCalledWith("provider_key_set", {
      provider: "google",
      kind: "llm",
      value: "AIza-test",
    });
    backend.destroy();
  });

  it("explains the built-in service and shows the shell's body for the on-device card", async () => {
    const backend = new MockBackend();
    renderCard(backend, { id: "builtin", kind: "asr" });
    expect(await screen.findByText(t("engines.builtinBody"))).toBeInTheDocument();
    expect(screen.queryByTestId("provider-form")).toBeNull();
    // Nothing to set up for either (docs/dictation.md §3.16).
    expect(screen.queryByTestId("provider-setup-steps")).toBeNull();
    expect(screen.queryByTestId("provider-guide")).toBeNull();
    backend.destroy();
    const desktop = new MockBackend();
    renderCard(desktop, { id: "local", kind: "asr", localBody: <p>本地模型库</p> });
    expect(await screen.findByText("本地模型库")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-guide")).toBeNull();
    desktop.destroy();
  });

  it("docs/dictation.md §3.16: 配置方法 lists the provider's steps and opens its pages and its guide section", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    renderCard(backend, { id: "ollama", kind: "llm" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).getByRole("heading", { name: t("engines.setup.title") })).toBeVisible();
    const steps = within(within(form).getByTestId("provider-setup-steps")).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual(setupSteps("ollama", zhCN));
    // Ollama has no key: its setup page is the download, and there is no key page.
    await user.click(within(form).getByTestId("provider-setup"));
    expect(backend.setupPagesOpened).toEqual(["ollama"]);
    expect(within(form).getByTestId("provider-setup")).toHaveTextContent(
      setupPageLabel("ollama", zhCN),
    );
    expect(within(form).queryByRole("button", { name: t("engines.getKey") })).toBeNull();
    await user.click(within(form).getByRole("button", { name: t("engines.setup.guide") }));
    expect(backend.guidesOpened).toEqual([
      { page: "providers", locale: "zh-CN", provider: "ollama" },
    ]);
    backend.destroy();
  });

  it("puts 获取密钥 under 配置方法, out of the key row, and shows no setup page a vendor lacks", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    renderCard(backend, { id: "groq", kind: "asr" });
    const form = await screen.findByTestId("provider-form");
    expect(within(form).queryByTestId("provider-setup")).toBeNull();
    const getKey = within(form).getAllByRole("button", { name: t("engines.getKey") });
    expect(getKey).toHaveLength(1);
    expect(getKey[0]).toHaveAttribute("data-testid", "provider-console");
    await user.click(getKey[0] as HTMLElement);
    expect(backend.consolesOpened).toEqual(["groq"]);
    await user.click(within(form).getByTestId("provider-guide"));
    expect(backend.guidesOpened).toEqual([
      { page: "providers", locale: "zh-CN", provider: "groq" },
    ]);
    backend.destroy();
  });
});

describe("useProviderProbe", () => {
  function silent(invoke: Backend["invoke"]): Backend {
    const inner = new MockBackend();
    return Object.assign(Object.create(inner) as Backend, {
      invoke,
      on: () => () => undefined,
    });
  }

  function wrapper(backend: Backend) {
    return ({ children }: { children: ReactNode }) => (
      <BackendProvider backend={backend}>{children}</BackendProvider>
    );
  }

  // Row and drawer receive the same provider_probe event without a request id.
  // A draft answer used to turn a freshly remounted saved row green.
  it("regression: one probe can be in flight per service and only the initiator gets the result", () => {
    const invoke = vi.fn(() => Promise.resolve());
    const listeners = new Set<Parameters<Backend["on"]>[0]>();
    const backend = silent(invoke);
    backend.on = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const answer = () => {
      for (const listener of listeners)
        listener({ type: "provider_probe", provider: "groq", kind: "asr", result: "ok" });
    };
    const row = renderHook(() => useProviderProbe("groq", "asr"), { wrapper: wrapper(backend) });
    act(() => row.result.current.run({}));
    const form = renderHook(() => useProviderProbe("groq", "asr"), { wrapper: wrapper(backend) });
    expect(form.result.current.pending).toBe(true);
    act(() => form.result.current.run({ model: "draft" }));
    expect(invoke).toHaveBeenCalledTimes(1);
    act(answer);
    expect(row.result.current.report?.result).toBe("ok");
    expect(form.result.current.report).toBeUndefined();
    act(() => form.result.current.run({ model: "draft" }));
    expect(invoke).toHaveBeenCalledTimes(2);
    form.unmount();
    row.unmount();
    const next = renderHook(() => useProviderProbe("groq", "asr"), { wrapper: wrapper(backend) });
    expect(next.result.current.pending).toBe(true);
    act(answer);
    expect(next.result.current.pending).toBe(false);
    expect(next.result.current.report).toBeUndefined();
    act(answer);
    expect(next.result.current.report).toBeUndefined();
    next.unmount();
    expect(listeners.size).toBe(0);
  });

  it("says the test timed out when no answer comes", async () => {
    vi.useFakeTimers();
    try {
      const backend = silent(() => Promise.resolve(undefined as never));
      const { result } = renderHook(() => useProviderProbe("groq", "asr"), {
        wrapper: wrapper(backend),
      });
      act(() => {
        result.current.run({ baseUrl: " https://x.test/v1 ", key: " " });
      });
      expect(result.current.pending).toBe(true);
      act(() => {
        vi.advanceTimersByTime(PROBE_WAIT_MS);
      });
      expect(result.current.pending).toBe(false);
      expect(result.current.report).toEqual({
        provider: "groq",
        kind: "asr",
        result: "failed",
        reason: "timeout",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the shell cannot test when the command is refused", async () => {
    const backend = silent(() => Promise.reject(new Error("no")));
    const { result } = renderHook(() => useProviderProbe("custom", "llm"), {
      wrapper: wrapper(backend),
    });
    act(() => {
      result.current.run({});
    });
    await waitFor(() => {
      expect(result.current.report?.reason).toBe("unsupported");
    });
    expect(result.current.pending).toBe(false);
  });
});

// docs/dictation.md §3.19: the day the built-in clean-up closes, beside it and nothing else.
describe("the closing of the built-in AI polish on its card", () => {
  it.each([
    ["llm" as const, ["1 月 15 日关闭"]],
    ["asr" as const, []],
  ])("the %s cards", async (kind, tags) => {
    const backend = new MockBackend({ refineClosing: "announced" });
    shell(backend, <Cards kind={kind} />);
    const cards = await waitFor(() => {
      const found = cardsShown();
      expect(found.length).toBeGreaterThan(1);
      return found;
    });
    const tagged = cards.filter((card) => within(card).queryByTestId("closing-tag") !== null);
    expect(tagged.map((card) => within(card).getByTestId("closing-tag").textContent)).toEqual(tags);
    for (const card of tagged) expect(card).toHaveTextContent(t("engines.provider.builtin"));
    backend.destroy();
  });

  it("is said in the drawer too", async () => {
    const backend = new MockBackend({ refineClosing: "due" });
    renderCard(backend, { id: "builtin", kind: "llm" });
    expect(await screen.findByTestId("closing-tag")).toHaveTextContent("即将停止");
    backend.destroy();
  });
});
