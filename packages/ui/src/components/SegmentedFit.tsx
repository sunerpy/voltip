import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { Segmented, type SegmentedProps } from "./Segmented";
import { Select } from "./Select";

export type SegmentedFitProps<V extends string> = Omit<SegmentedProps<V>, "mono">;

/** The room the segments need, in rem, and the labels it was measured with. */
interface Need {
  names: string;
  rem: number;
}

const rootFontSize = () =>
  Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** A `Segmented` in what is left of a row, and the same choices as a `Select` where that is too
 *  narrow for them (a narrow window, a large 字号, a language with longer words), so that the row
 *  stays one line and nothing in it is cut. */
export function SegmentedFit<V extends string>({
  options,
  value,
  onChange,
  variant,
  size,
  label,
  className,
}: SegmentedFitProps<V>) {
  const box = useRef<HTMLDivElement>(null);
  const names = options.map((option) => option.label).join("\n");
  // Set while the segments do not fit. Other labels are measured anew.
  const [need, setNeed] = useState<Need | undefined>(undefined);
  const narrow = need?.names === names;
  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return undefined;
    const measure = () => {
      // While the dropdown stands there, what the segments took before counts.
      const segments = narrow ? null : el.querySelector<HTMLElement>("[role=radiogroup]");
      const rem = rootFontSize();
      const room = el.clientWidth / rem;
      setNeed((was) => {
        const needed = segments === null ? was?.rem : segments.offsetWidth / rem;
        if (needed === undefined || needed <= room) return undefined;
        return was?.names === names && was.rem === needed ? was : { names, rem: needed };
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [names, narrow]);
  return (
    <div ref={box} className={cx("flex min-w-0 flex-1", className)}>
      {narrow ? (
        <Select
          size={size}
          aria-label={label}
          options={options.map((option) => ({
            value: option.value,
            label: option.label,
            disabled: option.disabled,
          }))}
          value={value}
          onChange={onChange}
        />
      ) : (
        <Segmented
          className="w-max shrink-0"
          size={size}
          variant={variant}
          label={label}
          options={options}
          value={value}
          onChange={onChange}
        />
      )}
    </div>
  );
}
