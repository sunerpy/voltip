import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackendProvider, I18nProvider } from "@voltip/ui";
import { MockBackend } from "../test/mock";
import { renderApp } from "../test/render";
import { PageBoundary } from "./PageBoundary";

vi.mock("../pages/Devices", () => ({
  Devices: () => {
    throw new Error("broken page");
  },
}));

describe("PageBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("regression: a page that cannot be drawn says so and leaves the sidebar working", async () => {
    // One render error left the whole window with its background colour and nothing to press.
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/devices" });
    const broken = await screen.findByRole("alert");
    expect(broken).toHaveTextContent("界面出现问题");
    expect(within(broken).getByRole("button", { name: "重新加载" })).toBeEnabled();
    // The webview keeps no log, so the place and what was thrown go to the shell's.
    expect(backend.pageErrors).toHaveLength(1);
    expect(backend.pageErrors[0]).toMatch(/^\/devices: Error: broken page\b/);
    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "词典" }));
    expect(await screen.findByTestId("page-dictionary")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the log gets the page that failed, not what was searched for on it", () => {
    const backend = new MockBackend();
    const Page = () => {
      throw new Error("bad state");
    };
    render(
      <BackendProvider backend={backend}>
        <I18nProvider locale="en">
          <PageBoundary at="/history?q=%E5%BC%A0%E4%B8%89">
            <Page />
          </PageBoundary>
        </I18nProvider>
      </BackendProvider>,
    );
    expect(backend.pageErrors).toHaveLength(1);
    expect(backend.pageErrors[0]).toMatch(/^\/history: Error: bad state/);
    expect(backend.pageErrors[0]).not.toContain(window.location.origin);
  });

  it("opens the feedback over the page that failed", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/devices" });
    await user.click(await screen.findByRole("button", { name: "发送反馈" }));
    expect(await screen.findByRole("dialog", { name: "反馈" })).toBeInTheDocument();
    expect(screen.getByTestId("page-background")).toHaveTextContent("界面出现问题");
  });

  it("loads the interface again, and draws its content once there is nothing wrong", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const Page = ({ broken }: { broken: boolean }) => {
      if (broken) throw new Error("bad state");
      return <p>drawn</p>;
    };
    const backend = new MockBackend();
    const at = (place: string, broken: boolean) => (
      <BackendProvider backend={backend}>
        <I18nProvider locale="en">
          <PageBoundary at={place} onReload={reload}>
            <Page broken={broken} />
          </PageBoundary>
        </I18nProvider>
      </BackendProvider>
    );
    const { rerender } = render(at("/a", true));
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    // Without a way to the feedback, only the reload is offered.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledOnce();
    rerender(at("/b", false));
    expect(screen.getByText("drawn")).toBeInTheDocument();
  });
});
