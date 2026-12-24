import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { LOGO_COLORS, SYSTEM_THEME_PAIRS, THEME_IDS, type ThemeId } from "@voltip/shared";
import { createElement } from "react";
import { Keycap, type KeycapProps } from "./components/Keycap";
import {
  ACCENT_IDS,
  DEFAULT_THEME,
  FONT_SIZE_MAX,
  GLASS_TRANSPARENCY_DEFAULT,
  SYSTEM_THEMES,
  applyAppearance,
  applyTheme,
  clampGlassTransparency,
  floatingTheme,
  overlayTheme,
  glassFactor,
  isAccentId,
  isDarkTheme,
  isGlassTheme,
  isThemeId,
  readTheme,
  resolveTheme,
  systemPrefersDark,
  systemPrefersReducedMotion,
} from "./theme";
import { lab, lch } from "./wave/colour";
import { lerp } from "./wave/loudness";
import { THEME_HUES, paletteFor } from "./wave/palette";

const tokens = readFileSync(resolve(__dirname, "tokens.css"), "utf8");

/** What the app does and the three outcomes, each with a colour of its own. */
const FUNCTIONS = ["talk", "translate", "ask", "polish", "ok", "warn", "danger"] as const;

/** Every colour a component names; each is opaque in every theme, or follows one that is. */
const ROLES = [
  "canvas",
  "surface",
  "inset",
  "inset2",
  "border",
  "border-strong",
  "fg",
  "fg-muted",
  "fg-subtle",
  "primary",
  "primary-fg",
  "accent",
  "accent-fg",
  "accent-fill",
  "accent-soft",
  "accent-text",
  "accent-text-hover",
  "thumb",
  "thumb-on",
  "ok",
  "ok-soft",
  "ok-text",
  "danger",
  "danger-soft",
  "warning",
  "warning-soft",
  "info",
  "info-soft",
  ...FUNCTIONS.flatMap((name) => [
    `fn-${name}`,
    `fn-${name}-soft`,
    `fn-${name}-text`,
    `fn-${name}-icon`,
  ]),
  "nav",
  "nav-active",
  "switch-off",
  "segment",
  "segment-active",
  "led-off",
  "led-on",
  "led-peak",
  "pill-bg",
  "pill-border",
  "pill-fg",
  "pill-muted",
  "wave",
  "desktop",
  "desktop-field",
  "scrim",
  "diff-add",
  "diff-del",
  "mark",
  "float",
  "raised",
];

/** The declarations of the first rule whose selector list ends with `selector`. */
function rule(selector: string): string {
  const start = tokens.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  return tokens.slice(start, tokens.indexOf("\n}", start));
}

