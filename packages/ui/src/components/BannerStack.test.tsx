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

const titles = () =>
  screen.queryAllByRole("button", { expanded: true }).map((button) => button.textContent);

describe("BannerStack", () => {
  it("opens one notice at a time, the first to begin with", async () => {
    const user = userEvent.setup();
    render(<BannerStack>{["权限", "用量", "备份"].map((name) => notice(name))}</BannerStack>);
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
