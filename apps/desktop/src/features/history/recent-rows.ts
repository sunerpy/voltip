import { startOfDay } from "@voltip/shared";
import { type RefObject, useLayoutEffect, useState } from "react";

/** A row of the home page's recent results, and the heading of each day they are grouped by. */
export const RECENT_ROW_SELECTOR = "[data-recent-row]";
export const RECENT_DAY_SELECTOR = "[data-recent-day]";

export interface RowFit {
  /** Available height inside the recent list, excluding padding, in px. */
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
 *  shell's `<main>` on the history page). */
export function scrollArea(page: HTMLElement): HTMLElement | null {
  for (let el = page.parentElement; el !== null; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
  }
  return page.parentElement;
}

/** `starts` of `rowsThatFit`: whether each of the entries, newest first, opens a new day. */
export function dayStarts(entries: readonly { at_ms: number }[]): boolean[] {
  return entries.map(
    (entry, i) => i === 0 || startOfDay(entry.at_ms) !== startOfDay(entries[i - 1]?.at_ms ?? 0),
  );
}

/** CSS sizes the scrollport independently of its contents. Measure that viewport and
 *  the two fixed-size parts of a collapsed result. Rounding down by a spare pixel
 *  keeps fractional row heights from introducing a scrollbar on the last row. */
export function useRowsThatFit(
  list: RefObject<HTMLElement | null>,
  min: number,
  starts: readonly boolean[],
): number {
  const [rows, setRows] = useState(min);
  // State updates can supply a fresh array without changing the day boundaries.
  const days = starts.map((opens) => (opens ? "1" : "0")).join("");
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || !days) return undefined;
    const opens = Array.from(days, (day) => day === "1");
    const height = (selector: string) =>
      Math.ceil(box.querySelector(selector)?.getBoundingClientRect().height ?? 0);
    const measure = () => {
      const padding = Number.parseFloat(getComputedStyle(box).paddingBottom) || 0;
      setRows(
        rowsThatFit({
          budget: Math.floor(box.clientHeight - padding) - 1,
          row: height(RECENT_ROW_SELECTOR),
          heading: height(RECENT_DAY_SELECTOR),
          starts: opens,
          min,
        }),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const selector of [RECENT_ROW_SELECTOR, RECENT_DAY_SELECTOR]) {
      const el = box.querySelector(selector);
      if (el) observer.observe(el);
    }
    return () => {
      observer.disconnect();
    };
  }, [list, min, days]);
  // Supply enough rows to measure on the first render after an empty history.
  return Math.max(min, rows);
}
