// The new-features dialog (docs/dictation.md §40): its pages, its rail, its keys and its footer.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type WhatsNewBlock, forPlatform, zhT } from "@voltip/shared";
import { I18nProvider } from "@voltip/ui";
import { SAMPLE_WHATS_NEW, sampleContent } from "../../test/whats-new";
import { WhatsNewContentProvider } from "./content";
import {
  WhatsNewDialog,
  type WhatsNewDialogProps,
  whatsNewPages,
  whatsNewTitle,
} from "./WhatsNewDialog";

const t = zhT.t;
/** The sample's lists as a Linux computer has them. */
const LINUX = SAMPLE_WHATS_NEW.flatMap((block) => forPlatform(block, "linux") ?? []);

function open(props: Partial<WhatsNewDialogProps> & { blocks?: readonly WhatsNewBlock<string>[] }) {
  const handlers = {
    onClose: vi.fn(),
    onGoTo: vi.fn(),
    onFullNotes: vi.fn(),
  };
  const blocks = props.blocks ?? LINUX;
  render(
    <I18nProvider locale="zh-CN">
      <WhatsNewContentProvider value={sampleContent()}>
        <WhatsNewDialog open title="新" {...handlers} {...props} blocks={blocks} />
      </WhatsNewContentProvider>
    </I18nProvider>,
  );
  return handlers;
}

const dialog = () => screen.getByRole("dialog");
const item = () => screen.getByTestId("whats-new-item");
const pageNumber = () => screen.getByTestId("whats-new-page").textContent;
const next = () => screen.getByTestId("whats-new-next");

