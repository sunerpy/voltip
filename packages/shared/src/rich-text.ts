// The formatting an answer may have (docs/dictation.md §39.3): headings, lists, bold, inline code,
// code blocks and links. It is read into plain data, which `RichText` (`@voltip/ui`) draws as
// elements; nothing is ever treated as HTML, and what this does not know stays in the text as it was
// written.
import type { HistoryEntry } from "./schema";

/** A piece of a line. */
export type RichInline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold"; children: readonly RichInline[] }
  | { kind: "link"; url: string; children: readonly RichInline[] };

export type RichBlock =
  /** `text` keeps its line breaks. */
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; text: string }
  | { kind: "list"; start: number | undefined; items: readonly RichItem[] };

export interface RichItem {
  text: string;
  /** What is indented under it. */
  children: readonly RichBlock[];
}

/** Only these open in the browser. */
const WEB = /^https?:$/;

/** The address of a link as the browser gets it, or `undefined` when it is not a web address: a
 *  model may write anything into the brackets. */
export function webLink(url: string): string | undefined {
  try {
    const link = new URL(url);
    return WEB.test(link.protocol) && link.hostname.length > 0 ? link.href : undefined;
  } catch {
    return undefined;
  }
}

/** Inline code, bold, a link: whichever comes first in the text. The address may have one level of
 *  brackets, as an encyclopaedia's do. */
const INLINE =
  /(?<tick>`+)(?<code>[^`]|[^`].*?[^`])\k<tick>(?!`)|\*\*(?<bold>[^\s*](?:.*?[^\s*])?)\*\*|\[(?<label>[^\][]+)\]\((?<url>[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\)/;

export function parseInline(text: string): RichInline[] {
  const parts: RichInline[] = [];
  const say = (more: string): void => {
    const last = parts.at(-1);
    if (more.length === 0) return;
    if (last?.kind === "text") last.text += more;
    else parts.push({ kind: "text", text: more });
  };
  let rest = text;
  for (let match = INLINE.exec(rest); match !== null; match = INLINE.exec(rest)) {
    const { code, bold, label, url } = match.groups ?? {};
    const href = url === undefined ? undefined : webLink(url);
    say(rest.slice(0, match.index));
    if (code !== undefined) parts.push({ kind: "code", text: code.trim() });
    else if (bold !== undefined) parts.push({ kind: "bold", children: parseInline(bold) });
    else if (href !== undefined && label !== undefined)
      parts.push({ kind: "link", url: href, children: parseInline(label) });
    // Not a web address: the source, so that nothing it says is hidden.
    else say(match[0]);
    rest = rest.slice(match.index + match[0].length);
  }
  say(rest);
  return parts;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const ITEM = /^(\s*)(?:[-*+•]|(\d{1,9})[.)])\s+(\S.*)$/;

const indentOf = (line: string): number =>
  (/^\s*/.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length;
const blank = (line: string | undefined): boolean => line === undefined || line.trim() === "";

export function parseRichText(text: string): RichBlock[] {
  return blocksOf(text.replaceAll("\r\n", "\n").split("\n"));
}

function blocksOf(lines: readonly string[]): RichBlock[] {
  const blocks: RichBlock[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const fence = FENCE.exec(line)?.[1];
    const heading = HEADING.exec(line);
    if (fence !== undefined) {
      flush();
      const [code, next] = fenced(lines, i, fence);
      blocks.push({ kind: "code", text: code });
      i = next;
    } else if (heading !== null && (heading[2] ?? "").length > 0) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
      i += 1;
    } else if (ITEM.test(line)) {
      flush();
      const [list, next] = listAt(lines, i);
      blocks.push(list);
      i = next;
    } else {
      if (blank(line)) flush();
      else paragraph.push(line);
      i += 1;
    }
  }
  flush();
  return blocks;
}

/** The code between two fences, without the indent the fences have; one that is never closed runs to
 *  the end. */
function fenced(lines: readonly string[], at: number, fence: string): [string, number] {
  const indent = indentOf(lines[at] ?? "");
  const mark = fence[0] ?? "`";
  const code: string[] = [];
  let i = at + 1;
  for (; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const inner = line.trim();
    if (inner.length >= fence.length && inner === mark.repeat(inner.length))
      return [code.join("\n"), i + 1];
    code.push(indentOf(line) >= indent ? line.slice(indent) : line.trimStart());
  }
  return [code.join("\n"), i];
}

