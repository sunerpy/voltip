/** Both title bar controls keep the same dimensions as the page changes. */
export const CHIP =
  "desktop-switches inline-flex h-12 items-center gap-1 rounded-pill border border-field-edge bg-field px-3 shadow-field";

export const CHIP_SIZE = {
  button: "h-9",
  icon: 18,
  text: "text-body",
} as const;

/** Between the parts of a pill. */
export const CHIP_RULE = "h-5 w-px shrink-0 bg-border";
