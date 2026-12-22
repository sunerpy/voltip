// The colours of Voltip's ten themes on the phone, the same ones the desktop's tokens.css holds
// (docs/frontend.md §1). Text, status and accent shades are chosen for 4.5:1 on everything they can
// sit on: the canvas under the strongest of its lights, the cards on it and the insets in them
// (themes.test.ts). themes.ts turns a palette into Paper's theme.
import type { ThemeId } from "@voltip/shared";

export interface Palette {
  dark: boolean;
  /** Translucent cards that let the lights behind the page through. */
  glass: boolean;
  /** The page. */
  canvas: string;
  /** An opaque card, a field or a menu, and a quieter block inside one. */
  surface: string;
  inset: string;
  /** Menus, dialogs and sheets: Paper's elevation levels 1–5. */
  levels: readonly [string, string, string, string, string];
  /** The line between two rows, and the outline of a field. */
  hairline: string;
  outline: string;
  ink: string;
  muted: string;
  /** The quietest text; it sits on cards only. */
  subtle: string;
  /** The accent as a mark, as text (and what is filled with it), and as a soft ground. */
  accent: string;
  accentText: string;
  accentSoft: string;
  /** The status lamps; `warning` and `danger` are text on their soft grounds too. */
  ok: string;
  okSoft: string;
  okText: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  /** A card on the page and its edge, and a quiet control on it (a chip, a round button). */
  card: string;
  cardEdge: string;
  control: string;
  /** The segmented control: its track and the chosen segment. */
  track: string;
  thumb: string;
  /** The tab dock floating over the page. Opaque: nothing blurs what scrolls under it. */
  dock: string;
  /** The tint of the soft shadows under cards, the dock and the talk button. */
  shadow: string;
  /** The lights behind the page and their strength, in the order of [LIGHT_PLACES]. */
  lights: readonly (readonly [colour: string, opacity: number])[];
}

/** Where the lights are on a portrait screen: over the title at the top left and the top right, low
 *  at the bottom right and the bottom left. Centres and radii are fractions of the page's width
 *  (`cx`, `rx`) and height (`cy`, `ry`). */
export const LIGHT_PLACES = [
  { cx: 0.06, cy: 0, rx: 0.92, ry: 0.36 },
  { cx: 1, cy: 0.07, rx: 0.8, ry: 0.34 },
  { cx: 1.02, cy: 0.9, rx: 0.86, ry: 0.34 },
  { cx: 0.02, cy: 0.98, rx: 0.82, ry: 0.3 },
] as const;

