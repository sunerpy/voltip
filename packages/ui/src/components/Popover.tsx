import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { cx } from "../cx";
import { fitStyle, useFitPanel } from "./fit-panel";

export interface PopoverProps {
  /** What the trigger button shows (a short word such as 「依据」). */
  trigger: ReactNode;
  /** The panel's accessible name, and the trigger's unless `triggerLabel` is given. */
  label: string;
  triggerLabel?: string;
  /** The explanation: prose, which may wrap. Or, in a `panel` or with `fields`, controls; a function
   *  is given what closes the panel. */
  children: ReactNode | ((close: () => void) => ReactNode);
  /** The panel holds controls rather than an explanation: it is wider, Tab moves through it, and it
   *  closes once the focus has left it. */
  panel?: boolean;
  /** The panel holds something to fill in: it behaves as `panel` does at the width of an
   *  explanation, and opening it goes to its first field. */
  fields?: boolean;
  /** Which edge of the trigger the panel lines up with. */
  align?: "start" | "end";
  triggerClassName?: string;
  /** Classes of the wrapper around the button and the panel. */
  className?: string;
  /** Called as the panel opens and closes. */
  onOpenChange?: (open: boolean) => void;
  "data-testid"?: string;
}

const OPEN_LIST = "[role='menu'], [role='listbox']";

/** A button that shows a short explanation, or with `panel` or `fields` a few controls, under it (a
 *  disclosure, drawn as a floating panel): a click, Enter or Space open and close it; Esc closes it
 *  and gives the focus back to the button; a click elsewhere, or the focus moving on, closes it. The
 *  panel is a non-modal dialog named `label`. The explanation wraps inside the panel whatever the trigger
 *  sits in, and the panel stays in the window (`fitPanel`). */
export function Popover({
  trigger,
  label,
  triggerLabel,
  children,
  panel: wide = false,
  fields = false,
  align = "start",
  triggerClassName,
  className,
  onOpenChange,
  "data-testid": testId,
}: PopoverProps) {
  const controls = wide || fields;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const fit = useFitPanel(open, wrapper, panel, "bottom", align);
  const notify = useRef(onOpenChange);
  useEffect(() => {
    notify.current = onOpenChange;
  }, [onOpenChange]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    notify.current?.(false);
    if (refocus) button.current?.focus();
  }, []);
  const dismiss = useCallback(() => {
    close(true);
  }, [close]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !wrapper.current?.contains(e.target)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // A list a control of the panel has open takes its own Esc first.
      if (e.key === "Escape" && panel.current?.querySelector(OPEN_LIST) == null) {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onPointer, true);
    // On `window`: its capture phase runs before a `Dialog`'s listener on `document`, so the Esc
    // that closes this panel does not also close the dialog it sits in.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, close]);

  useEffect(() => {
    if (open && fields) panel.current?.querySelector<HTMLElement>("input, select, button")?.focus();
  }, [open, fields]);

  return (
    <div
      ref={wrapper}
      className={cx("relative inline-flex", className)}
      onBlur={(e) => {
        // The focus moved on to something outside; `null` is a press on what takes no focus.
        const to = e.relatedTarget;
        if (open && controls && to instanceof Node && !e.currentTarget.contains(to)) close(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Tab" && open && !controls) close(false);
      }}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={triggerLabel ?? label}
        data-testid={testId}
        onClick={() => {
          if (open) {
            close(false);
            return;
          }
          setOpen(true);
          onOpenChange?.(true);
        }}
        className={triggerClassName}>
        {trigger}
      </button>
      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={label}
          data-tauri-drag-region="false"
          data-testid={testId === undefined ? undefined : `${testId}-panel`}
          style={fitStyle(fit)}
          // Prose in the UI font, left-aligned and wrapping, whatever the trigger sits in: the
          // title bar's subtitle is one line that does not wrap.
          className={cx(
            "absolute z-50 max-w-[calc(100vw-2rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-float border border-raised-edge bg-raised p-4 text-left font-ui leading-normal font-normal whitespace-normal break-words text-fg shadow-pop",
            wide ? "w-[26rem] text-body" : "w-80 text-aux",
            fit?.side === "top" ? "bottom-full mb-1" : "top-full mt-1",
            align === "end" ? "right-0" : "left-0",
          )}>
          <PanelContent close={dismiss}>{children}</PanelContent>
        </div>
      )}
    </div>
  );
}

function PanelContent({
  children,
  close,
}: {
  children: PopoverProps["children"];
  close: () => void;
}) {
  return typeof children === "function" ? children(close) : children;
}
