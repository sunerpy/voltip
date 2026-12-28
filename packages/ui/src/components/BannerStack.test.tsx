import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Banner } from "./Banner";
import { BannerStack } from "./BannerStack";
import { Button } from "./Button";

function notice(name: string, onDismiss?: () => void) {
  return (
    <Banner key={name} title={name} onDismiss={onDismiss} actions={<Button>处理{name}</Button>}>
      {name}的说明
    </Banner>
  );
}

/** The notices that are open among folded ones. */
const titles = () =>
  screen
    .queryAllByRole("button", { expanded: true })
    .filter((button) => button.closest("[data-tone]") !== null)
    .map((button) => button.textContent);

describe("BannerStack", () => {
  it("shows the first notice alone, and the others behind one line that names how many wait", async () => {
    const user = userEvent.setup();
    render(<BannerStack>{["权限", "用量", "备份"].map((name) => notice(name))}</BannerStack>);
    // The first one stands there whole, with nothing to fold.
    expect(screen.getByText("权限的说明")).toBeVisible();
    expect(screen.getByRole("button", { name: "处理权限" })).toBeVisible();
    expect(titles()).toEqual([]);
    expect(screen.queryByRole("button", { name: "用量" })).toBeNull();
    expect(screen.queryByText("备份")).not.toBeVisible();
    const more = screen.getByRole("button", { name: "还有 2 条提示" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(screen.getByRole("button", { name: "用量" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "备份" }));
    expect(screen.getByText("备份的说明")).toBeVisible();
    // Together again: the first one, whole.
    await user.click(screen.getByRole("button", { name: "收起提示" }));
    expect(screen.getByText("权限的说明")).toBeVisible();
    expect(screen.queryByText("备份")).not.toBeVisible();
  });

  it("opens one notice at a time, the first to begin with", async () => {
    const user = userEvent.setup();
    render(<BannerStack>{["权限", "用量", "备份"].map((name) => notice(name))}</BannerStack>);
    await user.click(screen.getByRole("button", { name: "还有 2 条提示" }));
    expect(titles()).toEqual(["权限"]);
    expect(screen.getByText("权限的说明")).toBeInTheDocument();
    expect(screen.queryByText("用量的说明")).toBeNull();
    expect(screen.queryByRole("button", { name: "处理用量" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "用量" }));
    expect(titles()).toEqual(["用量"]);
    expect(screen.queryByText("权限的说明")).toBeNull();
    expect(screen.getByRole("button", { name: "处理用量" })).toBeInTheDocument();
    // Pressed again it folds, and none is open.
    await user.click(screen.getByRole("button", { name: "用量" }));
    expect(titles()).toEqual([]);
    expect(screen.getByRole("button", { name: "权限" })).toBeInTheDocument();
  });

  it("a notice that comes above the others opens; one by itself has nothing to fold; none leaves no box", async () => {
    const user = userEvent.setup();
    function Page() {
      const [names, setNames] = useState(["用量", "备份"]);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setNames(["权限", ...names]);
            }}>
            出现
          </button>
          <div data-testid="stack">
            <BannerStack>
              {names.map((name) =>
                notice(name, () => {
                  setNames(names.filter((n) => n !== name));
                }),
              )}
            </BannerStack>
          </div>
        </>
      );
    }
    render(<Page />);
    await user.click(screen.getByRole("button", { name: "还有 1 条提示" }));
    await user.click(screen.getByRole("button", { name: "备份" }));
    expect(titles()).toEqual(["备份"]);
    await user.click(screen.getByRole("button", { name: "出现" }));
    expect(titles()).toEqual(["权限"]);
    const stack = within(screen.getByTestId("stack"));
    const [close] = stack.getAllByRole("button", { name: "关闭" });
    await user.click(close as HTMLElement);
    expect(titles()).toEqual(["用量"]);
    await user.click(stack.getAllByRole("button", { name: "关闭" })[0] as HTMLElement);
    expect(stack.getByText("备份的说明")).toBeInTheDocument();
    expect(titles()).toEqual([]);
    expect(stack.queryByRole("button", { name: "备份" })).toBeNull();
    await user.click(stack.getByRole("button", { name: "关闭" }));
    expect(screen.getByTestId("stack").firstElementChild).toBeEmptyDOMElement();
  });
});
