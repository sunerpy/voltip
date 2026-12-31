// 设置 › 关于与更新's rows for the prompts (docs/dictation.md §40): the last versions' new features, the
// project's page for a Star and the official account's code, whenever the user wants them. What
// they open counts as no automatic prompt.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zhT } from "@voltip/shared";
import { mockPrompts } from "@voltip/shared/mock";
import type { SettingsWindowHost } from "../../app/settings-window";
import { PROJECT_REPOSITORY } from "../../app/project-links";
import { MockBackend } from "../../test/mock";
import { renderApp } from "../../test/render";
import { sampleContent, withWhatsNew } from "../../test/whats-new";

const t = zhT.t;

/** The core, on a computer whose 设置 is a dialog of the main window unless `own` asks for a window
 *  of its own. */
function core(due: ("whats_new" | "star" | "wechat")[] = [], answered: "star"[] = [], own = false) {
  const backend = new MockBackend({
    settingsWindow: own,
    prompts: mockPrompts(due, { answered }),
  });
  const invoke = vi.spyOn(backend, "invoke");
  const shown = () => invoke.mock.calls.filter(([name]) => name === "prompt_shown");
  return { backend, shown };
}

describe("设置 › 关于与更新 and the prompts", () => {
  it("新功能介绍 opens the last versions' lists over the page, and writes nothing", async () => {
    const user = userEvent.setup();
    const { backend, shown } = core();
    renderApp({ path: "/settings/about", backend, wrapper: withWhatsNew() });
    await user.click(await screen.findByTestId("about-whats-new"));
    const dialog = await screen.findByRole("dialog", { name: t("whatsNew.title.recent") });
    expect(screen.queryByTestId("about-pane")).toBeNull();
    expect(within(dialog).getByTestId("whats-new-rail")).toHaveTextContent("标题 rail");
    expect(within(dialog).queryByTestId("whats-new-later")).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByTestId("page-home")).toBeInTheDocument();
    expect(shown()).toEqual([]);
  });

  it("its lists lead where an item names", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/whats-new", wrapper: withWhatsNew() });
    await screen.findByRole("dialog", { name: t("whatsNew.title.recent") });
    await user.click(screen.getByTestId("whats-new-next"));
    await user.click(screen.getByTestId("whats-new-go"));
    expect(await screen.findByTestId("about-pane")).toBeInTheDocument();
  });

  it("with nothing bundled, says there is nothing to show", async () => {
    // Lists of their own: the bundle has items to introduce.
    renderApp({ path: "/whats-new", wrapper: withWhatsNew(sampleContent([])) });
    expect(await screen.findByTestId("whats-new-empty")).toHaveTextContent(t("whatsNew.empty"));
  });

  it("shows this computer's items of the bundled lists, with their screenshots", async () => {
    renderApp({ path: "/whats-new" });
    const item = await screen.findByTestId("whats-new-item");
    expect(item).toHaveAttribute("data-item", "whatsNew");
    expect(
      within(item).getByRole("heading", { name: t("whatsNew.entries.whatsNew.title") }),
    ).toBeInTheDocument();
    expect(item.querySelector("img")?.getAttribute("src")).toMatch(/whats-new-zh\.webp$/);
    const rail = screen.getByTestId("whats-new-rail");
    expect(within(rail).queryByText(t("whatsNew.entries.phoneWhatsNew.title"))).not.toBeNull();
  });

  it("from 设置's own window, hands 新功能介绍 over to the main window and closes", async () => {
    const user = userEvent.setup();
    const { backend } = core([], [], true);
    const close = vi.fn();
    const host: SettingsWindowHost = { close, onSection: () => Promise.resolve(() => undefined) };
    renderApp({ path: "/settings-window/about", backend, settingsWindowHost: host });
    await user.click(await screen.findByTestId("about-whats-new"));
    expect(backend.mainNavigations).toEqual(["/whats-new"]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("显示二维码 shows the account's code without asking anything, and counts for nothing", async () => {
    const user = userEvent.setup();
    const { backend, shown } = core(["wechat"]);
    // The account's card is there in an English interface too.
    renderApp({ path: "/settings/about", backend, systemLanguage: "en-US" });
    await user.click(await screen.findByTestId("about-wechat"));
    const card = await screen.findByRole("dialog", { name: "Follow FirLab on WeChat" });
    expect(within(card).getByTestId("wechat-card")).toHaveAttribute("data-mode", "about");
    expect(
      within(card).getByRole("img", { name: "QR code of the Official Account FirLab" }),
    ).toBeInTheDocument();
    expect(within(card).queryByRole("button")).toBeNull();
    expect(card).toHaveTextContent("Close");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Follow FirLab on WeChat" })).toBeNull();
    expect(screen.getByTestId("about-pane")).toBeInTheDocument();
    expect(shown()).toEqual([]);
    expect(backend.peek().prompts).toMatchObject({ wechat: true, wechat_followed: false });
  });

  it("GitHub Star opens the project's page and thanks the user once the browser has it", async () => {
    const user = userEvent.setup();
    const { backend, shown } = core(["star"]);
    renderApp({ path: "/settings/about", backend });
    await screen.findByTestId("about-pane");
    expect(screen.queryByTestId("about-star-thanks")).toBeNull();
    await user.click(screen.getByTestId("about-star"));
    expect(backend.linksOpened).toEqual(["source"]);
    expect(await screen.findByTestId("about-star-thanks")).toHaveTextContent(
      t("prompts.about.starThanks"),
    );
    expect(backend.peek().prompts?.star_opened).toBe(true);
    expect(shown()).toEqual([]);
  });

  it("GitHub Star offers the link when the browser does not open, and marks nothing", async () => {
    const user = userEvent.setup();
    const { backend } = core();
    vi.spyOn(backend, "projectLinkOpen").mockRejectedValue(new Error("no browser"));
    renderApp({ path: "/settings/about", backend });
    await user.click(await screen.findByTestId("about-star"));
    expect(await screen.findByText(t("shell.prompts.openFailed"))).toBeInTheDocument();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(screen.getByRole("button", { name: t("shell.prompts.copyLink") }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(PROJECT_REPOSITORY);
    });
    expect(backend.peek().prompts?.star_opened).toBe(false);
  });

  it("thanks a user who opened the page before", async () => {
    const { backend } = core([], ["star"]);
    renderApp({ path: "/settings/about", backend });
    expect(await screen.findByTestId("about-star-thanks")).toBeInTheDocument();
  });
});
