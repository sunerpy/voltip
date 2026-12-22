import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SegmentedFit } from "./SegmentedFit";

const OPTIONS = [
  { value: "all", label: "全部" },
  { value: "starred", label: "已收藏" },
] as const;

/** What a layout would say: the room in the row and what the segments take, in px. */
let room = 0;
let segments = 0;
let resized: () => void = () => undefined;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => room);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => segments);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const resizeTo = (px: number) => {
  room = px;
  act(() => {
    resized();
  });
};

describe("SegmentedFit", () => {
  it("shows its choices side by side where they fit, and as one drop-down where they do not", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    room = 200;
    segments = 180;
    render(<SegmentedFit label="筛选" options={OPTIONS} value="all" onChange={onChange} />);
    expect(screen.getByRole("radiogroup", { name: "筛选" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    resizeTo(179);
    const list = screen.getByRole("combobox", { name: "筛选" });
    expect(list).toHaveValue("all");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    await user.selectOptions(list, "已收藏");
    expect(onChange).toHaveBeenCalledWith("starred");
    // Still too narrow by a hair, then wide enough again.
    resizeTo(179.5);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    resizeTo(180);
    expect(screen.getByRole("radiogroup", { name: "筛选" })).toBeInTheDocument();
  });

  it("measures again when its words change", () => {
    room = 200;
    segments = 260;
    const props = { label: "Filter", value: "all", onChange: () => undefined } as const;
    const { rerender } = render(<SegmentedFit {...props} options={OPTIONS} />);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    segments = 150;
    rerender(<SegmentedFit {...props} options={[{ value: "all", label: "All" }]} />);
    expect(screen.getByRole("radiogroup")).toBeInTheDocument();
  });
});
