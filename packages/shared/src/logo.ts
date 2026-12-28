// The app mark: a lower-case v written in one stroke, in one colour on a rounded square.
// `@voltip/ui`'s Logo and the React Native app's draw it from here; the icon files
// (scripts/render-icons.py), the Tauri phone app's icon sources and the tray icon
// (crates/voltip-platform/src/tray.rs) carry the same two outlines, which logo.test.ts compares.

/** The side of the square canvas the mark is drawn on. */
export const LOGO_CANVAS = 1024;
/** The corner radius of the tile on that canvas. */
export const LOGO_RADIUS = 232;
/** Where the stroke's outlines sit on the canvas. */
export const LOGO_TRANSFORM = "translate(18 19) scale(0.963)";
/** The stroke: its body, and the loop it ends in. Both are needed; they overlap. */
export const LOGO_PATHS = [
  "M131 590 C87 581 84 539 110 488 C167 376 282 281 371 282 C477 283 505 369 470 498 C448 581 410 698 451 698 C491 698 611 561 700 411 L775 453 C675 634 537 843 391 843 C265 843 250 722 284 566 C307 462 335 413 311 413 C276 413 220 507 199 547 C182 578 160 596 131 590Z",
  "M687 434 C744 347 779 278 740 252 C701 225 644 289 654 348 C668 432 798 444 896 377 C943 345 966 388 934 430 C843 550 597 535 580 369 C567 246 668 139 780 168 C886 195 867 315 765 471Z",
] as const;
/** Black on white in a light theme and wherever the icon is fixed (the window, the tray, the
 *  installer, the launcher); white on black in a dark theme. */
export const LOGO_COLORS = {
  light: { tile: "#ffffff", mark: "#000000" },
  dark: { tile: "#000000", mark: "#ffffff" },
} as const;
