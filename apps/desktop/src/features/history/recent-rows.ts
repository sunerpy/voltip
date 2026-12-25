import { startOfDay } from "@voltip/shared";
import { type RefObject, useLayoutEffect, useState } from "react";

/** A row of the home page's recent results, and the heading of each day they are grouped by. */
export const RECENT_ROW_SELECTOR = "[data-recent-row]";
export const RECENT_DAY_SELECTOR = "[data-recent-day]";

export interface RowFit {
  /** The height the list may take before the page runs past the bottom of its scroll area, in
   *  px: the scroll area less everything else on the page. */
  budget: number;
  /** One row's height and one day heading's, in px; 0 before anything is laid out. */
  row: number;
  heading: number;
  /** For each entry the list could show, newest first, whether it opens a new day (and brings that
   *  day's heading with it). */
  starts: readonly boolean[];
  /** The fewest rows to show, as long as there are that many. */
  min: number;
}

/** How many of the newest entries the home page's recent results show, so that a tall window has no
 *  large blank space under the list: as many rows, with the heading of every day they open, as the
 *  list's share of the window holds, but never under `min` (or all there are, when there are fewer)
 *  and never more than there are. Without a layout to measure, `min`.
 *
 *  The answer depends on the window and the entries, never on the rows on screen, so showing them
 *  cannot change it. Counting on from the rows shown made a maximized window flicker for ever
 *  between N and N + 1 rows when row N + 1 opened a new day: its heading pushed the page past the
 *  bottom, the row went, the heading with it, and there was room again. */
export function rowsThatFit({ budget, row, heading, starts, min }: RowFit): number {
  const fewest = Math.min(min, starts.length);
  if (!(row > 0) || !Number.isFinite(budget)) return fewest;
  let used = 0;
  let fit = 0;
  for (const opens of starts) {
    used += row + (opens ? heading : 0);
    if (used > budget) break;
    fit += 1;
  }
  return Math.max(fewest, fit);
}

/** The element whose content scrolls the page: the nearest ancestor that scrolls vertically (the
 *  shell's `<main>`; the history page measures it too). */
export function scrollArea(page: HTMLElement): HTMLElement | null {
  for (let el = page.parentElement; el !== null; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
  }
  return page.parentElement;
}

const height = (el: Element | null | undefined) => el?.getBoundingClientRect().height ?? 0;

/** The boxes `useRowsThatFit` measures. */
export interface RecentBoxes {
  page: RefObject<HTMLElement | null>;
  /** The card around the list. */
  card: RefObject<HTMLElement | null>;
  list: RefObject<HTMLElement | null>;
  /** The column beside the card, or under it in a narrow window. */
  aside: RefObject<HTMLElement | null>;
}

/** What a stretched column gained: the room of its parts that grow (`data-grow`) over the least they
 *  have by themselves. */
function stretched(column: Element): number {
  return [...column.querySelectorAll("[data-grow]")].reduce(
    (sum, el) =>
      sum + Math.max(0, height(el) - (Number.parseFloat(getComputedStyle(el).minHeight) || 0)),
    0,
  );
}

const pad = (el: Element) => Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;

/** The height the list may take: down to where the page ends in the window, or, in a window too
 *  short for that, down to where the column beside the card ends, so that neither column stops
 *  long before the other. The two columns are stretched to one height, so what the other one gained
 *  by that does not count: nothing in it depends on how tall the list is now. */
function listBudget(
  area: HTMLElement,
  root: HTMLElement,
  box: Element,
  side: Element | null,
  list: Element,
): number {
  const page = root.getBoundingClientRect();
  const own = box.getBoundingClientRect();
  const top = list.getBoundingClientRect().top;
  const beside = side?.getBoundingClientRect();
  const under = pad(box);
  // Beside the card, or under it: what is under the card counts against the window.
  const stacked = beside !== undefined && beside.height > 0 && beside.top >= own.bottom;
  const below = page.bottom - (stacked ? own.bottom : Math.max(own.bottom, beside?.bottom ?? 0));
  const window = area.clientHeight - (top - page.top) - under - below;
  if (stacked || side === null || beside === undefined) return window;
  return Math.max(window, beside.bottom - stretched(side) - top - under);
}

/** `starts` of `rowsThatFit`: whether each of the entries, newest first, opens a new day. */
export function dayStarts(entries: readonly { at_ms: number }[]): boolean[] {
  return entries.map(
    (entry, i) => i === 0 || startOfDay(entry.at_ms) !== startOfDay(entries[i - 1]?.at_ms ?? 0),
  );
}

/** `rowsThatFit` for the list `list`, measured once the page is there and again whenever the window, the
 *  scroll area or anything on the page changes size. The heights are rounded up and the budget
 *  down, with a pixel to spare: a page that ran a fraction of a pixel past the bottom would bring up
 *  a scroll bar, whose width could rewrap the page and start over.
 *
 *  For the component that renders the page itself: one inside it would run before the page has its
 *  ref, with nothing to measure and nothing to observe. */
export function useRowsThatFit(
  { page, card, list, aside }: RecentBoxes,
  min: number,
  starts: readonly boolean[],
): number {
  const [rows, setRows] = useState(() => Math.min(min, starts.length));
  // The days the entries open, as a value: a new array every render must not measure again.
  const days = starts.map((opens) => (opens ? "1" : "0")).join("");
  useLayoutEffect(() => {
    const root = page.current;
    const area = root === null ? null : scrollArea(root);
    if (root === null || area === null) return undefined;
    const opens = Array.from(days, (day) => day === "1");
    const measure = () => {
      const box = list.current;
      const around = card.current;
      if (box === null || around === null) return;
      setRows(
        rowsThatFit({
          budget: Math.floor(listBudget(area, root, around, aside.current, box)) - 1,
          row: Math.ceil(height(box.querySelector(RECENT_ROW_SELECTOR))),
          heading: Math.ceil(height(box.querySelector(RECENT_DAY_SELECTOR))),
          starts: opens,
          min,
        }),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(root);
    if (aside.current !== null) observer.observe(aside.current);
    return () => {
      observer.disconnect();
    };
  }, [page, card, list, aside, min, days]);
  return rows;
}
