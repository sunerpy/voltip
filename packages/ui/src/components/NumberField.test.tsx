import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { NumberField } from "./NumberField";

/** The field over a number the test owns, the way a settings row is over the core's settings: a
 *  commit lands in `value` only when `answer` says so (a core that does not answer, or not yet). */
function Harness({
  initial = 2.5,
  answer = true,
  disabled,
  onCommit,
}: {
  initial?: number;
  answer?: boolean;
  disabled?: boolean;
  onCommit?: (n: number) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <NumberField
        label="时长"
        value={value}
        min={0.3}
        max={10}
        step={0.1}
        unit="秒"
        decreaseLabel="减少 0.1 秒"
        increaseLabel="增加 0.1 秒"
        disabled={disabled}
        data-testid="field"
        onCommit={(n) => {
          onCommit?.(n);
          if (answer) setValue(n);
        }}
      />
      <button type="button">别处</button>
    </>
  );
}

const minus = () => screen.getByRole("button", { name: "减少 0.1 秒" });
const plus = () => screen.getByRole("button", { name: "增加 0.1 秒" });
const field = () => screen.getByRole("spinbutton", { name: "时长" });

describe("NumberField", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the number with its unit as a spin button, and − / + change it by its step", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<(n: number) => void>();
    render(<Harness onCommit={onCommit} />);
    expect(field()).toHaveValue("2.5");
    expect(field()).toHaveAttribute("aria-valuenow", "2.5");
    expect(field()).toHaveAttribute("aria-valuemin", "0.3");
    expect(field()).toHaveAttribute("aria-valuemax", "10");
    expect(field()).toHaveAttribute("aria-valuetext", "2.5 秒");
    expect(field()).toHaveAttribute("data-testid", "field");
    expect(screen.getByText("秒")).toBeInTheDocument();
    await user.click(plus());
    expect(field()).toHaveValue("2.6");
    await user.click(minus());
    await user.click(minus());
    expect(field()).toHaveValue("2.4");
    // 2.5 + 0.1 is 2.6000000000000001 in floating point: the field rounds to its step.
    expect(onCommit.mock.calls.map(([n]) => n)).toEqual([2.6, 2.5, 2.4]);
  });

  /** Review of 2026-12-03: at an end the button was `disabled` while it had the focus, and the
   *  focus fell to the page, so the next Tab started from the top of the window. The button at an
   *  end is marked unavailable (`aria-disabled`), does nothing, and keeps the focus. */
  it("regression: stops at its ends and keeps the keyboard on the button there", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<(n: number) => void>();
    const { unmount } = render(<Harness initial={0.4} onCommit={onCommit} />);
    minus().focus();
    await user.keyboard("{Enter}");
    expect(field()).toHaveValue("0.3");
    expect(minus()).toHaveFocus();
    expect(minus()).toHaveAttribute("aria-disabled", "true");
    expect(minus()).toBeEnabled();
    await user.keyboard("{Enter}");
    expect(field()).toHaveValue("0.3");
    expect(plus()).not.toHaveAttribute("aria-disabled");
    unmount();
    render(<Harness initial={9.95} onCommit={onCommit} />);
    // A number off the grid (a settings file edited by hand) steps onto it.
    await user.click(plus());
    expect(field()).toHaveValue("10");
    expect(plus()).toHaveFocus();
    expect(plus()).toHaveAttribute("aria-disabled", "true");
    await user.click(plus());
    expect(onCommit.mock.calls.map(([n]) => n)).toEqual([0.3, 10]);
  });

  it("takes a typed number on Enter or when it loses focus, rounded to its step and held to its range", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<(n: number) => void>();
    render(<Harness onCommit={onCommit} />);
    await user.clear(field());
    await user.type(field(), "7.34{Enter}");
    expect(field()).toHaveValue("7.3");
    await user.clear(field());
    await user.type(field(), "12");
    // Typing alone commits nothing.
    expect(onCommit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "别处" }));
    expect(field()).toHaveValue("10");
    await user.clear(field());
    // A comma for the decimal point, as some keyboards type it.
    await user.type(field(), "0,5{Enter}");
    expect(field()).toHaveValue("0.5");
    await user.clear(field());
    await user.type(field(), "0.01{Enter}");
    expect(field()).toHaveValue("0.3");
    expect(onCommit.mock.calls.map(([n]) => n)).toEqual([7.3, 10, 0.5, 0.3]);
  });

  it("puts back what is not a number, and commits nothing when the number does not change", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<(n: number) => void>();
    render(<Harness onCommit={onCommit} />);
    await user.clear(field());
    await user.type(field(), "abc{Enter}");
    expect(field()).toHaveValue("2.5");
    await user.clear(field());
    await user.click(screen.getByRole("button", { name: "别处" }));
    expect(field()).toHaveValue("2.5");
    await user.clear(field());
    await user.type(field(), "2.50{Enter}");
    expect(field()).toHaveValue("2.5");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("steps with the arrow keys; Esc puts a half-typed number back and keeps the key from what holds the field", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<(n: number) => void>();
    const escapes: boolean[] = [];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") escapes.push(e.defaultPrevented);
    };
    document.addEventListener("keydown", onKey);
    try {
      render(<Harness onCommit={onCommit} />);
      await user.click(field());
      await user.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}");
      expect(field()).toHaveValue("2.6");
      await user.clear(field());
      await user.type(field(), "9");
      await user.keyboard("{Escape}");
      expect(field()).toHaveValue("2.6");
      // Without a half-typed number, Esc is the dialog's (it closes).
      await user.keyboard("{Escape}");
      expect(escapes).toEqual([true, false]);
      expect(onCommit.mock.calls.map(([n]) => n)).toEqual([2.6, 2.7, 2.6]);
    } finally {
      document.removeEventListener("keydown", onKey);
    }
  });

  it("shows a committed number until the value catches up, builds the next step on it, and shows the value again if it never comes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const onCommit = vi.fn<(n: number) => void>();
    render(<Harness answer={false} onCommit={onCommit} />);
    await user.click(plus());
    await user.click(plus());
    // The second click builds on the first, not on the value that has not caught up yet.
    expect(onCommit.mock.calls.map(([n]) => n)).toEqual([2.6, 2.7]);
    expect(field()).toHaveValue("2.7");
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    // Nothing answered: the field shows what is set, not what was asked for.
    expect(field()).toHaveValue("2.5");
  });

  it("is disabled as a whole", () => {
    render(<Harness disabled />);
    expect(field()).toBeDisabled();
    expect(minus()).toBeDisabled();
    expect(plus()).toBeDisabled();
  });
});
