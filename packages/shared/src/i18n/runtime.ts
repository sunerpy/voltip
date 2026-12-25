// Locale resolution, key paths and interpolation. Every dictionary implements Messages.
import { CARDINALS, LANGUAGES, LOCALES, type Locale } from "./catalog.generated";
import type { PluralForms } from "./definition";
import type { LocaleSetting } from "../schema";

export { LOCALES, type Locale };
export function localeFormat(locale: Locale) {
  return LANGUAGES[locale];
}

export type { PluralForms } from "./definition";

export type MessageLeaf = string | PluralForms;
export interface MessageTree {
  [key: string]: MessageLeaf | MessageTree;
}

/** Dot-joined paths to every leaf of a message tree (`shell.nav.home`). */
export type LeafPaths<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends MessageLeaf
    ? `${Prefix}${K}`
    : T[K] extends MessageTree
      ? LeafPaths<T[K], `${Prefix}${K}.`>
      : never;
}[keyof T & string];

export type Params = Readonly<Record<string, string | number>>;

// Same order as Language::for_language: match the script or region first, then the
// base language. A private-use extension does not select a different UI.
const systemLanguages = new Map<string, Locale>();
for (const tag of LOCALES) {
  for (const key of [tag, ...LANGUAGES[tag].aliases]) systemLanguages.set(key.toLowerCase(), tag);
}

export function resolveLocale(setting: LocaleSetting, navigatorLanguage: string): Locale {
  if (setting !== "system")
    return LOCALES.find((tag) => LANGUAGES[tag].setting === setting) ?? "en";
  let tag = navigatorLanguage
    .trim()
    .toLowerCase()
    .replaceAll("_", "-")
    .replace(/[.@].*$/, "");
  while (tag.length > 0) {
    const found = systemLanguages.get(tag);
    if (found !== undefined) return found;
    const end = tag.lastIndexOf("-");
    if (end < 0) break;
    tag = tag.slice(0, end);
  }
  return "en";
}

/** BCP 47 tag for Intl formatters. */
export function intlTag(locale: Locale): string {
  return LANGUAGES[locale].intl;
}

export function isPlural(leaf: MessageLeaf): leaf is PluralForms {
  return typeof leaf !== "string";
}

/** The generated CLDR rules expect an unsigned count. Hermes lacks Intl.PluralRules. */
export function pluralForm(locale: Locale, n: number): keyof PluralForms {
  return CARDINALS[locale](Math.abs(n));
}

const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
/** `127.0.0.1:11434`: a host name written in digits. */
const ADDRESS = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/;

/** A Chinese character meets a Latin letter: the two are set apart by a space. */
function needsSpace(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false;
  return (HAN.test(left) && LATIN.test(right)) || (LATIN.test(left) && HAN.test(right));
}

/** `interpolate("{n} 条 · {name}", { n: 3, name: "x" })` → `3 条 · x`; unknown names stay as is. A
 *  Latin value put straight against Chinese text gets a space there (`由{name}润色` →
 *  `由 Groq 润色`), and so does an address in digits; a count does not. One message serves Chinese
 *  names and Latin ones. */
export function interpolate(template: string, params: Params | undefined): string {
  if (params === undefined) return template;
  return template.replaceAll(/\{(\w+)\}/g, (match, name: string, at: number) => {
    const value = params[name];
    if (value === undefined) return match;
    const text = String(value);
    // The characters beside the seams; `Array.from` keeps a character outside the BMP whole.
    const before = Array.from(template.slice(Math.max(0, at - 2), at)).at(-1);
    const after = Array.from(template.slice(at + match.length, at + match.length + 2))[0];
    // An address stands in the sentence as a host name does, so its digits count as letters.
    const chars = ADDRESS.test(text) ? ["a"] : Array.from(text);
    return `${needsSpace(before, chars[0]) ? " " : ""}${text}${needsSpace(chars.at(-1), after) ? " " : ""}`;
  });
}

/** Sentences of one paragraph, each a message of its own: a full-width mark needs no space after it. */
export function joinSentences(...sentences: readonly string[]): string {
  return sentences.reduce(
    (text, next) => `${text}${/[。！？；：，、]$/u.test(text) ? "" : " "}${next}`,
  );
}

/** Walk `tree` along `path`; `undefined` when a segment is missing or lands on a subtree. */
export function lookup(tree: MessageTree, path: string): MessageLeaf | undefined {
  let cursor: MessageLeaf | MessageTree | undefined = tree;
  for (const segment of path.split(".")) {
    if (cursor === undefined || typeof cursor === "string" || isPluralLike(cursor))
      return undefined;
    cursor = cursor[segment];
  }
  if (cursor === undefined || (typeof cursor !== "string" && !isPluralLike(cursor)))
    return undefined;
  return cursor;
}

function isPluralLike(value: MessageTree | PluralForms): value is PluralForms {
  return typeof value.one === "string" && typeof value.other === "string";
}

/** Every leaf path of a tree in declaration order; the dictionaries are compared with this in tests. */
export function leafPaths(tree: MessageTree, prefix = ""): string[] {
  return [...collectLeafPaths(tree, prefix)];
}

function* collectLeafPaths(tree: MessageTree, prefix: string): Generator<string> {
  for (const [key, value] of Object.entries(tree)) {
    const path = `${prefix}${key}`;
    if (typeof value === "string" || isPluralLike(value)) yield path;
    else yield* collectLeafPaths(value, `${path}.`);
  }
}

/** Resolve one message: pick the plural form from `params.n`, then interpolate. A missing key
 *  returns the key itself so a typo is visible on screen instead of blank. */
export function format(
  locale: Locale,
  tree: MessageTree,
  key: string,
  params: Params | undefined,
): string {
  const leaf = lookup(tree, key);
  if (leaf === undefined) return key;
  if (isPlural(leaf)) {
    const n = params?.n;
    const form = typeof n === "number" ? pluralForm(locale, n) : "other";
    return interpolate(leaf[form] ?? leaf.other, params);
  }
  return interpolate(leaf, params);
}
