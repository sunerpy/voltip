import { defaultEngineSettings, zhT } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackendProvider } from "../../backend/BackendProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { OutputLanguage } from "./OutputLanguage";

const t = zhT.t;

function renderRow(backend: MockBackend, locale: "zh-CN" | "en" = "zh-CN") {
  return render(
    <BackendProvider backend={backend}>
      <I18nProvider locale={locale}>
        <OutputLanguage size="sm" />
      </I18nProvider>
    </BackendProvider>,
  );
}

describe("OutputLanguage (docs/dictation.md §21.7)", () => {
  it("writes the chosen language with the rest of the block, removes it for 跟随原文, and sends nothing for the one in use", async () => {
    const user = userEvent.setup();
    const backend = new MockBackend();
    const { unmount } = renderRow(backend);
    const select = await screen.findByLabelText(t("engines.outputLanguage.label"));
    expect(select).toHaveValue("");
    expect(select).toHaveAttribute("data-endonyms", "");
    expect(within(select).getAllByRole("option")).toHaveLength(8);
    await user.selectOptions(select, "ja");
    await waitFor(async () => {
      expect((await backend.getState()).settings.engines).toEqual({
        ...defaultEngineSettings(),
        output_language: "ja",
      });
    });
    const invoke = vi.spyOn(backend, "invoke");
    await user.selectOptions(screen.getByLabelText(t("engines.outputLanguage.label")), "ja");
    expect(invoke).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText(t("engines.outputLanguage.label")), "");
    await waitFor(async () => {
      expect((await backend.getState()).settings.engines).toEqual(defaultEngineSettings());
    });
    unmount();
  });

  it("says that nothing is translated while the polish is off", async () => {
    const backend = new MockBackend({
      settings: {
        engines: { ...defaultEngineSettings(), refine_enabled: false, output_language: "en" },
      },
    });
    const { unmount } = renderRow(backend, "en");
    const row = await screen.findByTestId("output-language");
    expect(within(row).getByLabelText("Output language")).toHaveValue("en");
    expect(row).toHaveTextContent(
      "AI polish is off: only scenes that turn it on translate into the output language.",
    );
    unmount();
  });
});
