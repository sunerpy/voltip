import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockBackend, mockOptionsFromQuery, sampleUsage } from "@voltip/shared/mock";
import { flushPromises, renderApp } from "../test/render";

describe("desktop workspace pages", () => {
  // The old graph offered a mouse title but no way to inspect and hold a day
  // with the keyboard, or to cross-check it in both of today's cards.
  it("regression: selects a day on both usage charts and returns to today", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/usage",
      mock: {
        usage: sampleUsage("ok"),
        builtIn: { asr: { model: "asr", key: true }, llm: { model: "llm", key: true } },
      },
    });
    const speech = await screen.findByTestId("usage-week-asr");
    const polish = screen.getByTestId("usage-week-llm");
    const days = within(speech).getAllByRole("button");
    expect(days).toHaveLength(7);
    const past = days.at(1);
    if (!past) throw new Error("missing day");
    past.focus();
    await user.keyboard("{Enter}");
    expect(past).toHaveAttribute("aria-pressed", "true");
    expect(within(polish).getAllByRole("button")[1]).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    expect(within(speech).getAllByRole("button")[6]).toHaveAttribute("aria-pressed", "true");
    expect(within(polish).getAllByRole("button")[6]).toHaveAttribute("aria-pressed", "true");
  });

  // A full tile for each unconfigured provider pushed the backup controls
  // almost a second window below the first configured service.
  it("regression: keeps the active services in view as the full provider list opens", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/speech" });
    const list = await screen.findByRole("list", { name: "更多服务商" });
    const expand = screen.getByRole("button", { name: "查看全部" });
    const active = screen.getByTestId("provider-asr-builtin");
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
    await user.click(expand);
    expect(expand).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(6);
    expect(screen.getByTestId("provider-asr-builtin")).toBe(active);
    await user.click(expand);
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
  });

  it("regression: groups the live phone, connectivity and privacy while keeping pairing accessible", async () => {
    renderApp({ path: "/devices" });
    const live = await screen.findByTestId("live-panel");
    const connection = live.closest("section");
    expect(connection).toContainElement(screen.getByTestId("connectivity"));
    expect(connection).toContainElement(screen.getByTestId("devices-privacy"));
    expect(screen.getByTestId("pairing-panel")).toContainElement(
      screen.getByRole("button", { name: /^开始配对/ }),
    );
  });

  // The add form used to occupy space even with the fallback chain disabled.
  it("regression: opens the fallback editor without enabling a fallback or losing the list", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/speech" });
    const controls = within(await screen.findByTestId("fallback-asr"));
    const add = controls.getByRole("button", { name: "添加备用模型" });
    const before = backend.peek().settings.engines.asr_fallback;
    expect(add).toHaveAttribute("aria-expanded", "false");
    await user.click(add);
    expect(controls.getByTestId("fallback-asr-add")).toBeVisible();
    await user.click(add);
    expect(controls.getByTestId("fallback-asr-add")).not.toBeVisible();
    expect(backend.peek().settings.engines.asr_fallback).toEqual(before);
  });

  // Opening /ai with Groq active sent provider_models_refresh for OpenAI, the first
  // fallback candidate once the built-in polish was retired, before the user opened the form.
  it("regression: refreshes fallback models only when the editor opens and keeps its draft", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend(
      mockOptionsFromQuery(new URLSearchParams("refine=retired&llm=groq&keys=groq,openai")),
    );
    const invoke = vi.spyOn(backend, "invoke");
    renderApp({ path: "/ai", backend });
    const controls = within(await screen.findByTestId("fallback-llm"));
    const add = controls.getByRole("button", { name: "添加备用模型" });
    const editor = controls.getByTestId("fallback-llm-add");
    const candidate = { provider: "openai", kind: "llm" };
    expect(backend.peek().engines.llm_provider).toBe("groq");
    expect(controls.getByRole("switch", { name: "额度用完后改用备用模型" })).not.toBeChecked();
    expect(editor).not.toBeVisible();
    // Let mount effects run before checking that the closed form has not requested a list.
    await act(flushPromises);
    expect(invoke).not.toHaveBeenCalledWith("provider_models_refresh", candidate);
    await user.click(add);
    expect(editor).toBeVisible();
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("provider_models_refresh", candidate);
    });
    await user.selectOptions(within(editor).getByTestId("fallback-llm-model"), "其他模型…");
    await user.type(within(editor).getByRole("textbox", { name: "模型 ID" }), "custom-model");
    invoke.mockClear();
    await user.click(add);
    expect(editor).not.toBeVisible();
    expect(invoke).not.toHaveBeenCalledWith("provider_models_refresh", candidate);
    await user.click(add);
    expect(within(editor).getByRole("textbox", { name: "模型 ID" })).toHaveValue("custom-model");
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("provider_models_refresh", candidate);
    });
  });
});
