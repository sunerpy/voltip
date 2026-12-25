import {
  type ProviderId,
  type ServiceKind,
  defaultEngineSettings,
  polishStatus,
  zhT,
} from "@voltip/shared";
import {
  MOCK_KEY_STORE_FAILURE,
  MOCK_SETTINGS_FAILURE,
  MockBackend,
  type MockBackendOptions,
} from "@voltip/shared/mock";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { BackendProvider, useUiState } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { type FeatureConfirm, type FeatureShell, FeatureShellProvider } from "../shell";
import { ProviderCards } from "./ProviderCard";

const t = zhT.t;
const GROQ = t("engines.provider.groq");
/** The button on the message after a switch. */
const UNDO = { label: t("engines.undo"), onClick: expect.any(Function) as () => void };
/** All that is said of a write without an answer in time. */
const PENDING = /^保存尚未完成，可能正在等待系统钥匙串确认。请稍后查看是否已保存。$/;

/** The cards of `kind`, with `id`'s drawer open; closing it takes the drawer away, as on a page. */
function Page({ kind, id }: { kind: ServiceKind; id?: ProviderId }) {
  const state = useUiState();
  return (
    <ProviderCards
      kind={kind}
      providers={state.engines.providers.filter((p) => p[kind] !== undefined)}
      label="服务商"
      {...(id === undefined ? {} : { initialOpen: id })}
    />
  );
}

function open(kind: ServiceKind, id: ProviderId | undefined, options: MockBackendOptions = {}) {
  const backend = new MockBackend(options);
  const invoke = vi.spyOn(backend, "invoke");
  const notify = vi.fn<FeatureShell["notify"]>();
  const confirm = vi.fn<(request: FeatureConfirm) => void>();
  render(
    <BackendProvider backend={backend}>
      <I18nProvider locale="zh-CN">
        <FeatureShellProvider shell={{ notify, confirm }}>
          <Page kind={kind} {...(id === undefined ? {} : { id })} />
        </FeatureShellProvider>
      </I18nProvider>
    </BackendProvider>,
  );
  return { backend, invoke, notify, confirm };
}

/** The commands a save sent, in order, once per `core_commit`. */
function written(invoke: { mock: { calls: readonly unknown[][] } }): string[] {
  return invoke.mock.calls.flatMap(([name, args]) =>
    name === "core_commit" ? [(args as { command: { command: string } }).command.command] : [],
  );
}

const form = async () => within(await screen.findByTestId("provider-form"));

