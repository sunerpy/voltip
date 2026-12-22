import type { Backend, OverlayDragPhase } from "@voltip/shared";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";

/** How far the pointer moves on the pill before a press becomes a drag, in CSS pixels: a click on
 *  the pill stays a click (docs/dictation.md §38). */
export const DRAG_THRESHOLD_PX = 4;

/** A press on these never starts a drag: the pill's buttons and links stay buttons (the elements
 *  Tauri's drag.js and the title bar's touch fallback leave alone). */
const INTERACTIVE =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='link']";

/** The pill's surfaces: its capsule and its box. The transparent area around and between them is
 *  not the pill. */
const SURFACE = "[data-pill-surface]";
/** A text in the box that scrolls: a press there may be on its scroll bar. */
const SCROLLING = "[data-pill-scroll]";
/** The root while it paints nothing: the pill went. */
const BLANK_WINDOW = '[data-testid="overlay-window"][data-state="blank"]';

export interface PillDrag {
  /** Put on the element around the pill window's content. */
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  /** The user holds the pill: it keeps what it shows until it is let go. */
  dragging: boolean;
  /** The pill can be dragged in this session (`overlay_movable`): Windows and X11. */
  movable: boolean;
}

/** Each drag's name for the shell, unique for the page's life. */
let nextDrag = 1;

/** Whether the pill can be dragged in this session (`overlay_movable`, docs/dictation.md §38):
 *  false until the shell answers, and where it cannot say. */
export function useOverlayMovable(backend: Backend): boolean {
  const [movable, setMovable] = useState(false);
  useEffect(() => {
    let alive = true;
    backend.overlayMovable().then(
      (answer) => {
        if (alive) setMovable(answer);
      },
      () => {
        if (alive) setMovable(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [backend]);
  return movable;
}

/** Drag the pill (docs/dictation.md §38): a press on the pill that moves 4 px starts a drag, the
 *  pointer's moves go to the shell at most once a frame, and letting go (or the pointer lost)
 *  ends it. The shell reads the cursor and moves the window itself; the start says only where on
 *  the page the pointer was pressed. The end is heard on the document, so it arrives even if the
 *  pill's element goes. */
export function usePillDrag(backend: Backend): PillDrag {
  const movable = useOverlayMovable(backend);
  const [dragging, setDragging] = useState(false);
  const stop = useRef<(() => void) | undefined>(undefined);
  // A drag the page is left in the middle of ends with it.
  useEffect(
    () => () => {
      stop.current?.();
    },
    [],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!movable || !e.isPrimary || e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element) || target.closest(SURFACE) === null) return;
    if (target.closest(INTERACTIVE) !== null) return;
    const text = target.closest(SCROLLING);
    if (text !== null && text.scrollHeight > text.clientHeight) return;
    stop.current?.();
    const root = e.currentTarget;
    const pointer = e.pointerId;
    try {
      root.setPointerCapture(pointer);
    } catch {
      // A pointer that is already gone: the document still hears its end.
    }
    const from = { x: e.screenX, y: e.screenY };
    // The point the shell holds: where on the page it was pressed, in device pixels. Not how far
    // the pointer had moved by the start (until 2026-12-03): the shell added that to the cursor it
    // read when the message arrived, by then further on (the X11 smoke on CI).
    const ratio = window.devicePixelRatio || 1;
    const pressed = { x: e.clientX * ratio, y: e.clientY * ratio };
    const id = nextDrag++;
    let seq = 0;
    let started = false;
    let frame: number | undefined;
    const send = (phase: OverlayDragPhase, at?: { x: number; y: number }) => {
      void backend.overlayDrag(phase, id, seq++, at).catch(() => {});
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      if (!started) {
        if (Math.hypot(ev.screenX - from.x, ev.screenY - from.y) < DRAG_THRESHOLD_PX) return;
        // The pill went before the drag began (its notice ran out): there is nothing to drag, and
        // the shell is not to move or keep a window the user no longer sees.
        if (root.querySelector(BLANK_WINDOW) !== null) {
          finish();
          return;
        }
        started = true;
        setDragging(true);
        send("start", pressed);
        return;
      }
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        send("move");
      });
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId === pointer) finish();
    };
    const finish = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      document.removeEventListener("lostpointercapture", end);
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      stop.current = undefined;
      if (started) {
        started = false;
        send("end");
        setDragging(false);
      }
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    document.addEventListener("lostpointercapture", end);
    stop.current = finish;
  };

  return { onPointerDown, dragging, movable };
}
