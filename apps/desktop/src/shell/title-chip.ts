/** The pills of the title bar (the quick switches, AI 润色): `regular` beside a page's title,
 *  `compact` on the strip of the home page. */
export type ChipSize = "regular" | "compact";

export const CHIP =
  "inline-flex items-center gap-1 rounded-pill border border-field-edge bg-field shadow-field";

export const CHIP_SIZE = {
  regular: {
    chip: "h-12 px-3",
    button: "h-9",
    icon: 18,
    text: "text-body",
  },
  // Its margins make home's strip as high as it takes with a little air (`TitleBar slim`).
  compact: {
    chip: "my-2 h-[calc(34px*var(--type-scale))] px-1.5",
    button: "h-[calc(28px*var(--type-scale))]",
    icon: 16,
    text: "text-control",
  },
} as const;

/** Between the parts of a pill. */
export const CHIP_RULE = "h-5 w-px shrink-0 bg-border";
