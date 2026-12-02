import { type MouseEvent, type PointerEvent, useRef } from "react";

/** The scrim of a dialog over the main window (设置, 反馈) closes it on a click that both starts
 *  and ends on the scrim itself. A drag of the window from the dialog's header, or a text
 *  selection, can end with the pointer over the scrim, and a press on the scrim can end in the
 *  dialog; the browser sends either click to the scrim, and before 2026-12-01 that closed the
 *  dialog (user report 2026-11-19). Spread the result onto the scrim element. */
export function useScrimDismiss(close: () => void) {
  const pressed = useRef(false);
  const released = useRef(false);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      pressed.current = e.target === e.currentTarget;
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      released.current = e.target === e.currentTarget;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      const onScrim = pressed.current && released.current && e.target === e.currentTarget;
      pressed.current = false;
      released.current = false;
      if (onScrim) close();
    },
  };
}
