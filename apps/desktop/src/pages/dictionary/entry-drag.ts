import { type DictionaryEntry } from "@voltip/shared";
import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";

interface Gesture {
  handle: HTMLButtonElement;
  pointer: number;
  table: HTMLTableElement;
  active: HTMLTableRowElement;
  entries: DictionaryEntry[];
  start: number;
  y: number;
  from: number;
  to: number;
  scroller: HTMLElement;
  scroll: number;
  rows: HTMLTableRowElement[];
  head: number;
  dragging: boolean;
  frame?: number;
}

/** Use untransformed row positions. Unlike a list of fixed-size cells, a word with
 * many forms can span several lines. The other rows move by the dragged row's height. */
function place(d: Gesture) {
  const box = d.scroller.getBoundingClientRect();
  const speed = d.y < box.top + d.head + 24 ? -8 : d.y > box.bottom - 24 ? 8 : 0;
  const old = d.scroller.scrollTop;
  if (speed) d.scroller.scrollTop += speed;
  const { active } = d;
  const first = d.rows[0];
  const last = d.rows.at(-1);
  if (!first || !last) return;
  const raw = d.y - d.start + d.scroller.scrollTop - d.scroll;
  const low = first.offsetTop - active.offsetTop;
  const high = last.offsetTop + last.offsetHeight - active.offsetTop - active.offsetHeight;
  const dy = Math.min(high, Math.max(low, raw));
  const top = active.offsetTop + dy;
  const h = active.offsetHeight;
  let to = d.from;
  for (const [i, row] of d.rows.entries()) {
    const centre = row.offsetTop + row.offsetHeight / 2;
    if (i < d.from && top < centre) to = Math.min(to, i);
    if (i > d.from && top + h > centre) to = i;
  }
  if (to !== d.to) {
    for (const [i, row] of d.rows.entries()) {
      const shift = d.from < i && i <= to ? -h : to <= i && i < d.from ? h : 0;
      row.style.transform = shift ? "translateY(" + String(shift) + "px)" : "";
    }
    d.to = to;
  }
  active.style.transform = "translateY(" + String(dy) + "px)";
  if (old !== d.scroller.scrollTop) d.frame = requestAnimationFrame(() => place(d));
}

function finish(d: Gesture) {
  if (d.frame !== undefined) cancelAnimationFrame(d.frame);
  if (d.dragging) {
    for (const row of d.rows) row.style.transform = "";
    delete d.active.dataset.dragging;
    delete d.table.dataset.sorting;
  }
  if (d.handle.hasPointerCapture?.(d.pointer)) d.handle.releasePointerCapture(d.pointer);
}

export function useEntryDrag(
  entries: DictionaryEntry[],
  disabled: boolean,
  move: (from: number, to: number, handle: HTMLButtonElement) => void,
) {
  const gesture = useRef<Gesture | undefined>(undefined);
  const moved = useRef(false);
  const cancel = useCallback(() => {
    const d = gesture.current;
    gesture.current = undefined;
    if (d) finish(d);
  }, []);
  // A new snapshot or a filter can remove the rows under an ongoing drag.
  useLayoutEffect(() => {
    const d = gesture.current;
    if (d && (disabled || d.entries !== entries)) cancel();
  }, [entries, disabled, cancel]);

  useLayoutEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && gesture.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      cancel();
    };
  }, [cancel]);
  return {
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (disabled || e.button !== 0 || gesture.current) return;
      const handle = e.currentTarget;
      const table = handle.closest("table");
      const body = table?.tBodies[0];
      const row = handle.closest("tr");
      const scroller = handle.closest<HTMLElement>(".vocab-scroll");
      if (!table || !body || !row || !scroller) return;
      moved.current = false;
      const from = row.sectionRowIndex;
      if (!entries[from]) return;
      gesture.current = {
        pointer: e.pointerId,
        active: row,
        table,
        entries,
        handle,
        scroller,
        scroll: scroller.scrollTop,
        from,
        to: from,
        rows: Array.from(body.rows),
        head: table.tHead?.offsetHeight ?? 0,
        start: e.clientY,
        y: e.clientY,
        dragging: false,
      };
      handle.setPointerCapture?.(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const d = gesture.current;
      if (!d || d.pointer !== e.pointerId) return;
      d.y = e.clientY;
      if (!d.dragging) {
        if (Math.abs(d.y - d.start) < 5) return;
        d.dragging = true;
        moved.current = true;
        d.active.dataset.dragging = "true";
        d.table.dataset.sorting = "true";
      }
      if (d.frame !== undefined) cancelAnimationFrame(d.frame);
      place(d);
    },
    onPointerUp(e: PointerEvent<HTMLButtonElement>) {
      const d = gesture.current;
      if (!d || d.pointer !== e.pointerId) return;
      gesture.current = undefined;
      // Capture visual positions while the rows are still under the pointer.
      // Otherwise the drop animation would jump back to the initial order.
      try {
        if (d.dragging && d.from !== d.to) move(d.from, d.to, d.handle);
      } finally {
        finish(d);
      }
    },
    onPointerCancel(e: PointerEvent<HTMLButtonElement>) {
      if (gesture.current?.pointer === e.pointerId) cancel();
    },
    onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
      if (gesture.current?.pointer === e.pointerId) cancel();
    },
    onClickCapture(e: MouseEvent<HTMLButtonElement>) {
      if (e.detail && moved.current) {
        e.preventDefault();
        e.stopPropagation();
        moved.current = false;
      }
    },
  };
}
