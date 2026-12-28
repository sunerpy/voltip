import { LOGO_PATHS, LOGO_TRANSFORM } from "@voltip/shared";
import { render, screen } from "@testing-library/react";
import { Logo } from "./Logo";

/** Lays every element out at (left, top), plus the relative offset the mark writes on itself, as
 *  a browser's getBoundingClientRect does. */
function placeAt(left: number, top: number) {
  // jsdom 31 rounds CSSOM readbacks to six decimals (-1/6 px becomes -0.166667px).
  // Lay out the mark using the full precision of the offsets the component actually wrote.
  const offsets: CSSStyleDeclaration = Object.getPrototypeOf(document.documentElement.style);
  const setLeft = vi.spyOn(offsets, "left", "set");
  const setTop = vi.spyOn(offsets, "top", "set");
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const style = (this as HTMLElement).style;
    const x = left + (style?.left ? Number.parseFloat(setLeft.mock.lastCall?.[0] ?? "") : 0);
    const y = top + (style?.top ? Number.parseFloat(setTop.mock.lastCall?.[0] ?? "") : 0);
    return {
      x,
      y,
      left: x,
      top: y,
      right: x + 24,
      bottom: y + 24,
      width: 24,
      height: 24,
      toJSON: () => ({}),
    };
  });
}

describe("Logo", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("draws the app mark in the colours of the theme around it", () => {
    render(<Logo size={28} />);
    const svg = screen.getByTestId("app-logo");
    expect(svg).toHaveAttribute("width", "28");
    expect(svg).toHaveAttribute("height", "28");
    expect(svg).toHaveAttribute("viewBox", "0 0 1024 1024");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    const tile = svg.querySelector("rect");
    expect(tile).toHaveAttribute("rx", "232");
    expect(tile).toHaveClass("fill-logo-tile");
    const stroke = svg.querySelector("g");
    expect(stroke).toHaveAttribute("transform", LOGO_TRANSFORM);
    expect(stroke).toHaveClass("fill-logo-mark");
    expect([...svg.querySelectorAll("path")].map((path) => path.getAttribute("d"))).toEqual([
      ...LOGO_PATHS,
    ]);
    // The two colours are the theme's: none is written into the mark.
    expect(svg.querySelectorAll("[fill]")).toHaveLength(0);
  });

  it("regression: it moves onto whole device pixels where the rem layout puts it between two", () => {
    // At the default 14 px text size the sidebar lays the mark out at 17.5, 5.5.
    placeAt(17.5, 5.5);
    const { unmount } = render(<Logo size={24} />);
    const svg = screen.getByTestId("app-logo");
    const rect = svg.getBoundingClientRect();
    expect([rect.left, rect.top]).toEqual([18, 6]);
    unmount();
    vi.restoreAllMocks();
    // On a 150 % screen a device pixel is 2/3 px: 17.5 px is 26.25 device pixels, moved to 26.
    vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(1.5);
    placeAt(17.5, 5.5);
    render(<Logo size={24} />);
    const scaled = screen.getByTestId("app-logo").getBoundingClientRect();
    expect(scaled.left * 1.5).toBeCloseTo(26, 6);
    expect(scaled.top * 1.5).toBeCloseTo(8, 6);
  });

  it("leaves a mark already on whole pixels where it is", () => {
    placeAt(16, 8);
    render(<Logo size={24} />);
    const svg = screen.getByTestId("app-logo");
    expect([svg.style.position, svg.style.left, svg.style.top]).toEqual(["", "", ""]);
  });

  it("is an accessible image when labelled", () => {
    render(<Logo label="Voltip" />);
    expect(screen.getByRole("img", { name: "Voltip" })).toBeInTheDocument();
  });
});