const declaration = (block: string, name: string): string | undefined =>
  new RegExp(`\\s--${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();

const themeBlock = (theme: string): string => rule(`[data-theme="${theme}"]`);

/** What every theme derives from its own values. */
const DERIVED = rule("\n:root,\n[data-theme]");

/** What a theme has unless it names its own. */
const SHARED = rule("\n:where(:root, [data-theme])");

/** `--name` as `theme` shows it with `accent` chosen: the accent's own block, the theme's, what is
 *  derived, then what all share, following `var()` to a value. */
function value(theme: ThemeId, name: string, accent: string = "default"): string {
  const chosen =
    accent === "default"
      ? undefined
      : declaration(
          rule(`[data-accent="${accent}"] [data-theme="${theme}"]:not([data-accent])`),
          name,
        );
  const found =
    chosen ??
    declaration(themeBlock(theme), name) ??
    declaration(DERIVED, name) ??
    declaration(SHARED, name);
  if (found === undefined) throw new Error(`${accent} × ${theme} lacks --${name}`);
  const followed = /^var\(--([a-z0-9-]+)\)$/.exec(found)?.[1];
  return followed === undefined ? found.toLowerCase() : value(theme, followed, accent);
}

/** What the cascade gives `element` for `--name`: the most specific of the rules that match it, the
 *  later of two equals. The selectors that set these are attributes and pseudo-classes only. */
function cascaded(element: Element, name: string): string | undefined {
  let found: { set: string; weight: number } | undefined;
  for (const [, selectors, body] of tokens
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const set = declaration(body ?? "", name);
    if (set === undefined) continue;
    for (const selector of (selectors ?? "").trim().split(/,\s*(?![^(]*\))/)) {
      if (selector.startsWith("@") || !element.matches(selector)) continue;
      const weight = selector.replace(/:where\([^)]*\)/g, "").match(/\[|:root/g)?.length ?? 0;
      if (found === undefined || weight >= found.weight) found = { set, weight };
    }
  }
  return found?.set;
}

const HEX = /^#[0-9a-f]{6}$/;

/** The two themes without lights and shadows: an even ground, and an edge around a card. */
const FLAT: ReadonlySet<ThemeId> = new Set<ThemeId>(["light", "dark"]);

function color(theme: ThemeId, name: string, accent?: string): string {
  const found = value(theme, name, accent);
  if (!HEX.test(found)) throw new Error(`${theme} --${name} is not a colour: ${found}`);
  return found;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const rgbOf = (hex: string): number[] =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** How far a colour is from a grey: the distance between its strongest and its weakest channel. */
const chroma = (hex: string): number => Math.max(...rgbOf(hex)) - Math.min(...rgbOf(hex));

/** `rgb` at `alpha` over the opaque `base`, as a six-digit hex. */
const over = (rgb: readonly number[], alpha: number, base: string): string => {
  const under = rgbOf(base);
  return `#${rgb
    .map((c, i) =>
      Math.round(c * alpha + (under[i] ?? 0) * (1 - alpha))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
};

interface Layer {
  rgb: number[];
  alpha: number;
  /** The panel's opacity follows the transparency setting. */
  scaled: boolean;
}

/** The translucent colours in a value: `rgb(r g b / a)`, or a panel's `calc(a * var(--glass-k))`. */
const layers = (text: string): Layer[] =>
  [
    ...text.matchAll(
      /rgb\((\d+) (\d+) (\d+) \/ (?:calc\(([\d.]+) \* var\(--glass-k\)\)|([\d.]+))\)/g,
    ),
  ].map((m) => ({
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: Number(m[4] ?? m[5]),
    scaled: m[4] !== undefined,
  }));

/** `--panel` or `--inner` over `base` at a transparency of `glass`. */
function layered(theme: ThemeId, name: "panel" | "inner", base: string, glass: number): string {
  const found = value(theme, name);
  if (HEX.test(found)) return found;
  const layer = layers(found)[0];
  if (layer === undefined) throw new Error(`${theme} --${name}: ${found}`);
  return over(layer.rgb, layer.alpha * (layer.scaled ? glassFactor(glass) : 1), base);
}

/** Everything text can sit on in `theme`: the canvas flat and where each light is strongest, and
 *  the panels and the blocks inside them there, from the most solid glass to the clearest. */
function grounds(theme: ThemeId): { canvases: string[]; panels: string[]; inners: string[] } {
  const canvas = color(theme, "canvas");
  const lights = layers(value(theme, "canvas-image"));
  const canvases = [canvas, ...lights.map((light) => over(light.rgb, light.alpha, canvas))];
  const panels = canvases.flatMap((lit) =>
    [0, GLASS_TRANSPARENCY_DEFAULT, 100].map((glass) => layered(theme, "panel", lit, glass)),
  );
  const inners = panels.map((panel) => layered(theme, "inner", panel, GLASS_TRANSPARENCY_DEFAULT));
  return { canvases, panels, inners };
}

/** `text` cut at the commas that stand in no brackets. */
function split(text: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

/** What stands in the brackets of the first `name(…)` in `text`. */
function argumentsOf(text: string, name: string): string {
  const start = text.indexOf(`${name}(`) + name.length + 1;
  let depth = 1;
  let end = start;
  while (depth > 0 && end < text.length) {
    if (text[end] === "(") depth += 1;
    if (text[end] === ")") depth -= 1;
    end += 1;
  }
  return text.slice(start, end - 1).trim();
}

/** What an element sets for itself, before the theme. */
type Local = Readonly<Record<string, string>>;

/** A colour as a rule writes it, in `theme`: red, green, blue (0 to 255) and opacity. It follows
 *  `var()` and mixes what `color-mix(in srgb, …)` mixes. */
function painted(theme: ThemeId, text: string, local: Local): [number, number, number, number] {
  const name = /^var\(--([a-z0-9-]+)\)$/.exec(text)?.[1];
  if (name !== undefined) return painted(theme, local[name] ?? value(theme, name), local);
  if (text === "transparent") return [0, 0, 0, 0];
  if (text.startsWith("color-mix(")) {
    const [, one = "", other = ""] = split(argumentsOf(text, "color-mix"));
    const [, colour = "", amount = ""] = /^(.*) (\S+)$/s.exec(one) ?? [];
    const percent = /^var\(--([a-z0-9-]+)\)$/.exec(amount)?.[1];
    const share =
      Number.parseFloat(
        percent === undefined ? amount : (local[percent] ?? value(theme, percent)),
      ) / 100;
    const [a, b] = [painted(theme, colour, local), painted(theme, other, local)];
    const alpha = a[3] * share + b[3] * (1 - share);
    const mixed = (i: 0 | 1 | 2) =>
      alpha === 0 ? 0 : (a[i] * a[3] * share + b[i] * b[3] * (1 - share)) / alpha;
    return [mixed(0), mixed(1), mixed(2), alpha];
  }
  const layer = layers(text)[0];
  if (layer !== undefined)
    return [layer.rgb[0] ?? 0, layer.rgb[1] ?? 0, layer.rgb[2] ?? 0, layer.alpha];
  if (!HEX.test(text)) throw new Error(`${theme}: not a colour: ${text}`);
  const [r = 0, g = 0, b = 0] = rgbOf(text);
  return [r, g, b, 1];
}

/** The same colour as it is seen over the opaque `base`. */
function seen(theme: ThemeId, text: string, local: Local, base: string): string {
  const [r, g, b, alpha] = painted(theme, text, local);
  return over([r, g, b], alpha, base);
}

const SOLID = ["surface", "inset", "inset2", "canvas"] as const;

/** The contrast of `text` where it is lowest. */
const lowest = (text: string, on: readonly string[]): number =>
  Math.min(...on.map((ground) => contrast(text, ground)));

describe("tokens.css", () => {
  it.each(THEME_IDS)("theme %s gives every role an opaque colour", (theme) => {
    for (const role of ROLES) expect(color(theme, role), `${theme} --${role}`).toMatch(HEX);
    for (const shadow of ["shadow-pop", "shadow-pill", "shadow-win"])
      expect(value(theme, shadow)).toContain("rgb(");
    // A card of the flat pair has an edge and no shadow.
    expect(value(theme, "panel-shadow")).toMatch(FLAT.has(theme) ? /^0 0 #0000$/ : /rgb\(/);
  });

  it("the ten themes differ from each other on the canvas role", () => {
    expect(new Set(THEME_IDS.map((theme) => color(theme, "canvas"))).size).toBe(10);
  });

  // On the Mac the two pairs could not be told apart: they had the accent, the places of the lights
  // and the corners in common, and canvases of #f5f7fc and #f2f5fc.
  it("regression: 明亮 and 暗黑 are told from 澄空 and 夜空 by their ground, their accent and their corners", () => {
    for (const [flat, glass] of [
      ["light", "glass"],
      ["dark", "glass_dark"],
    ] as const) {
      expect(value(flat, "canvas-image"), `${flat} has no lights`).toBe("none");
      expect(layers(value(glass, "canvas-image")).length).toBeGreaterThanOrEqual(4);
      expect(color(flat, "accent")).toBe(color(flat, "fg"));
      expect(chroma(color(glass, "accent"))).toBeGreaterThan(100);
      expect(chroma(color(flat, "accent"))).toBeLessThan(12);
      expect(chroma(color(flat, "canvas"))).toBeLessThan(6);
      const corner = declaration(themeBlock(flat), "r-panel");
      expect(Number.parseFloat(corner ?? "22")).toBeLessThanOrEqual(12);
      // The edge takes the place of the shadow.
      expect(contrast(color(flat, "panel-edge"), color(flat, "canvas"))).toBeGreaterThan(1.25);
    }
    // The earlier bars of a chart are a tint of the ink's own accent, which would be a grey on white.
    expect(chroma(color("light", "bar-rest"))).toBeGreaterThan(40);
    // 暗黑 is as deep as 石墨 and no deeper: it has no hue where 石墨 is a blue slate.
    const [dark, graphite] = [color("dark", "canvas"), color("graphite", "canvas")];
    expect(contrast(dark, graphite)).toBeLessThan(1.1);
    expect(luminance(dark)).toBeGreaterThan(2 * luminance(color("glass_dark", "canvas")));
    expect(chroma(graphite)).toBeGreaterThan(3 * chroma(dark));
  });

  it("every theme but the flat pair lights its canvas, and only the glass themes make their panels translucent", () => {
    for (const theme of THEME_IDS) {
      const lights = layers(value(theme, "canvas-image")).length;
      expect(FLAT.has(theme) ? lights === 0 : lights > 1, `${theme}: ${lights} lights`).toBe(true);
      const glass = isGlassTheme(theme);
      expect(HEX.test(value(theme, "panel")), `${theme} panel`).toBe(!glass);
      expect(HEX.test(value(theme, "inner")), `${theme} inner`).toBe(!glass);
      expect(value(theme, "glass-blur") === "none", `${theme} blur`).toBe(!glass);
      expect(value(theme, "sidebar")).toBe(value(theme, "panel"));
    }
    // A missing shadow is `0 0 #0000`: `none` would void Tailwind's comma-separated shadow list.
    expect(tokens).not.toMatch(/--[a-z-]*(shadow|glow): none/);
    for (const name of [
      "panel",
      "panel-edge",
      "inner",
      "float",
      "line",
      "raised",
      "field",
      "sidebar",
    ])
      expect(tokens).toContain(`--color-${name}: var(--${name});`);
    expect(tokens).toContain("--shadow-panel: var(--panel-shadow);");
  });

  it("without a blurred backdrop, or with less transparency asked for, glass is nearly opaque", () => {
    const solid = "--panel: color-mix(in srgb, var(--surface) 96%, transparent);";
    for (const condition of [
      "@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {",
      "@media (prefers-reduced-transparency: reduce) {",
    ]) {
      const start = tokens.indexOf(condition);
      expect(start, `rule for ${condition}`).toBeGreaterThan(-1);
      const block = tokens.slice(start, tokens.indexOf("\n}", start));
      expect(block).toContain(solid);
      expect(block).toContain("--glass-blur: none;");
      // It outweighs a theme's own block, which names the attribute on :root.
      expect(block).toContain(":root[data-theme],");
    }
  });

  it("the bare :root is 明亮, the default of a new install", () => {
    expect(DEFAULT_THEME).toBe("light");
    const page = document.implementation.createHTMLDocument().documentElement;
    expect(cascaded(page, "canvas")).toBe(color("light", "canvas"));
    expect(cascaded(page, "r-panel")).toBe("12px");
  });

  // The bare :root of 明亮 gave its tighter corners to the page in every other theme.
  it.each(THEME_IDS)(
    "regression: %s has its own values, whichever theme is the default",
    (theme) => {
      const page = document.implementation.createHTMLDocument().documentElement;
      page.dataset["theme"] = theme;
      const inside = page.appendChild(page.ownerDocument.createElement("div"));
      const preview = page.appendChild(page.ownerDocument.createElement("div"));
      preview.dataset["theme"] = theme;
      const corners = FLAT.has(theme)
        ? { panel: 12, float: 12, inner: 9, row: 8, control: 8, key: 6 }
        : { panel: 22, float: 18, inner: 14, row: 12, control: 11, key: 9 };
      for (const [name, px] of Object.entries(corners))
        for (const element of [page, preview])
          expect(cascaded(element, `r-${name}`), `${theme} ${name}`).toBe(`${px}px`);
      expect(cascaded(inside, "r-panel"), "nothing of its own: inherited").toBeUndefined();
      for (const name of ["canvas", "accent", "panel-shadow"])
        expect(cascaded(page, name), `${theme} ${name}`).toBe(declaration(themeBlock(theme), name));
    },
  );

  it("the measures and the type scale are shared, and the type follows the 字号 setting", () => {
    const knobs = tokens.slice(tokens.indexOf("--ui-font-size: 14px;"));
    for (const [name, px] of Object.entries({
      "r-panel": 22,
      "r-inner": 14,
      "r-control": 11,
      "r-key": 9,
      "card-gap": 16,
      "card-pad": 22,
    }))
      expect(knobs).toContain(`--${name}: ${px}px;`);
    for (const [name, px] of Object.entries({ title: 30, section: 17, body: 14.5, aux: 12.5 }))
      expect(tokens).toContain(`--text-${name}: calc(${px}px * var(--type-scale));`);
    for (const name of ["panel", "inner", "control", "key"])
      expect(tokens).toContain(`--radius-${name}: var(--r-${name});`);
    // A narrow window gives the padding back to the content.
    expect(tokens).toMatch(/@media \(max-width: 959px\) \{\s*:root \{\s*--card-pad: 16px;/);
  });

  it("exposes every role to Tailwind through @theme inline and never hardcodes hex in components", () => {
    for (const role of ROLES) expect(tokens).toContain(`--color-${role}: var(--${role});`);
    // regression (Windows test 2026-09-24): fonts came from Google Fonts, so an offline or
    // firewalled machine fell back to the system UI font and the app no longer matched its design.
    // The three families are bundled (fontsource variable builds) and Windows / macOS CJK fonts
    // are named as fallbacks.
    expect(tokens).toContain('@import "@fontsource-variable/instrument-sans/index.css";');
    expect(tokens).toContain('@import "@fontsource-variable/jetbrains-mono/index.css";');
    expect(tokens).toContain('@import "@fontsource-variable/noto-sans-sc/index.css";');
    expect(tokens).toMatch(
      /--font-ui:\s*"Instrument Sans Variable", "Instrument Sans", "Noto Sans SC Variable"/,
    );
    expect(tokens).toMatch(/--font-mono:\s*"JetBrains Mono Variable", "JetBrains Mono"/);
    expect(tokens).toContain('"Microsoft YaHei UI"');
    expect(tokens).toContain('"PingFang SC"');
    expect(tokens).not.toContain("googleapis");
    expect(tokens).toContain("--radius-10: 10px");
    expect(tokens).toContain("--radius-pill: 999px");
  });
});

const DEFAULT_ACCENTS: Readonly<Record<ThemeId, string>> = {
  glass: "#2583ff",
  glass_dark: "#4b9bff",
  dawn: "#e8653a",
  dusk: "#ff9a7e",
  mint: "#0a8fb8",
  deepsea: "#3fc6de",
  light: "#0b0d14",
  dark: "#f4f5f7",
  warm: "#b85c38",
  graphite: "#5aa8ff",
};

/** How much ink the fainter texts of a chosen row have; the rest is its tint. */
const CHOSEN_INK = 0.76;
/** How much of its own colour an outcome keeps there; the rest is the ink. */
const OUTCOME_HUE = 0.7;

describe("accent colours", () => {
  it("each theme has an accent of its own while 默认 is chosen", () => {
    for (const theme of THEME_IDS)
      expect(color(theme, "accent"), `${theme} accent`).toBe(DEFAULT_ACCENTS[theme]);
    expect(tokens).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--accent-text\);/);
  });

  it("every accent choice takes its light value in the light themes and its dark value in the dark ones", () => {
    const values: Record<string, readonly [string, string]> = {
      blue: ["#2583ff", "#4b9bff"],
      green: ["#04b84c", "#40c977"],
      yellow: ["#ffc300", "#ffd240"],
      pink: ["#ff66ad", "#ff8cc1"],
      orange: ["#fb6a22", "#ff8549"],
      purple: ["#8555f2", "#a68efd"],
    };
    expect([...ACCENT_IDS]).toEqual(["default", ...Object.keys(values), "ink"]);
    for (const theme of THEME_IDS) {
      for (const [accent, [light, dark]] of Object.entries(values)) {
        expect(color(theme, "accent", accent), `${accent} × ${theme}`).toBe(
          isDarkTheme(theme) ? dark : light,
        );
      }
      // 墨色 is the theme's own ink.
      expect(color(theme, "accent", "ink")).toBe(color(theme, "fg"));
    }
  });

  it.each(THEME_IDS)("text on and around every accent reads in the %s theme", (theme) => {
    const { canvases, panels, inners } = grounds(theme);
    for (const accent of ACCENT_IDS) {
      const at = `${accent} × ${theme}`;
      const c = (role: string) => color(theme, role, accent);
      // Labels on an accent fill, and on the primary button: 4.5:1.
      expect(lowest(c("accent-fg"), [c("accent")]), `${at} accent-fg`).toBeGreaterThanOrEqual(4.5);
      expect(lowest(c("primary-fg"), [c("primary")]), `${at} primary-fg`).toBeGreaterThanOrEqual(
        4.5,
      );
      // Links and accent text, and their hover, wherever they sit: 4.5:1. The focus ring is
      // accent-text too, so it clears the 3:1 of a focus indicator.
      const on = [
        ...SOLID.map((role) => c(role)),
        c("accent-soft"),
        ...canvases,
        ...panels,
        ...inners,
      ];
      for (const role of ["accent-text", "accent-text-hover"])
        expect(lowest(c(role), on), `${at} ${role}`).toBeGreaterThanOrEqual(4.5);
      // The chosen row of a list, whichever accent tints it: its words, and the fainter ones mixed
      // from the ink and the tint.
      const chosen = c("accent-soft");
      expect(lowest(c("fg"), [chosen]), `${at} fg on a chosen row`).toBeGreaterThanOrEqual(7);
      expect(
        lowest(over(rgbOf(c("fg")), CHOSEN_INK, chosen), [chosen]),
        `${at} a caption on a chosen row`,
      ).toBeGreaterThanOrEqual(4.5);
      // How a take ended (已复制到剪贴板, 未写入) stands on that row as well.
      for (const role of ["warning", "danger", "ok-text"])
        expect(
          lowest(over(rgbOf(c(role)), OUTCOME_HUE, c("fg")), [chosen]),
          `${at} ${role} on a chosen row`,
        ).toBeGreaterThanOrEqual(4.5);
      // The accent as a figure (a switch, a slider, a bar), on the glass over each light too: 3:1.
      expect(
        lowest(c("accent-fill"), [c("surface"), c("inset"), c("inset2"), ...panels, ...inners]),
        `${at} accent-fill`,
      ).toBeGreaterThanOrEqual(3);
      // The knob of a switch that is on stands off its track (a white one was lost on 墨色 and 黄色 in
      // the dark themes).
      expect(lowest(c("thumb-on"), [c("accent-fill")]), `${at} knob`).toBeGreaterThanOrEqual(1.8);
      // The current page in the sidebar, whichever accent tints it.
      expect(lowest(c("fg"), [c("nav-active")]), `${at} fg on nav-active`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        lowest(c("accent-text"), [c("nav-active")]),
        `${at} glyph on nav-active`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("a warning reads on the row of a list under the pointer in the light themes", () => {
    for (const theme of THEME_IDS.filter((id) => !isDarkTheme(id)))
      for (const accent of ACCENT_IDS)
        for (const role of ["warning", "ok-text", "danger"])
          expect(
            lowest(color(theme, role, accent), [color(theme, "nav-active", accent)]),
            `${accent} × ${theme} ${role}`,
          ).toBeGreaterThanOrEqual(4.5);
  });

  it("a chosen row is the accent's soft tint, with its fainter texts mixed from the ink", () => {
    const chosen = rule("@utility row-selected");
    expect(declaration(chosen, "fg-muted")).toBe(
      `color-mix(in srgb, var(--fg) ${CHOSEN_INK * 100}%, var(--accent-soft))`,
    );
    expect(declaration(chosen, "fg-subtle")).toBe("var(--fg-muted)");
    for (const [role, name] of [
      ["warning", "fn-warn-text"],
      ["danger", "fn-danger-text"],
      ["ok-text", "fn-ok-text"],
    ] as const)
      expect(declaration(chosen, role)).toBe(
        `color-mix(in srgb, var(--${name}) ${OUTCOME_HUE * 100}%, var(--fg))`,
      );
    expect(chosen).toContain("background-color: var(--accent-soft);");
  });

  it("regression: a focus mark takes accent-text in full; at 40 % it was under 3:1 on every panel", () => {
    const sources = readdirSync(__dirname, { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"),
    );
    expect(sources.length).toBeGreaterThan(40);
    for (const file of sources)
      expect(
        readFileSync(resolve(__dirname, file), "utf8").match(
          /focus(?:-visible)?:[a-z-]*(?:ring|outline|border)-[a-z-]+\/\d+/g,
        ),
        `focus classes in ${file}`,
      ).toBeNull();
    const thumb = /&:focus-visible::-webkit-slider-thumb \{([^}]*)\}/.exec(tokens)?.[1];
    expect(thumb).toContain("outline: 3px solid var(--accent-text);");
  });

  it("an element that names its own accent is not overridden by the page's", () => {
    // The appearance swatches carry data-accent + data-theme; nested theme previews only data-theme.
    for (const accent of ACCENT_IDS.filter((a) => a !== "default")) {
      for (const theme of THEME_IDS) {
        expect(tokens).toContain(
          `[data-accent="${accent}"] [data-theme="${theme}"]:not([data-accent]) {`,
        );
      }
    }
  });
});

describe("the home page's guide", () => {
  const MODES = ["talk", "translate", "ask"] as const;
  const CARD = rule("@utility mode-card");

  /** The colours of a function's card in `theme`, on the panel it lies on: its ground from end to end,
   *  its edge, and the block of its icon. */
  function card(theme: ThemeId, mode: (typeof MODES)[number]): string[] {
    const local = { "mode-hue": `var(--fn-${mode})`, "mode-soft": `var(--fn-${mode}-soft)` };
    const panel = layered(theme, "panel", color(theme, "canvas"), GLASS_TRANSPARENCY_DEFAULT);
    const [, from = "", to = ""] = split(argumentsOf(CARD, "linear-gradient"));
    const ground = [from, to].map((stop) => seen(theme, stop, local, panel));
    const edge = /border: 1px solid ([^;]+);/.exec(CARD)?.[1] ?? "";
    const block = over(
      rgbOf(color(theme, `fn-${mode}`)),
      Number.parseFloat(value(theme, "tile-tint")) / 100,
      color(theme, "float"),
    );
    return [...ground, seen(theme, edge, local, ground[0] ?? panel), block];
  }

  /** How far apart two colours are to the eye: about 0.02 is the least that is noticed. */
  const apart = (a: string, b: string): number => {
    const [one, other] = [lab(a), lab(b)];
    return Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2]);
  };

  // The five light themes had one blue, one violet and one green, and soft grounds of them 2 to 4 of
  // 255 apart: 明亮 and 澄空 showed the same three cards.
  it("regression: no two themes of a kind show the same three cards", () => {
    const pairs = THEME_IDS.flatMap((a, i) => THEME_IDS.slice(i + 1).map((b) => [a, b] as const));
    for (const [a, b] of pairs.filter(([one, other]) => isDarkTheme(one) === isDarkTheme(other))) {
      const most = MODES.map((mode) => {
        const other = card(b, mode);
        return Math.max(...card(a, mode).map((colour, i) => apart(colour, other[i] ?? colour)));
      });
      expect(Math.min(...most), `${a} and ${b}`).toBeGreaterThan(0.03);
    }
  });

  // In 暮霞 the words of a take that failed looked like those of one that runs, and in 深海 the
  // clean-up like a translation.
  it.each(THEME_IDS)(
    "what failed does not look like talking in %s, nor the clean-up like a translation",
    (theme) => {
      for (const part of ["", "-text", "-icon"]) {
        const seenAs = (name: string) => color(theme, `fn-${name}${part}`);
        expect(apart(seenAs("talk"), seenAs("danger")), `danger${part}`).toBeGreaterThan(0.05);
        expect(apart(seenAs("translate"), seenAs("polish")), `polish${part}`).toBeGreaterThan(
          part === "-text" ? 0.028 : 0.038,
        );
      }
    },
  );

  // In 暗黑 the edge of a card was the same at rest and under the pointer, in 明亮 nearly so.
  it.each(THEME_IDS)("the edge of a card shows the pointer in %s", (theme) => {
    const panel = grounds(theme).panels[0] ?? "";
    const edges = [...CARD.matchAll(/border(?:-color)?: (?:1px solid )?([^;]+);/g)];
    expect(edges).toHaveLength(2);
    for (const mode of MODES) {
      const local = { "mode-hue": `var(--fn-${mode})`, "mode-soft": `var(--fn-${mode}-soft)` };
      const [rest = "", pointed = ""] = edges.map(([, edge = ""]) =>
        seen(theme, edge, local, panel),
      );
      expect(apart(rest, pointed), `${theme} ${mode}: ${rest} to ${pointed}`).toBeGreaterThan(0.05);
    }
  });

  const KEY: KeycapProps = { tone: "accent", ["children"]: "右 Alt" };

  /** What the key of the sentence sets for itself, in `theme`. */
  const sentenceKey = (theme: ThemeId): Local => {
    const { container, unmount } = render(createElement(Keycap, KEY));
    const names = container.firstElementChild?.className ?? "";
    unmount();
    return Object.fromEntries(
      [...names.matchAll(/\[--([\w-]+):var\(--([\w-]+)\)\]/g)].map(([, name = "", from = ""]) => [
        name,
        value(theme, from),
      ]),
    );
  };

  // In 明亮 it was a black frame on a thick black base, and in 暗黑 a white one: the one heavy thing on
  // a page of thin lines.
  it.each(THEME_IDS)(
    "regression: the key of the sentence has a soft edge and a soft base in %s",
    (theme) => {
      const local = sentenceKey(theme);
      expect(Object.keys(local)).toContain("key-hue");
      const cap = rule("@utility keycap");
      const edge = /border: 1px solid ([^;]+);/.exec(cap)?.[1] ?? "";
      const base = /0 var\(--key-rise\) 0 0 (color-mix\([^;]+?\)\)),\n/.exec(cap)?.[1] ?? "";
      const panel = grounds(theme).panels[0] ?? "";
      for (const [what, line] of [
        ["edge", edge],
        ["base", base],
      ] as const) {
        const drawn = contrast(seen(theme, line, local, panel), panel);
        expect(drawn, `${theme} ${what} is seen`).toBeGreaterThan(1.12);
        expect(drawn, `${theme} ${what} is soft`).toBeLessThan(2.6);
      }
    },
  );

  // The accent itself is black there, or white.
  it.each([...FLAT])(
    "the key of the sentence stands on the ground of a selected item in %s",
    (theme) => {
      const lit = argumentsOf(rule("@utility keycap"), "linear-gradient");
      const face = split(lit)
        .slice(1)
        .map((end) => seen(theme, end, sentenceKey(theme), "#000000"));
      expect(face).toHaveLength(2);
      const nearest = Math.min(...face.map((c) => apart(c, color(theme, "accent-soft"))));
      expect(nearest, `${theme}: ${face.join(" to ")}`).toBeLessThan(0.03);
    },
  );

  it.each(THEME_IDS.filter((theme) => !FLAT.has(theme)))(
    "the key of the sentence is a shade of the accent in %s",
    (theme) => {
      expect(color(theme, "key-main-hue")).toBe(color(theme, "accent-fill"));
    },
  );

  it.each(THEME_IDS)(
    "an accent of the user's own colours the key of the sentence in %s",
    (theme) => {
      for (const accent of ACCENT_IDS.filter((id) => id !== "default" && id !== "ink"))
        expect(color(theme, "key-main-hue", accent), `${accent} × ${theme}`).toBe(
          color(theme, "accent-fill", accent),
        );
    },
  );

  // A key in the user's orange cast the blue shadow of the theme's own key.
  it("regression: the shadow of the key of the sentence goes with its hue in light", () => {
    const cast = value("light", "key-main-cast");
    expect(cast).toMatch(/^color-mix\(in srgb, var\(--key-main-hue\) \d+%, transparent\)$/);
    for (const accent of ACCENT_IDS) expect(value("light", "key-main-cast", accent)).toBe(cast);
  });

  it("less motion stops every animation, but for what only fades when it is the system that asks", () => {
    const own = tokens.indexOf('\n:root[data-reduce-motion="true"] *,');
    const system = tokens.indexOf('\n:root[data-reduce-motion="system"] :not([data-fades]),');
    expect(own).toBeGreaterThan(0);
    expect(system).toBeGreaterThan(own);
    const block = tokens.slice(own, tokens.indexOf("\n}", own));
    for (const what of ["*", "*::before", "*::after"])
      expect(block).toContain(`:root[data-reduce-motion="true"] ${what}`);
    for (const what of [":not([data-fades])", "*::before", "*::after"])
      expect(block).toContain(`:root[data-reduce-motion="system"] ${what}`);
    expect(block).toContain("animation: none !important;");
    expect(block).toContain("transition: none !important;");
  });

  // WebView2 goes on drawing the page of a window in the tray (`useWindowSeen`).
  it("the resting microphone holds its breath in a window that nobody sees", () => {
    expect(rule("\n:root[data-unseen] :is(.mic-halo, .mic-ripple)")).toContain(
      "animation-play-state: paused;",
    );
  });

  // Drawn in the ink of 明亮 and the white of 暗黑, the rings of the resting microphone were grey lines.
  it.each(THEME_IDS)("the resting microphone's rings have a colour in %s", (theme) => {
    expect(chroma(color(theme, "mic-pulse"))).toBeGreaterThan(60);
    for (const accent of ACCENT_IDS.filter((id) => id !== "default" && id !== "ink"))
      expect(color(theme, "mic-pulse", accent), `${accent} × ${theme}`).toBe(
        color(theme, "accent-fill", accent),
      );
    expect(rule("@utility mic-ripple")).toContain("var(--mic-pulse)");
  });

  it("a key goes down onto its own base, however high it stands", () => {
    const [down, base] = [
      /translateY\(calc\(var\(--key-rise\) - ([\d.]+)em\)\)/,
      /0 ([\d.]+)em 0 0 color-mix/,
    ].map((what) => what.exec(rule("@utility keycap-pressed"))?.[1]);
    expect(down).toBeDefined();
    expect(down).toBe(base);
  });

  it("the waveform, which reads no tokens, has the colours the theme gives the functions", () => {
    const names = ["talk", "translate", "ask", "polish"] as const;
    const own = Object.entries(THEME_HUES).flatMap(([theme, hues]) =>
      names.map((name) => ({ theme: theme as ThemeId, name, drawn: hues[name] })),
    );
    expect(own.length).toBeGreaterThan(0);
    for (const { theme, name, drawn } of own)
      expect(drawn, `${theme} ${name}`).toBe(color(theme, `fn-${name}`));
    // The other themes share one blue, violet and green, in a shade that reads on the pill.
    for (const theme of THEME_IDS.filter((id) => THEME_HUES[id] === undefined))
      for (const mode of MODES) {
        const bar = paletteFor("mode", mode, isDarkTheme(theme) ? "dark" : "light").base;
        const turn = lch(bar)[2] - lch(lab(color(theme, `fn-${mode}`)))[2];
        expect(Math.abs(turn), `${theme} ${mode}`).toBeLessThan(6);
      }
  });

  // Tailwind sorts the utilities, and put this one before `mode-card`, whose thin edge and shadow then
  // hid the edge of the running take's card.
  it("regression: the card of the running take only sets what the card is drawn with", () => {
    const live = rule("@utility mode-card-live").replace(/\/\*[\s\S]*?\*\//g, "");
    const set = [...live.slice(live.indexOf("{") + 1).matchAll(/^\s+([\w-]+):/gm)].map((m) => m[1]);
    expect(set.length).toBeGreaterThan(4);
    expect(set.filter((name) => !name?.startsWith("--"))).toEqual([]);
    for (const name of set) expect(CARD + rule("@utility tile-tinted")).toContain(`var(${name})`);
  });

  // A blue key and a blue microphone stood in the coral, the teal and the brown themes, and in the
  // black and white of 明亮.
  it.each(THEME_IDS)(
    "regression: the key of the sentence and the resting microphone go with the accent in %s, and read in each",
    (theme) => {
      const idle = /&\[data-state="idle"\] \{([^}]*)\}/.exec(rule("@utility mic-talk"))?.[1] ?? "";
      expect(declaration(idle, "mic-hue")).toBe("var(--accent-fill)");
      expect(declaration(idle, "mic-glyph")).toBe("var(--mic-on, var(--accent-text))");
      for (const accent of ACCENT_IDS) {
        const share = (name: string) => Number.parseFloat(value(theme, name, accent)) / 100;
        // An accent close to white is mixed in less, at rest only: the states have hues of their own.
        const own =
          accent === "default"
            ? ""
            : rule(`[data-accent="${accent}"] [data-theme="${theme}"]:not([data-accent])`);
        const atRest = (part: string) => {
          expect(declaration(own, `mic-${part}`), `${accent} × ${theme}`).toBeUndefined();
          expect(declaration(idle, `mic-rest-${part}`)).toBe(`var(--mic-idle-${part})`);
          expect(rule("@utility mic-ball")).toContain(
            `var(--mic-rest-${part}, var(--mic-${part}))`,
          );
          return (
            Number.parseFloat(
              declaration(own, `mic-idle-${part}`) ?? value(theme, `mic-${part}`, accent),
            ) / 100
          );
        };
        const hue = rgbOf(color(theme, "accent-fill", accent));
        const words = color(theme, "accent-text", accent);
        const on = value(theme, "mic-on");
        // The glyph spans the middle of the ball.
        const middle = [atRest("mid"), (atRest("mid") + atRest("bottom")) / 2];
        expect(
          lowest(
            on === "initial" ? words : on,
            middle.map((part) => over(hue, part, color(theme, "mic-base"))),
          ),
          `${accent} × ${theme} microphone`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          lowest(
            words,
            [share("key-lit"), share("key-main-shade")].map((part) =>
              over(rgbOf(color(theme, "key-main-hue", accent)), part, color(theme, "key-face")),
            ),
          ),
          `${accent} × ${theme} key`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

describe("text over the lights", () => {
  it.each(THEME_IDS)(
    "words keep 4.5:1 on the canvas, on the panels and inside them, in %s at every transparency",
    (theme) => {
      const { canvases, panels, inners } = grounds(theme);
      const solid = SOLID.map((role) => color(theme, role));
      for (const role of ["fg", "fg-muted"])
        expect(
          lowest(color(theme, role), [...solid, ...canvases, ...panels, ...inners]),
          `${theme} ${role}`,
        ).toBeGreaterThanOrEqual(4.5);
      // The faintest text (a caption, a unit) sits on panels and solid surfaces; a placeholder, in a
      // field on them, may fall a little under where the light is strongest.
      const faint = color(theme, "fg-subtle");
      expect(lowest(faint, [...solid, ...panels]), `${theme} fg-subtle`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(lowest(faint, inners), `${theme} placeholder`).toBeGreaterThanOrEqual(3.8);
    },
  );

  it.each(THEME_IDS)("the function colours read as words and as figures in %s", (theme) => {
    const { panels, inners } = grounds(theme);
    const surface = color(theme, "surface");
    for (const name of FUNCTIONS) {
      const soft = color(theme, `fn-${name}-soft`);
      expect(
        lowest(color(theme, `fn-${name}-text`), [
          soft,
          surface,
          color(theme, "inset"),
          ...panels,
          ...inners,
        ]),
        `${theme} ${name} text`,
      ).toBeGreaterThanOrEqual(4.5);
      // A small glyph on its own block or on a panel: 3:1.
      expect(
        lowest(color(theme, `fn-${name}-icon`), [soft, surface, ...panels]),
        `${theme} ${name} glyph`,
      ).toBeGreaterThanOrEqual(3);
    }
    // The outcomes under the names the components use.
    for (const [role, ground] of [
      ["ok-text", "ok-soft"],
      ["danger", "danger-soft"],
      ["warning", "warning-soft"],
      ["info", "info-soft"],
    ] as const)
      expect(
        lowest(color(theme, role), [surface, color(theme, ground)]),
        `${theme} ${role}`,
      ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_IDS)("the selected item and the pill read in %s", (theme) => {
    // A segment, a row of a menu, the current page: the accent's words on what marks them.
    expect(
      lowest(color(theme, "accent-text"), [color(theme, "segment-active")]),
      `${theme} segment`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      lowest(color(theme, "fg-muted"), [color(theme, "segment")]),
      `${theme} other segments`,
    ).toBeGreaterThanOrEqual(4.5);
    for (const role of ["pill-fg", "pill-muted"])
      expect(
        lowest(color(theme, role), [color(theme, "pill-bg")]),
        `${theme} ${role}`,
      ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_IDS)(
    "the block on a card of a function's colour is no hole in it in %s",
    (theme) => {
      // On a dark theme the bare block was darker than the card around it and read as a black square.
      const tint = Number.parseFloat(value(theme, "tile-tint")) / 100;
      for (const name of ["talk", "translate", "ask"]) {
        const glyph = color(theme, `fn-${name}-icon`);
        const block = over(rgbOf(color(theme, `fn-${name}`)), tint, value(theme, "float"));
        expect(contrast(glyph, block), `${theme} ${name} glyph`).toBeGreaterThanOrEqual(3);
        const card = color(theme, `fn-${name}-soft`);
        // Lighter than the card, or as light as it to the eye.
        expect(
          luminance(block) > luminance(card) || contrast(block, card) < 1.05,
          `${theme} ${name} block`,
        ).toBe(true);
      }
    },
  );

  it.each(THEME_IDS)("another application's black icon shows on a card in %s", (theme) => {
    // It has no ground of its own: a dark theme gives it one, a light theme shows it as it is.
    const ground = value(theme, "icon-ground");
    const { panels } = grounds(theme);
    const under = ground === "transparent" ? [color(theme, "surface"), ...panels] : [ground];
    expect(lowest("#000000", under)).toBeGreaterThanOrEqual(7);
    // Only on that ground is it drawn smaller.
    expect(value(theme, "icon-inset")).toBe(ground === "transparent" ? "0" : "1");
  });

  it.each(THEME_IDS)("the microphone's glyph reads on its ball in every state in %s", (theme) => {
    const share = (name: string) => Number.parseFloat(value(theme, name)) / 100;
    const ball = value(theme, "mic-base");
    for (const name of ["talk", "translate", "ask", "polish", "ok", "warn"]) {
      const on = value(theme, "mic-on");
      const glyph = on === "initial" ? color(theme, `fn-${name}-icon`) : on;
      const hue = rgbOf(color(theme, `fn-${name}`));
      // The glyph is 38 % of the ball's height, in its middle; the ground changes at 45 %.
      const middle = [
        lerp(share("mic-mid"), share("mic-top"), 0.31),
        share("mic-mid"),
        lerp(share("mic-mid"), share("mic-bottom"), 0.44),
      ];
      expect(
        lowest(
          glyph,
          middle.map((part) => over(hue, part, ball)),
        ),
        `${theme} ${name} mic`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(THEME_IDS)(
    "regression: the white glyph reads on the ball while recording in %s",
    (theme) => {
      const css = rule("@utility mic-ball-live");
      const gloss = Number.parseFloat(value(theme, "mic-gloss")) / 100;
      const solidAt = Number(/var\(--mic-live\) (\d+)%,/.exec(css)?.[1]) / 100;
      expect(css).toContain(
        "--mic-live: color-mix(in srgb, var(--mic-hue) var(--mic-solid), var(--mic-deep));",
      );
      for (const mode of ["talk", "translate", "ask"]) {
        const hue = rgbOf(color(theme, `fn-${mode}`));
        expect(declaration(rule(`@utility mic-${mode}`), "mic-deep")).toBe(
          `var(--fn-${mode}-deep)`,
        );
        const share = Number.parseFloat(value(theme, "mic-solid")) / 100;
        const solid = over(hue, share, color(theme, `fn-${mode}-deep`));
        // The glyph is 38 % of the ball's height, in its middle: its top is on the lightest ground.
        const top = over(
          rgbOf(solid),
          Math.min(1, 0.31 / solidAt),
          over([255, 255, 255], gloss, solid),
        );
        expect(
          lowest("#ffffff", [top, solid]),
          `${theme} recording, ${mode}`,
        ).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it.each(THEME_IDS)("the words on a card read while its take runs in %s", (theme) => {
    for (const name of ["talk", "translate", "ask"])
      for (const words of ["fg", "fg-muted"])
        expect(
          contrast(color(theme, words), color(theme, `fn-${name}-soft`)),
          `${theme} ${name} ${words}`,
        ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_IDS)("a keycap's letters read on its face in every tone in %s", (theme) => {
    const share = (name: string) => Number.parseFloat(value(theme, name)) / 100;
    for (const [words, hue] of [
      ["fg", "key-hue"],
      ["danger", "fn-danger"],
      ["fn-talk-text", "fn-talk"],
      ["fn-translate-text", "fn-translate"],
      ["fn-ask-text", "fn-ask"],
    ] as const) {
      const face = [share("key-lit"), share("key-shade")].map((part) =>
        over(rgbOf(color(theme, hue)), part, color(theme, "key-face")),
      );
      expect(lowest(color(theme, words), face), `${theme} ${words}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

const appearance = {
  theme: "light",
  accent: "default",
  density: "default",
  fontSizePx: 14,
  glassTransparency: GLASS_TRANSPARENCY_DEFAULT,
  reduceMotion: false,
} as const;

describe("the ink pill", () => {
  const ink = rule("@utility pill-ink-tokens");
  const inkOf = (name: string): string =>
    (declaration(ink, name) ?? color("glass_dark", name)).toLowerCase();
  /** Every colour its two surfaces run through. */
  const surfaces = ["pill-ink", "pill-ink-box"].map((name) => [
    ...new Set(rule(`@utility ${name}`).match(/#[0-9a-f]{6}/g)),
  ]);

  it("is nearly black in every theme, and its words and marks read on it", () => {
    for (const [capsule = "", ...rest] of surfaces) {
      expect(luminance(capsule)).toBeLessThan(0.01);
      expect(rest.length).toBeGreaterThan(0);
    }
    const under = [inkOf("float"), ...surfaces.flat()];
    for (const name of ["fg", "pill-muted"])
      expect(lowest(inkOf(name), under), `${name} on ink`).toBeGreaterThanOrEqual(4.5);
    for (const name of FUNCTIONS) {
      const soft = declaration(ink, `fn-${name}-soft`) ?? "";
      expect(soft, `${name} has a tint of its own on ink`).toMatch(HEX);
      expect(
        lowest(inkOf(`fn-${name}-text`), [soft, ...under]),
        `${name} text`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        lowest(inkOf(`fn-${name}-icon`), [soft, ...under]),
        `${name} glyph`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("stands in for every token the pill reads from its theme", () => {
    const names = (block: string) => [...block.matchAll(/\s--([a-z-]+):/g)].map((m) => m[1] ?? "");
    expect(names(ink)).toEqual(expect.arrayContaining(names(rule("@utility pill-tokens"))));
  });
});

describe("the app mark", () => {
  it.each(THEME_IDS)("has the colours of a light or a dark interface in %s", (theme) => {
    const { tile, mark } = isDarkTheme(theme) ? LOGO_COLORS.dark : LOGO_COLORS.light;
    expect([color(theme, "logo-tile"), color(theme, "logo-mark")]).toEqual([tile, mark]);
  });
});

describe("theme helpers", () => {
  it("resolves follow-system and writes data attributes on <html>", () => {
    const warm = { theme: "warm", system_theme_pair: "glass" } as const;
    expect(resolveTheme({ ...warm, follow_system_theme: false }, true)).toBe("warm");
    // Following the system switches between the two themes of the chosen pair.
    for (const pair of SYSTEM_THEME_PAIRS) {
      const following = { ...warm, follow_system_theme: true, system_theme_pair: pair };
      expect(resolveTheme(following, true)).toBe(SYSTEM_THEMES[pair].dark);
      expect(resolveTheme(following, false)).toBe(SYSTEM_THEMES[pair].light);
    }
    expect(THEME_IDS.filter(isDarkTheme)).toEqual([
      "dark",
      "glass_dark",
      "dusk",
      "deepsea",
      "graphite",
    ]);
    applyTheme("graphite");
    expect(document.documentElement.dataset.theme).toBe("graphite");
    expect(readTheme()).toBe("graphite");
    const style = document.documentElement.style;
    applyAppearance({
      theme: "dark",
      accent: "green",
      density: "compact",
      fontSizePx: 40,
      glassTransparency: 100,
      reduceMotion: true,
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("green");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(document.documentElement.dataset.reduceMotion).toBe("true");
    expect(style.getPropertyValue("--ui-font-size")).toBe(`${FONT_SIZE_MAX}px`);
    expect(Number(style.getPropertyValue("--type-scale"))).toBeCloseTo(FONT_SIZE_MAX / 14, 3);
    expect(Number(style.getPropertyValue("--glass-k"))).toBeCloseTo(0.5 / 0.7, 3);
    // The system asked for it: what only fades goes on (`data-fades`).
    applyAppearance({ ...appearance, reduceMotion: "system" });
    expect(document.documentElement.dataset.reduceMotion).toBe("system");
    applyAppearance(appearance);
    expect(document.documentElement.dataset.reduceMotion).toBe("false");
    expect(document.documentElement.dataset.accent).toBe("default");
    expect(style.getPropertyValue("--ui-font-size")).toBe("14px");
    expect(style.getPropertyValue("--type-scale")).toBe("1");
    expect(style.getPropertyValue("--glass-k")).toBe("1");
    document.documentElement.dataset.theme = "sepia";
    expect(readTheme()).toBe("light");
    delete document.documentElement.dataset.theme;
    expect(readTheme()).toBe("light");
    expect(isThemeId("dark")).toBe(true);
    expect(isThemeId("x")).toBe(false);
    expect(isAccentId("purple")).toBe(true);
    expect(isAccentId("red")).toBe(false);
    expect(isAccentId(undefined)).toBe(false);
  });

  it("a panel's opacity runs from 0.90 at transparency 0 to 0.50 at 100, 0.70 in the middle", () => {
    const panel = layers(value("glass", "panel"))[0]?.alpha ?? 0;
    for (const [transparency, opacity] of [
      [0, 0.9],
      [50, 0.7],
      [100, 0.5],
    ] as const)
      expect(panel * glassFactor(transparency)).toBeCloseTo(opacity, 3);
    expect(GLASS_TRANSPARENCY_DEFAULT).toBe(50);
    expect([-5, 130, 33.4, Number.NaN, "60", undefined].map(clampGlassTransparency)).toEqual([
      0, 100, 33, 50, 50, 50,
    ]);
  });

  it("floats the pill and the toasts in the dark theme of a light glass pair, and in the page's own theme otherwise", () => {
    expect(THEME_IDS.map((theme) => floatingTheme(theme))).toEqual([
      "light",
      "dark",
      "glass_dark",
      "glass_dark",
      "dusk",
      "dusk",
      "deepsea",
      "deepsea",
      "warm",
      "graphite",
    ]);
  });

  it("draws the pill in the page's own theme, or in the light or dark one of its pair", () => {
    expect(THEME_IDS.map((theme) => overlayTheme(theme, "auto"))).toEqual([...THEME_IDS]);
    expect(THEME_IDS.map((theme) => overlayTheme(theme, "dark"))).toEqual([
      "dark",
      "dark",
      "glass_dark",
      "glass_dark",
      "dusk",
      "dusk",
      "deepsea",
      "deepsea",
      "dark",
      "graphite",
    ]);
    expect(THEME_IDS.map((theme) => overlayTheme(theme, "light"))).toEqual([
      "light",
      "light",
      "glass",
      "glass",
      "dawn",
      "dawn",
      "mint",
      "mint",
      "warm",
      "light",
    ]);
    expect(new Set(THEME_IDS.map((theme) => overlayTheme(theme, "ink")))).toEqual(
      new Set(["glass_dark"]),
    );
  });

  it("reads system preferences defensively", () => {
    expect(systemPrefersDark({})).toBe(false);
    expect(systemPrefersDark({ matchMedia: () => ({ matches: true }) as MediaQueryList })).toBe(
      true,
    );
    expect(
      systemPrefersReducedMotion({ matchMedia: () => ({ matches: true }) as MediaQueryList }),
    ).toBe(true);
    expect(systemPrefersReducedMotion({})).toBe(false);
    expect(typeof systemPrefersDark()).toBe("boolean");
    expect(typeof systemPrefersReducedMotion()).toBe("boolean");
  });
});

describe("cursor", () => {
  const base = tokens.slice(tokens.indexOf("@layer base"));
  const selectorsOf = (cursor: string) =>
    new RegExp(`:where\\(([^{}]*)\\)\\s*\\{\\s*cursor:\\s*${cursor};`, "s").exec(base)?.[1] ?? "";

  it("regression: every control shows the hand cursor and a disabled one the not-allowed cursor, since Tailwind v4 leaves buttons on the arrow", () => {
    const pointer = selectorsOf("pointer");
    for (const selector of [
      "button",
      "select",
      "summary",
      "a[href]",
      "label[for]",
      '[role="button"]',
      '[role="tab"]',
      '[role="option"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="checkbox"]',
      '[role="menuitem"]',
    ])
      expect(pointer).toContain(selector);
    expect(base).toMatch(
      /:where\(button, select, input, textarea\):disabled,\s*:where\(\[aria-disabled="true"\]\)\s*\{\s*cursor:\s*not-allowed;/,
    );
  });
});
