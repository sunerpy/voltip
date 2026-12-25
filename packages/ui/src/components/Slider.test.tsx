import { fireEvent, render, screen } from "@testing-library/react";
import { Slider } from "./Slider";

describe("Slider", () => {
  it("is a named range that reports numbers and fills its track up to the thumb", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Slider
        label="玻璃通透度"
        value={25}
        min={0}
        max={50}
        step={5}
        valueText="25，偏清晰"
        low="清晰"
        high="通透"
        onChange={onChange}
      />,
    );
    const slider = screen.getByRole("slider", { name: "玻璃通透度" });
    expect(slider).toHaveValue("25");
    expect(slider).toHaveAttribute("aria-valuetext", "25，偏清晰");
    expect(slider).toHaveAttribute("step", "5");
    expect(slider.style.getPropertyValue("--filled")).toBe("50%");
    // The words at the ends are for the eye; the slider says its value itself.
    for (const end of ["清晰", "通透"])
      expect(screen.getByText(end)).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(slider, { target: { value: "40" } });
    expect(onChange).toHaveBeenCalledWith(40);
    rerender(<Slider label="玻璃通透度" value={3} min={3} max={3} disabled onChange={onChange} />);
    expect(screen.getByRole("slider")).toBeDisabled();
    expect(screen.getByRole("slider").style.getPropertyValue("--filled")).toBe("0%");
    expect(screen.queryByText("清晰")).toBeNull();
    // A readout is shown after the track and is what the value reads as.
    rerender(<Slider label="玻璃通透度" value={60} readout="60%" onChange={onChange} />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "60%");
    expect(screen.getByText("60%")).toHaveAttribute("aria-hidden", "true");
  });
});