/** The list that starts at `at`: its items, with what is indented deeper than an item under it. A
 *  gap between two items does not end it; a line that is not indented does. */
function listAt(lines: readonly string[], at: number): [RichBlock, number] {
  const base = indentOf(lines[at] ?? "");
  const number = ITEM.exec(lines[at] ?? "")?.[2];
  const deeper = (line: string): boolean => indentOf(line) > base + 1;
  const items: RichItem[] = [];
  let i = at;
  for (;;) {
    const line = lines[i] ?? "";
    const item = ITEM.exec(line);
    const next = item !== null && !deeper(line) && indentOf(line) >= base;
    if (!next || (item[2] === undefined) !== (number === undefined)) break;
    let end = i + 1;
    // Up to the last line that belongs to the item: a gap does only when an indented line follows.
    for (let k = end; k < lines.length; k++) {
      const under = lines[k] ?? "";
      if (blank(under)) continue;
      if (!deeper(under)) break;
      end = k + 1;
    }
    const under = lines.slice(i + 1, end).map((l) => l.replace(/^\s+/, " ".repeat(indentOf(l))));
    const own = under.findIndex((l) => blank(l) || ITEM.test(l) || FENCE.test(l));
    const text = own < 0 ? under : under.slice(0, own);
    const rest = own < 0 ? [] : under.slice(own);
    const least = Math.min(...rest.filter((l) => !blank(l)).map(indentOf));
    items.push({
      text: [item[3] ?? "", ...text.map((l) => l.trim())].join("\n"),
      children: rest.length === 0 ? [] : blocksOf(rest.map((l) => l.slice(least))),
    });
    // The next item, past the gap before it.
    i = end;
    while (i < lines.length && blank(lines[i])) i += 1;
    if (i >= lines.length) break;
  }
  return [{ kind: "list", start: number === undefined ? undefined : Number(number), items }, i];
}

const inlineWords = (parts: readonly RichInline[]): string =>
  parts.map((part) => ("children" in part ? inlineWords(part.children) : part.text)).join("");

function blockWords(block: RichBlock): string[] {
  if (block.kind === "code") return [block.text];
  if (block.kind !== "list") return [inlineWords(parseInline(block.text))];
  const { start, items } = block;
  return items.flatMap((item, i) => [
    ...(start === undefined ? [] : [`${start + i}.`]),
    inlineWords(parseInline(item.text)),
    ...item.children.flatMap(blockWords),
  ]);
}

/** An answer's words on one line, without the marks that format them; a numbered list keeps its
 *  numbers. */
export function plainText(text: string): string {
  return parseRichText(text).flatMap(blockWords).join(" ").replace(/\s+/g, " ").trim();
}

/** Whether an entry's text is an answer, which may be formatted. A text written for the selection's
 *  place is not: its record keeps the selection. */
export function isAnswer({ kind, edit }: Pick<HistoryEntry, "kind" | "edit">): boolean {
  return kind === "ask" && edit === undefined;
}

/** Whether an entry was made from something said or recorded. The translation of selected text
 *  (docs/dictation.md §39.11) was not: it has no recording, no length and no speech model. */
export function wasSpoken({ kind }: Pick<HistoryEntry, "kind">): boolean {
  return kind !== "translate_selection";
}

/** An entry's text as a list shows it, on a line or two. */
export function entryPreview(entry: Pick<HistoryEntry, "kind" | "edit" | "text">): string {
  return isAnswer(entry) ? plainText(entry.text) : entry.text;
}

/** The start of an entry's text, as the question before it is deleted names it. */
export function entryExcerpt(entry: Pick<HistoryEntry, "kind" | "edit" | "text">): string {
  const text = entryPreview(entry);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}
