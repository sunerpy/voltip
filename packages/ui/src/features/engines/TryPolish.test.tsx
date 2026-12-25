import { defaultEngineSettings, zhT } from "@voltip/shared";
import { MockBackend, type MockBackendOptions } from "@voltip/shared/mock";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackendProvider, useBackend } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { TryPolish } from "./TryPolish";

const t = zhT.t;
const GROQ: MockBackendOptions = {
  builtinRefine: false,
  settings: { engines: { ...defaultEngineSettings(), llm_provider: "groq" } },
  providerKeys: [{ provider: "groq", kind: "llm" }],
};

function Loaded() {
  return useBackend().state === undefined ? null : <span data-testid="loaded" />;
}

async function show(options: MockBackendOptions) {
  const backend = new MockBackend(options);
  render(
    <BackendProvider backend={backend}>
      <I18nProvider locale="zh-CN">
        <Loaded />
        <TryPolish />
      </I18nProvider>
    </BackendProvider>,
  );
  await screen.findByTestId("loaded");
  return backend;
}

describe("试润色 (docs/dictation.md §3.19)", () => {
  it("runs the fixed sentence through the preset in use, shows both texts and says whose quota it takes", async () => {
    const user = userEvent.setup();
    const backend = await show(GROQ);
    const invoke = vi.spyOn(backend, "invoke");
    const block = screen.getByTestId("try-polish");
    expect(block).toHaveTextContent(
      t("engines.tryPolish.help", { provider: t("engines.provider.groq") }),
    );
    expect(invoke).not.toHaveBeenCalledWith("presets_try", expect.anything());
    await user.click(screen.getByRole("button", { name: t("engines.tryPolish.run") }));
    expect(screen.getByRole("button", { name: t("engines.tryPolish.running") })).toBeDisabled();
    const sample = t("engines.tryPolish.sample");
    expect(invoke.mock.calls.filter(([name]) => name === "presets_try")).toEqual([
      [
        "presets_try",
        expect.objectContaining({
          preset: defaultEngineSettings().refine_preset,
          prompt: null,
          text: sample,
        }),
      ],
    ]);
    const result = await screen.findByTestId("try-polish-result");
    expect(result).toHaveTextContent(t("engines.tryPolish.before"));
    expect(result).toHaveTextContent(sample);
    expect(result.querySelectorAll("dd")).toHaveLength(2);
    // Another service starts over.
    await act(async () => {
      await backend.invoke("settings_set_engines", {
        engines: {
          ...backend.peek().settings.engines,
          providers: { groq: { llm_model: "other" } },
        },
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("try-polish-result")).toBeNull();
    });
    backend.destroy();
  });

  it("shows why a trial failed", async () => {
    const user = userEvent.setup();
    const backend = await show(GROQ);
    vi.spyOn(backend, "invoke").mockRejectedValueOnce(new Error("额度已用完"));
    await user.click(screen.getByRole("button", { name: t("engines.tryPolish.run") }));
    expect(await screen.findByTestId("try-polish-error")).toHaveTextContent(
      t("engines.tryPolish.failed", { reason: "额度已用完" }),
    );
    backend.destroy();
  });

  it("a service on this computer takes no quota", async () => {
    const backend = await show({
      settings: {
        engines: {
          ...defaultEngineSettings(),
          llm_provider: "ollama",
          providers: { ollama: { llm_model: "qwen3" } },
        },
      },
    });
    expect(screen.getByTestId("try-polish")).toHaveTextContent(t("engines.tryPolish.helpLocal"));
    backend.destroy();
  });

  it("is not offered for the built-in service or one that is not ready", async () => {
    const builtin = await show({});
    expect(screen.queryByTestId("try-polish")).toBeNull();
    act(() => {
      builtin.setBuiltinRefine(false);
    });
    expect(screen.queryByTestId("try-polish")).toBeNull();
    builtin.destroy();
  });
});
