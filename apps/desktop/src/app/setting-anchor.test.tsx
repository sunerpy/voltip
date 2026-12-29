// A link to one setting (`?focus=<anchor>`, docs/frontend.md §4): the row is waited for, shown once
// and forgotten, so that the same link works again.
import { MockBackend } from "@voltip/shared/mock";
import { BackendProvider } from "@voltip/ui";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { SHOWN_MS, showSetting, useSettingAnchor } from "./setting-anchor";

function Page({ anchor, onShown, rows }: { anchor?: string; onShown: () => void; rows: string[] }) {
  useSettingAnchor(anchor, onShown);
  return (
    <>
      <div inert>
        <div data-setting="theme" data-testid="beneath">
          <button type="button">主题（下层）</button>
        </div>
      </div>
      {rows.map((row) => (
        <details key={row}>
          <summary>更多选项</summary>
          <div data-setting={row} data-testid={row}>
            {row === "version" ? (
              <span>0.3.3</span>
            ) : (
              <>
                <button type="button" disabled>
                  还原
                </button>
                <button type="button">{row}</button>
              </>
            )}
          </div>
        </details>
      ))}
    </>
  );
}

/** A core whose state arrives when the test says so. */
function slowCore() {
  const backend = new MockBackend();
  const state = backend.getState();
  let release: () => void = () => undefined;
  vi.spyOn(backend, "getState").mockReturnValue(
    new Promise((resolve) => {
      release = () => {
        void state.then(resolve);
      };
    }),
  );
  return {
    backend,
    release: () =>
      act(async () => {
        release();
        await Promise.resolve();
      }),
  };
}

describe("useSettingAnchor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the core's state and for the row, unfolds it, focuses what can be changed and tints it for a moment", async () => {
    const onShown = vi.fn();
    const { backend, release } = slowCore();
    const page = (rows: string[]) => (
      <BackendProvider backend={backend}>
        <Page anchor="theme" onShown={onShown} rows={rows} />
      </BackendProvider>
    );
    const { rerender } = render(page(["theme"]));
    // Which rows there are, and which can be changed, is the core's to say.
    expect(onShown).not.toHaveBeenCalled();
    rerender(page([]));
    await release();
    expect(onShown).not.toHaveBeenCalled();
    rerender(page(["theme"]));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onShown).toHaveBeenCalledTimes(1);
    const row = screen.getByTestId("theme");
    expect(row.closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "theme" })).toHaveFocus();
    expect(row).toHaveAttribute("data-setting-shown");
    // Never the row of the same name on the page under a dialog.
    expect(screen.getByTestId("beneath")).not.toHaveAttribute("data-setting-shown");
    act(() => {
      vi.advanceTimersByTime(SHOWN_MS);
    });
    expect(row).not.toHaveAttribute("data-setting-shown");
  });

  it("puts the focus on a row that has nothing to change", async () => {
    const { backend, release } = slowCore();
    render(
      <BackendProvider backend={backend}>
        <Page anchor="version" onShown={vi.fn()} rows={["version"]} />
      </BackendProvider>,
    );
    await release();
    expect(screen.getByTestId("version")).toHaveFocus();
  });

  it("gives up on a row that does not come, and on a name no row can have", async () => {
    const onShown = vi.fn();
    const { backend, release } = slowCore();
    const page = (anchor: string) => (
      <BackendProvider backend={backend}>
        <Page anchor={anchor} onShown={onShown} rows={["theme"]} />
      </BackendProvider>
    );
    const { rerender } = render(page("gone"));
    await release();
    expect(onShown).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(onShown).toHaveBeenCalledTimes(1);
    rerender(page('"],body'));
    expect(onShown).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-setting-shown]")).toBeNull();
  });
});

// On the model pages, Enter after a search hit reopened settings or opened
// the add form: both new section headers put a shortcut before the main control.
it.each([
  ["speech", "asr"],
  ["ai", "llm"],
] as const)(
  "regression: /%s provider links focus the first provider and Enter opens it",
  async (page, kind) => {
    const user = userEvent.setup();
    renderApp({ path: `/${page}?focus=providers` });
    const provider = await screen.findByTestId(`provider-${kind}-builtin`);
    await waitFor(() => {
      expect(within(provider).getByRole("button", { name: "内置服务" })).toHaveFocus();
    });
    await user.keyboard("{Enter}");
    expect(await screen.findByTestId(`provider-${kind}-builtin-detail`)).toBeInTheDocument();
  },
);

it.each(["speech", "ai"])(
  "regression: /%s fallback links focus the primary switch",
  async (page) => {
    const user = userEvent.setup();
    renderApp({ path: `/${page}?focus=fallback` });
    const main = await screen.findByRole("switch", { name: "额度用完后改用备用模型" });
    await waitFor(() => {
      expect(main).toHaveFocus();
    });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(main).toBeChecked();
    });
    expect(screen.getByRole("button", { name: "添加备用模型" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  },
);

// 760 × 480 settings window, 2026-12-27: centring the 1572 px list put its focused
// button at y=-270, above the panel's top edge at y=56. Short rows still centre.
it.each([
  [1572, "start"],
  [64, "center"],
] as const)(
  "regression: positions a %i px setting with its first control in view",
  (height, block) => {
    vi.useFakeTimers();
    try {
      render(
        <div role="tabpanel">
          <details data-testid="scenes">
            <summary>场景</summary>
            <button type="button">修改</button>
          </details>
        </div>,
      );
      const panel = screen.getByRole("tabpanel");
      const row = screen.getByTestId("scenes");
      const control = screen.getByText("修改");
      Object.defineProperty(panel, "clientHeight", { value: 424 });
      Object.defineProperty(row, "offsetHeight", {
        get: () => (row.hasAttribute("open") ? height : 64),
      });
      const show = vi.fn();
      row.scrollIntoView = show;
      showSetting(row);
      expect(row).toHaveAttribute("open");
      expect(show).toHaveBeenCalledWith({ block });
      expect(control).toHaveFocus();
      vi.runOnlyPendingTimers();
    } finally {
      vi.useRealTimers();
    }
  },
);