describe("saving a provider's form (docs/dictation.md §3.19)", () => {
  // The form sent the settings, then the key, and reported 「已切换」 without waiting for either:
  // with a locked keychain Groq became the current service and no key was stored.
  it("regression: a key the secret store refuses switches nothing, and the form stays with the reason", async () => {
    const user = userEvent.setup();
    const { backend, invoke, notify } = open("llm", "groq", {
      keyStoreFailure: MOCK_KEY_STORE_FAILURE,
    });
    const before = backend.peek().settings.engines;
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    expect(await screen.findByTestId("provider-problem")).toHaveTextContent("密钥未保存");
    expect(screen.getByTestId("provider-problem")).toHaveTextContent("当前服务商均未更改");
    expect(backend.peek().settings.engines).toEqual(before);
    expect(written(invoke)).toEqual(["provider_key_set"]);
    expect(notify).not.toHaveBeenCalled();
    // Everything typed is still there for another try.
    expect(fields.getByLabelText(t("engines.field.key"))).toHaveValue("gsk_test");
    act(() => {
      backend.simulateKeyStoreFailure(null);
    });
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    await waitFor(() => {
      expect(screen.queryByTestId("provider-form")).toBeNull();
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("groq");
    expect(notify).toHaveBeenLastCalledWith(
      `${t("engines.used", { provider: GROQ })}${t("engines.savedKey")}`,
      "neutral",
      UNDO,
    );
    backend.destroy();
  });

  // Both writes were fired together and the settings went first.
  it("regression: the key is stored before the settings are written, and success is reported after both", async () => {
    const user = userEvent.setup();
    const { backend, invoke, notify } = open("asr", "groq");
    const answers: (() => void)[] = [];
    const real = MockBackend.prototype.invoke.bind(backend) as (
      ...args: unknown[]
    ) => Promise<never>;
    invoke.mockImplementation((name: string, args: unknown) =>
      name === "core_commit"
        ? new Promise((resolve, reject) => {
            answers.push(() => {
              real(name, args).then(resolve, reject);
            });
          })
        : real(name, args),
    );
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    const use = fields.getByRole("button", { name: t("engines.saveAndUse") });
    await user.click(use);
    // In progress: it says so, takes no second press, and nothing is reported.
    expect(use).toHaveTextContent(t("engines.saving"));
    expect(use).toBeDisabled();
    expect(fields.getByRole("button", { name: t("engines.save") })).toBeDisabled();
    await user.click(use);
    expect(written(invoke)).toEqual(["provider_key_set"]);
    expect(notify).not.toHaveBeenCalled();
    await act(async () => {
      answers.shift()?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(written(invoke)).toEqual(["provider_key_set", "settings_patch_engines"]);
    });
    expect(notify).not.toHaveBeenCalled();
    act(() => {
      answers.shift()?.();
    });
    await waitFor(() => {
      expect(notify).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("provider-form")).toBeNull();
    backend.destroy();
  });

  it("settings that cannot be written keep the form, say the key was saved, and switch nothing", async () => {
    const user = userEvent.setup();
    const { backend, notify } = open("llm", "groq", { settingsFailure: MOCK_SETTINGS_FAILURE });
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    expect(await screen.findByTestId("provider-problem")).toHaveTextContent(
      "密钥已保存，但设置未保存",
    );
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    expect(notify).not.toHaveBeenCalled();
    // The key is in the keychain: the field is empty again, and the retry needs none.
    expect(fields.getByLabelText(t("engines.field.key"))).toHaveValue("");
    act(() => {
      backend.simulateSettingsFailure(null);
    });
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(
        t("engines.used", { provider: GROQ }),
        "neutral",
        UNDO,
      );
    });
    backend.destroy();
  });

  // The core stops waiting while the system still asks about the keychain: 「密钥未保存」 was said,
  // and the key was stored a moment later.
  it("regression: a key without an answer in time keeps the form and the key, and claims neither", async () => {
    const user = userEvent.setup();
    const { backend, invoke, notify } = open("llm", "groq", { unanswered: "provider_key_set" });
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    expect(await screen.findByTestId("provider-problem")).toHaveTextContent(PENDING);
    expect(fields.getByLabelText(t("engines.field.key"))).toHaveValue("gsk_test");
    expect(written(invoke)).toEqual(["provider_key_set"]);
    expect(notify).not.toHaveBeenCalled();
    act(() => {
      backend.simulateUnanswered(null);
    });
    await user.click(fields.getByRole("button", { name: t("engines.saveAndUse") }));
    await waitFor(() => {
      expect(screen.queryByTestId("provider-form")).toBeNull();
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("groq");
    backend.destroy();
  });

  it("保存 reports and closes only once written, and leaves the current service alone", async () => {
    const user = userEvent.setup();
    const { backend, notify } = open("llm", "groq");
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(fields.getByRole("button", { name: t("engines.save") }));
    await waitFor(() => {
      expect(screen.queryByTestId("provider-form")).toBeNull();
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      `${t("engines.saved", { provider: GROQ })}${t("engines.savedKey")}`,
    );
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    backend.destroy();
  });

  it("a form closed while it saves still reports a failure", async () => {
    const user = userEvent.setup();
    const { backend, invoke, notify } = open("llm", "groq");
    let refuse = (): void => undefined;
    const real = MockBackend.prototype.invoke.bind(backend) as (
      ...args: unknown[]
    ) => Promise<never>;
    invoke.mockImplementation((name: string, args: unknown) =>
      name === "core_commit"
        ? new Promise((_, reject) => {
            refuse = () => {
              reject(new Error(MOCK_KEY_STORE_FAILURE));
            };
          })
        : real(name, args),
    );
    const fields = await form();
    await user.type(fields.getByLabelText(t("engines.field.key")), "gsk_test");
    await user.click(fields.getByRole("button", { name: t("engines.save") }));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("provider-form")).toBeNull();
    act(() => {
      refuse();
    });
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(expect.stringContaining("密钥未保存"), "danger");
    });
    backend.destroy();
  });

  it("offers 设为当前并开启润色 while the AI polish is off, and only 设为当前 while it is on", async () => {
    const user = userEvent.setup();
    const settings = { engines: { ...defaultEngineSettings(), refine_enabled: false } };
    const { backend, notify } = open("llm", "groq", {
      settings,
      providerKeys: [{ provider: "groq", kind: "llm" }],
    });
    const fields = await form();
    expect(fields.getByRole("button", { name: t("engines.saveAndUse") })).toBeEnabled();
    await user.click(fields.getByRole("button", { name: t("engines.setCurrentAndPolish") }));
    await waitFor(() => {
      expect(screen.queryByTestId("provider-form")).toBeNull();
    });
    expect(backend.peek().settings.engines).toMatchObject({
      llm_provider: "groq",
      refine_enabled: true,
    });
    expect(polishStatus(backend.peek()).state).toBe("ready");
    expect(notify).toHaveBeenLastCalledWith(
      t("engines.saveResult.usedAndPolish", { provider: GROQ }),
    );
    await user.click(
      within(screen.getByTestId("provider-llm-openai")).getByRole("button", { name: "OpenAI" }),
    );
    const other = await form();
    expect(other.getByRole("button", { name: t("engines.saveAndUse") })).toBeInTheDocument();
    expect(other.queryByRole("button", { name: t("engines.setCurrentAndPolish") })).toBeNull();
    backend.destroy();
  });

  it("设为当前 with the AI polish off leaves it off", async () => {
    const user = userEvent.setup();
    const settings = { engines: { ...defaultEngineSettings(), refine_enabled: false } };
    const providerKeys = [{ provider: "groq", kind: "llm" } as const];
    const first = open("llm", "groq", { settings, providerKeys });
    await user.click((await form()).getByRole("button", { name: t("engines.saveAndUse") }));
    await waitFor(() => {
      expect(first.backend.peek().settings.engines.llm_provider).toBe("groq");
    });
    expect(first.backend.peek().settings.engines.refine_enabled).toBe(false);
    first.backend.destroy();
  });

  it("a recognition form has no 设为当前并开启润色", async () => {
    const { backend } = open("asr", "groq", {
      settings: { engines: { ...defaultEngineSettings(), refine_enabled: false } },
    });
    const fields = await form();
    expect(fields.queryByRole("button", { name: t("engines.setCurrentAndPolish") })).toBeNull();
    backend.destroy();
  });

  it("says that the key the recognition uses is used here too", async () => {
    const { backend } = open("llm", "groq", {
      settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      providerKeys: [{ provider: "groq", kind: "asr" }],
    });
    const fields = await form();
    expect(fields.getByTestId("provider-key-saved")).toHaveTextContent(
      t("engines.field.keyUseSaved"),
    );
    expect(fields.getByTestId("provider-key-saved")).toHaveTextContent(
      t("engines.field.keyUseSavedHelp", { service: t("engines.service.asr") }),
    );
    backend.destroy();
  });

  it("deleting a key the other service uses asks first and names the consequence", async () => {
    const user = userEvent.setup();
    const { backend, invoke, notify, confirm } = open("llm", "groq", {
      settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      providerKeys: [{ provider: "groq", kind: "asr" }],
    });
    const fields = await form();
    await user.click(fields.getByRole("button", { name: t("engines.deleteKey") }));
    expect(written(invoke)).toEqual([]);
    const request = confirm.mock.calls[0]?.[0];
    expect(request?.title).toBe(t("engines.deleteKeyConfirm.title", { provider: GROQ }));
    expect(request?.body).toBe(
      t("engines.deleteKeyConfirm.selected", { service: t("engines.service.asr") }),
    );
    expect(request?.tone).toBe("danger");
    act(() => {
      request?.onConfirm();
    });
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(t("engines.keyDeleted", { provider: GROQ }));
    });
    expect(backend.peek().engines.asr_issue).toBe("key_missing");
    backend.destroy();
  });

  it("a key nothing else uses goes without a question, and a refusal is reported as one", async () => {
    const user = userEvent.setup();
    const { backend, notify, confirm } = open("llm", "groq", {
      providerKeys: [{ provider: "groq", kind: "llm" }],
      keyStoreFailure: MOCK_KEY_STORE_FAILURE,
    });
    const fields = await form();
    await user.click(fields.getByRole("button", { name: t("engines.deleteKey") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("密钥未删除"), "danger");
    });
    expect(confirm).not.toHaveBeenCalled();
    act(() => {
      backend.simulateKeyStoreFailure(null);
    });
    await user.click(fields.getByRole("button", { name: t("engines.deleteKey") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(t("engines.keyDeleted", { provider: GROQ }));
    });
    backend.destroy();
  });

  it("regression: a deletion without an answer in time does not say that the key is still there", async () => {
    const user = userEvent.setup();
    const { backend, notify } = open("llm", "groq", {
      providerKeys: [{ provider: "groq", kind: "llm" }],
      unanswered: "provider_key_set",
    });
    await user.click((await form()).getByRole("button", { name: t("engines.deleteKey") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(
        "删除尚未完成，可能正在等待系统钥匙串确认。请稍后查看密钥是否已删除。",
        "danger",
      );
    });
    backend.destroy();
  });

  it("a card's 设为当前 reports the switch once it is written, or why it was not", async () => {
    const user = userEvent.setup();
    const { backend, notify } = open("llm", undefined, {
      settingsFailure: MOCK_SETTINGS_FAILURE,
      providerKeys: [{ provider: "groq", kind: "llm" }],
    });
    const card = within(await screen.findByTestId("provider-llm-groq"));
    await user.click(card.getByRole("button", { name: t("engines.setCurrent") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("设置未保存"), "danger");
    });
    expect(backend.peek().settings.engines.llm_provider).toBe("builtin");
    act(() => {
      backend.simulateSettingsFailure(null);
    });
    await user.click(card.getByRole("button", { name: t("engines.setCurrent") }));
    await waitFor(() => {
      expect(notify).toHaveBeenLastCalledWith(
        t("engines.used", { provider: GROQ }),
        "neutral",
        UNDO,
      );
    });
    backend.destroy();
  });

  it("恢复默认 that cannot be written keeps the fields and says why", async () => {
    const user = userEvent.setup();
    const { backend, notify } = open("llm", "groq", {
      settings: {
        engines: { ...defaultEngineSettings(), providers: { groq: { llm_model: "mine" } } },
      },
      settingsFailure: MOCK_SETTINGS_FAILURE,
    });
    const fields = await form();
    await user.click(fields.getByRole("button", { name: t("engines.reset") }));
    expect(await screen.findByTestId("provider-problem")).toHaveTextContent("设置未保存");
    expect(fields.getByTestId("provider-model-select")).toHaveValue("mine");
    expect(notify).not.toHaveBeenCalled();
    backend.destroy();
  });

  it("Groq's 配置方法 opens the illustrated tutorial; another provider has only its guide section", async () => {
    const user = userEvent.setup();
    const { backend } = open("llm", "groq");
    const guide = vi.spyOn(backend, "guideOpen");
    await user.click((await form()).getByRole("button", { name: t("engines.setup.tutorial") }));
    expect(guide).toHaveBeenCalledWith("groq", "zh-CN");
    await user.keyboard("{Escape}");
    await user.click(
      within(screen.getByTestId("provider-llm-openai")).getByRole("button", { name: "OpenAI" }),
    );
    expect((await form()).queryByRole("button", { name: t("engines.setup.tutorial") })).toBeNull();
    backend.destroy();
  });
});

/** A page whose link picks the provider, as `/ai/provider/<id>` does. */
function Linked() {
  const [id, setId] = useState<ProviderId | undefined>(undefined);
  const state = useUiState();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setId("groq");
        }}>
        link
      </button>
      <ProviderCards
        kind="llm"
        providers={state.engines.providers.filter((p) => p.llm !== undefined)}
        label="服务商"
        {...(id === undefined ? {} : { initialOpen: id })}
        onClosed={() => {
          setId(undefined);
        }}
      />
    </>
  );
}

describe("a link to a provider's form", () => {
  it("opens the drawer on a page that is already up, and again after it was closed", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    render(
      <BackendProvider backend={backend}>
        <I18nProvider locale="zh-CN">
          <FeatureShellProvider shell={{ notify: () => undefined, confirm: () => undefined }}>
            <Linked />
          </FeatureShellProvider>
        </I18nProvider>
      </BackendProvider>,
    );
    await screen.findByTestId("provider-llm-groq");
    expect(screen.queryByTestId("provider-form")).toBeNull();
    for (let i = 0; i < 2; i += 1) {
      await user.click(screen.getByRole("button", { name: "link" }));
      expect(await screen.findByTestId("provider-llm-groq-detail")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.queryByTestId("provider-form")).toBeNull();
    }
    backend.destroy();
  });
});