export const PALETTES: Readonly<Record<ThemeId, Palette>> = {
  // 澄空
  glass: {
    dark: false,
    glass: true,
    canvas: "#f2f5fc",
    surface: "#fbfcfe",
    inset: "#f1f7fe",
    levels: ["#ffffff", "#ffffff", "#ffffff", "#f1f7fe", "#e9f2fe"],
    hairline: "#e0e3ef",
    outline: "#8691a0",
    ink: "#181d36",
    muted: "#4f5e74",
    subtle: "#5d6b7f",
    accent: "#2583ff",
    accentText: "#0058be",
    accentSoft: "#e1edfe",
    ok: "#0f9a46",
    okSoft: "#dff5e9",
    okText: "#026b2e",
    warning: "#835100",
    warningSoft: "#faf0de",
    danger: "#b91329",
    dangerSoft: "#f8e5e7",
    card: "rgba(255, 255, 255, 0.7)",
    cardEdge: "rgba(255, 255, 255, 0.9)",
    control: "rgba(255, 255, 255, 0.62)",
    track: "#eaf2fe",
    thumb: "#ffffff",
    dock: "#ffffff",
    shadow: "#3a4c8c",
    lights: [
      ["#a8c8fb", 0.52],
      ["#d6c8fa", 0.49],
      ["#b2ecdd", 0.44],
      ["#fad6e6", 0.39],
    ],
  },
  // 夜空
  glass_dark: {
    dark: true,
    glass: true,
    canvas: "#0b1022",
    surface: "#1b2030",
    inset: "#252a39",
    levels: ["#1b2030", "#1e2333", "#212636", "#272b3b", "#2c3140"],
    hairline: "#2f3549",
    outline: "#656d82",
    ink: "#eef1fa",
    muted: "#b2bdd8",
    subtle: "#a3adc7",
    accent: "#4b9bff",
    accentText: "#90c0fe",
    accentSoft: "#253959",
    ok: "#22c55e",
    okSoft: "#1c4139",
    okText: "#3fd76e",
    warning: "#ffab35",
    warningSoft: "#473929",
    danger: "#fea6a1",
    dangerSoft: "#48313d",
    card: "rgba(255, 255, 255, 0.065)",
    cardEdge: "rgba(196, 208, 255, 0.12)",
    control: "rgba(255, 255, 255, 0.06)",
    track: "#141824",
    thumb: "#253959",
    dock: "#202434",
    shadow: "#000000",
    lights: [
      ["#2b62f0", 0.29],
      ["#7b52e8", 0.25],
      ["#13a99b", 0.2],
      ["#b83a86", 0.15],
    ],
  },
  // 晨曦
  dawn: {
    dark: false,
    glass: true,
    canvas: "#fdf6f2",
    surface: "#fefcfb",
    inset: "#fdf5f2",
    levels: ["#ffffff", "#ffffff", "#ffffff", "#fdf5f2", "#fcefeb"],
    hairline: "#eee1dd",
    outline: "#9a8b93",
    ink: "#2b1d2a",
    muted: "#715d69",
    subtle: "#796772",
    accent: "#e8653a",
    accentText: "#b43800",
    accentSoft: "#fbeae4",
    ok: "#009e46",
    okSoft: "#e1f5e7",
    okText: "#067232",
    warning: "#8b5802",
    warningSoft: "#fdf0dc",
    danger: "#c01f2f",
    dangerSoft: "#fbe5e4",
    card: "rgba(255, 255, 255, 0.7)",
    cardEdge: "rgba(255, 255, 255, 0.9)",
    control: "rgba(255, 255, 255, 0.62)",
    track: "#fcf0ec",
    thumb: "#ffffff",
    dock: "#ffffff",
    shadow: "#8c4a3a",
    lights: [
      ["#ffcdae", 0.55],
      ["#fbc6da", 0.5],
      ["#d8cefc", 0.44],
      ["#ffe7b4", 0.47],
    ],
  },
  // 暮霞
  dusk: {
    dark: true,
    glass: true,
    canvas: "#170f24",
    surface: "#261f32",
    inset: "#30293b",
    levels: ["#261f32", "#292235", "#2c2538", "#312a3d", "#373042"],
    hairline: "#403548",
    outline: "#78697e",
    ink: "#f9eff5",
    muted: "#d4bdd3",
    subtle: "#c3adc3",
    accent: "#ff9a7e",
    accentText: "#feb19c",
    accentSoft: "#513841",
    ok: "#22c55e",
    okSoft: "#25403b",
    okText: "#48de76",
    warning: "#feb559",
    warningSoft: "#4f382a",
    danger: "#feafab",
    dangerSoft: "#513241",
    card: "rgba(255, 255, 255, 0.065)",
    cardEdge: "rgba(255, 214, 230, 0.12)",
    control: "rgba(255, 255, 255, 0.06)",
    track: "#1c1726",
    thumb: "#513841",
    dock: "#2a2336",
    shadow: "#000000",
    lights: [
      ["#8a55e8", 0.3],
      ["#d64b85", 0.24],
      ["#e8803e", 0.17],
      ["#3d5be8", 0.18],
    ],
  },
  // 青岚
  mint: {
    dark: false,
    glass: true,
    canvas: "#f0f8f7",
    surface: "#fbfdfd",
    inset: "#f0f8fa",
    levels: ["#ffffff", "#ffffff", "#ffffff", "#f0f8fa", "#e7f4f7"],
    hairline: "#d9e8e9",
    outline: "#7f939a",
    ink: "#10282f",
    muted: "#4d6872",
    subtle: "#57717a",
    accent: "#0a8fb8",
    accentText: "#006c8c",
    accentSoft: "#def0f5",
    ok: "#059f47",
    okSoft: "#dff6e8",
    okText: "#007431",
    warning: "#8c5904",
    warningSoft: "#faf1de",
    danger: "#c12130",
    dangerSoft: "#f8e5e6",
    card: "rgba(255, 255, 255, 0.7)",
    cardEdge: "rgba(255, 255, 255, 0.9)",
    control: "rgba(255, 255, 255, 0.62)",
    track: "#e8f4f7",
    thumb: "#ffffff",
    dock: "#ffffff",
    shadow: "#1f6670",
    lights: [
      ["#a5e4dc", 0.52],
      ["#b9ddfb", 0.5],
      ["#d3f0c2", 0.42],
      ["#dcd8fb", 0.35],
    ],
  },
  // 深海
  deepsea: {
    dark: true,
    glass: true,
    canvas: "#07171f",
    surface: "#16252c",
    inset: "#202f35",
    levels: ["#16252c", "#1a282f", "#1d2b32", "#233037", "#28363c"],
    hairline: "#2a3d44",
    outline: "#5e737b",
    ink: "#effcfe",
    muted: "#b2cfd7",
    subtle: "#a4c0c8",
    accent: "#3fc6de",
    accentText: "#57daf2",
    accentSoft: "#1e4550",
    ok: "#22c55e",
    okSoft: "#184536",
    okText: "#4fe47b",
    warning: "#ffbd6d",
    warningSoft: "#433d25",
    danger: "#feb8b4",
    dangerSoft: "#44393e",
    card: "rgba(255, 255, 255, 0.06)",
    cardEdge: "rgba(191, 240, 245, 0.12)",
    control: "rgba(255, 255, 255, 0.055)",
    track: "#101c21",
    thumb: "#1e4550",
    dock: "#1b2930",
    shadow: "#000000",
    lights: [
      ["#0e9a9c", 0.29],
      ["#1e6cd6", 0.27],
      ["#1fb98f", 0.17],
      ["#5a5ce8", 0.18],
    ],
  },
  // 明亮
  light: {
    dark: false,
    glass: false,
    canvas: "#f5f7fc",
    surface: "#ffffff",
    inset: "#f6f8fd",
    levels: ["#ffffff", "#ffffff", "#ffffff", "#f6f8fd", "#ecf4ff"],
    hairline: "#e5e7f1",
    outline: "#8993a4",
    ink: "#181d36",
    muted: "#5b6981",
    subtle: "#626f86",
    accent: "#2583ff",
    accentText: "#0064d6",
    accentSoft: "#e5f0ff",
    ok: "#0aa048",
    okSoft: "#e2f7ea",
    okText: "#037a35",
    warning: "#935d03",
    warningSoft: "#fef2df",
    danger: "#c82a36",
    dangerSoft: "#fce7e8",
    card: "#ffffff",
    cardEdge: "#e5e7f1",
    control: "#ffffff",
    track: "#f6f8fd",
    thumb: "#e5f0ff",
    dock: "#ffffff",
    shadow: "#3a4c8c",
    lights: [
      ["#dce8fd", 0.59],
      ["#e9e4fd", 0.42],
    ],
  },
  // 暗黑
  dark: {
    dark: true,
    glass: false,
    canvas: "#0a0c14",
    surface: "#141826",
    inset: "#1b2032",
    levels: ["#141826", "#191c28", "#1e202a", "#24262f", "#292b35"],
    hairline: "#292e40",
    outline: "#616879",
    ink: "#f0f2f8",
    muted: "#9da6ba",
    subtle: "#8b94a7",
    accent: "#4b9bff",
    accentText: "#4f9cfe",
    accentSoft: "#1f3251",
    ok: "#22c55e",
    okSoft: "#173b31",
    okText: "#22c55e",
    warning: "#f59e0b",
    warningSoft: "#413321",
    danger: "#fb5d5f",
    dangerSoft: "#3e222e",
    card: "#141826",
    cardEdge: "#292e40",
    control: "#141826",
    track: "#0f121c",
    thumb: "#1f3251",
    dock: "#191d2a",
    shadow: "#000000",
    lights: [
      ["#16244a", 0.59],
      ["#1e1a42", 0.42],
    ],
  },
  // 暖纸
  warm: {
    dark: false,
    glass: false,
    canvas: "#f8f1e5",
    surface: "#fffcf6",
    inset: "#faf4e9",
    levels: ["#fffcf6", "#fffcf6", "#fffcf6", "#faf4e9", "#f9eee6"],
    hairline: "#ede3d8",
    outline: "#998e82",
    ink: "#2c231c",
    muted: "#706153",
    subtle: "#796a5d",
    accent: "#b85c38",
    accentText: "#a34924",
    accentSoft: "#f6e9df",
    ok: "#009e46",
    okSoft: "#e2f5e2",
    okText: "#007431",
    warning: "#8c5904",
    warningSoft: "#fef0d7",
    danger: "#c12130",
    dangerSoft: "#fce5e0",
    card: "#fffcf6",
    cardEdge: "#ede3d8",
    control: "#fffcf6",
    track: "#faf4e9",
    thumb: "#f6e9df",
    dock: "#fffcf6",
    shadow: "#7a5534",
    lights: [
      ["#f6dfbe", 0.67],
      ["#f3d2c2", 0.46],
      ["#ede4c4", 0.46],
    ],
  },
  // 石墨
  graphite: {
    dark: true,
    glass: false,
    canvas: "#1a2032",
    surface: "#242b40",
    inset: "#2c344c",
    levels: ["#242b40", "#282f42", "#2d3344", "#323849", "#383d4d"],
    hairline: "#3a425b",
    outline: "#6d778c",
    ink: "#edf1f8",
    muted: "#a6b2c8",
    subtle: "#a0abc1",
    accent: "#5aa8ff",
    accentText: "#79b6fe",
    accentSoft: "#2f4466",
    ok: "#22c55e",
    okSoft: "#244a46",
    okText: "#2ecc64",
    warning: "#f8a114",
    warningSoft: "#4e4235",
    danger: "#fc8985",
    dangerSoft: "#4c3244",
    card: "#242b40",
    cardEdge: "#3a425b",
    control: "#242b40",
    track: "#1b2030",
    thumb: "#2f4466",
    dock: "#282f44",
    shadow: "#000000",
    lights: [
      ["#263c6e", 0.5],
      ["#33305f", 0.38],
      ["#1f4a52", 0.34],
    ],
  },
};