describe("the new-features dialog", () => {
  it("has a page for each new feature, newest version first, and the fixes last", () => {
    expect(whatsNewPages(LINUX).map((p) => (p.kind === "feature" ? p.entry.id : p.kind))).toEqual([
      "rail",
      "setting",
      "older",
      "fixes",
    ]);
    // Fix-only versions have no feature pages.
    expect(whatsNewPages([SAMPLE_WHATS_NEW[2] ?? { version: "", entries: [] }])).toEqual([
      { kind: "fixes", version: "0.4.1" },
    ]);
    expect(whatsNewPages([])).toEqual([]);
  });

  it("goes through them with its buttons, the focus on 下一个 and then 完成", async () => {
    const user = userEvent.setup();
    const { onClose } = open({});
    expect(next()).toHaveFocus();
    expect(next()).toHaveTextContent(t("whatsNew.next"));
    expect(pageNumber()).toBe("1 / 4");
    expect(item()).toHaveAttribute("data-item", "rail");
    expect(screen.getByRole("button", { name: t("whatsNew.previous") })).toBeDisabled();
    await user.click(next());
    expect(item()).toHaveAttribute("data-item", "setting");
    await user.click(next());
    await user.click(next());
    expect(pageNumber()).toBe("4 / 4");
    expect(screen.getByTestId("whats-new-fixes")).toHaveTextContent("标题 fixed");
    expect(next()).toHaveTextContent(t("whatsNew.done"));
    await user.click(screen.getByRole("button", { name: t("whatsNew.previous") }));
    expect(item()).toHaveAttribute("data-item", "older");
    await user.click(next());
    await user.click(next());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("turns its pages with ← and →, never past either end", async () => {
    const user = userEvent.setup();
    open({});
    await user.keyboard("{ArrowLeft}");
    expect(pageNumber()).toBe("1 / 4");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(item()).toHaveAttribute("data-item", "older");
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(pageNumber()).toBe("4 / 4");
    await user.keyboard("{ArrowLeft}");
    expect(pageNumber()).toBe("3 / 4");
    // A key with a modifier is someone else's.
    await user.keyboard("{Control>}{ArrowLeft}{/Control}");
    expect(pageNumber()).toBe("3 / 4");
  });

  it("lists the items by version in its rail, and opens the one pressed", async () => {
    const user = userEvent.setup();
    open({ earlier: true });
    const rail = screen.getByRole("navigation", { name: t("shell.prompts.contents") });
    expect(within(rail).getByText("版本 0.4.3")).toBeInTheDocument();
    expect(within(rail).getByText("版本 0.4.2")).toBeInTheDocument();
    expect(
      within(rail)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["标题 rail", "标题 setting", "标题 older", t("whatsNew.fixesHeading")]);
    expect(within(rail).getByRole("button", { name: "标题 rail" })).toHaveAttribute(
      "aria-current",
      "step",
    );
    await user.click(within(rail).getByRole("button", { name: t("whatsNew.fixesHeading") }));
    expect(pageNumber()).toBe("4 / 4");
    // The fixes of several versions under their headings.
    const fixes = screen.getByTestId("whats-new-fixes");
    expect(within(fixes).getByText("版本 0.4.2")).toBeInTheDocument();
    expect(fixes).toHaveTextContent("标题 olderFix");
    expect(fixes).toHaveTextContent("说明 olderFix");
    expect(screen.getByTestId("whats-new-earlier")).toHaveTextContent(t("whatsNew.earlier"));
  });

  it("shows an item's screenshot, its sentence, and the way to it", async () => {
    const user = userEvent.setup();
    const { onGoTo } = open({});
    expect(within(item()).getByRole("presentation")).toHaveAttribute("src", "/whats-new/rail.webp");
    expect(item()).toHaveTextContent("标题 rail");
    expect(item()).toHaveTextContent("说明 rail");
    expect(item()).toHaveTextContent("版本 0.4.3");
    await user.click(screen.getByTestId("whats-new-go"));
    expect(onGoTo).toHaveBeenCalledWith({ page: "history" });
    await user.click(next());
    // No screenshot: a plain tile in its place.
    expect(within(item()).queryByRole("presentation")).toBeNull();
    await user.click(screen.getByTestId("whats-new-go"));
    expect(onGoTo).toHaveBeenLastCalledWith({ setting: "auto_update" });
    await user.click(next());
    expect(screen.queryByTestId("whats-new-go")).toBeNull();
  });

  it("opens the release page of the version on screen, and says where it is found again only when it came by itself", async () => {
    const user = userEvent.setup();
    const { onFullNotes } = open({ automatic: true });
    expect(screen.getByTestId("whats-new-later")).toHaveTextContent(t("whatsNew.laterHint"));
    await user.click(screen.getByRole("button", { name: t("whatsNew.fullNotes") }));
    expect(onFullNotes).toHaveBeenLastCalledWith("0.4.3");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    await user.click(screen.getByRole("button", { name: t("whatsNew.fullNotes") }));
    expect(onFullNotes).toHaveBeenLastCalledWith("0.4.2");
    // The fixes page: the newest version with fixes.
    await user.keyboard("{ArrowRight}");
    await user.click(screen.getByRole("button", { name: t("whatsNew.fullNotes") }));
    expect(onFullNotes).toHaveBeenLastCalledWith("0.4.3");
  });

  it("does not say where it is found again when opened from there", () => {
    open({});
    expect(screen.queryByTestId("whats-new-later")).toBeNull();
  });

  it("is one small page for versions with fixes alone", async () => {
    const user = userEvent.setup();
    const fixesOnly = SAMPLE_WHATS_NEW.slice(2);
    const { onClose, onFullNotes } = open({ blocks: fixesOnly, automatic: true });
    const done = screen.getByRole("button", { name: t("whatsNew.done") });
    expect(done).toHaveFocus();
    expect(screen.getByTestId("whats-new")).toHaveAttribute("data-compact");
    expect(screen.queryByTestId("whats-new-rail")).toBeNull();
    expect(screen.queryByTestId("whats-new-page")).toBeNull();
    expect(screen.getByTestId("whats-new-fixes")).toHaveTextContent("标题 onlyFix");
    // One version: no heading of its own.
    expect(screen.queryByText("版本 0.4.1")).toBeNull();
    expect(screen.getByTestId("whats-new-later")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: t("whatsNew.fullNotes") }));
    expect(onFullNotes).toHaveBeenCalledWith("0.4.1");
    await user.click(done);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says so when there is nothing to show", async () => {
    const user = userEvent.setup();
    const { onClose } = open({ blocks: [] });
    expect(screen.getByTestId("whats-new-empty")).toHaveTextContent(t("whatsNew.empty"));
    expect(screen.queryByRole("button", { name: t("whatsNew.fullNotes") })).toBeNull();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is closed with Esc", async () => {
    const user = userEvent.setup();
    const { onClose } = open({});
    expect(dialog()).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is titled by what it shows", () => {
    const [newest, older, fixes] = SAMPLE_WHATS_NEW;
    if (newest === undefined || older === undefined || fixes === undefined)
      throw new Error("sample");
    expect(whatsNewTitle([newest], { automatic: false }, t)).toBe(t("whatsNew.title.recent"));
    expect(whatsNewTitle([], { automatic: true }, t)).toBe(t("whatsNew.title.recent"));
    expect(whatsNewTitle([newest], { automatic: true, since: "0.4.2" }, t)).toBe(
      "Voltip 0.4.3 新功能",
    );
    expect(whatsNewTitle([newest, older], { automatic: true, since: "0.4.0" }, t)).toBe(
      "自 0.4.0 以来的更新",
    );
    expect(whatsNewTitle([fixes], { automatic: true, since: "0.4.0" }, t)).toBe(
      "Voltip 0.4.1 问题修复",
    );
  });
});
