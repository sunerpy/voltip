import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { usePresentation } from "../presentation/PresentationProvider";
import { TOUCH_CONTROL, TOUCH_TARGET } from "../presentation/touch";
import { fitStyle, useFitPanel } from "./fit-panel";
import { Icon, type IconName } from "./Icon";
import { openLayer } from "./layers";

/** One row of a `Menu`: a choice of a set (`radio`) or a command (`action`). */
export type MenuItem =
  | {
      kind: "radio";
      id: string;
      label: string;
      checked: boolean;
      /** The label is the user's own text (a name they typed), not interface copy. */
      userText?: boolean;
      /** A picture of the choice before its name (a theme's colours). */
      mark?: ReactNode;
      /** Short secondary text at the row's end (a model's tier, why a choice cannot be made). */
      detail?: string;
      /** The row's tooltip: why a choice cannot be made, in full. */
      title?: string;
      /** Shown but not choosable: the arrow keys skip it and a click does nothing. */
      disabled?: boolean;
    }
  | {
      kind: "action";
      id: string;
      label: string;
      icon?: IconName;
      /** Shown but not choosable, as for a `radio`. */
      disabled?: boolean;
    };

/** Items under an optional heading; sections are separated by a rule. */
export interface MenuSection {
  label?: string;
  items: readonly MenuItem[];
}

export interface MenuProps {
  /** What the trigger button shows. */
  trigger: ReactNode;
  /** The menu's accessible name, and the trigger's unless `triggerLabel` is given. */
  label: string;
  triggerLabel?: string;
  sections: readonly MenuSection[];
  onSelect: (id: string) => void;
  /** Which edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  /** Where the list opens: under the trigger, or above it (a trigger at the window's bottom edge,
   *  the sidebar's theme button). It takes the other side when it does not fit on this one and
   *  the other has more room (`fitPanel`). */
  side?: "bottom" | "top";
  /** Classes of the wrapper around the trigger and the list (`flex-1` in a row of buttons). */
  className?: string;
  triggerClassName?: string;
  title?: string;
  disabled?: boolean;
  /** Called each time the user opens the menu (a list read fresh then, such as the microphones). */
  onOpen?: () => void;
  "data-testid"?: string;
}

/** A button that opens a list of choices under it (the WAI-ARIA menu button): Enter, Space or ↓
 *  open it with the checked choice (else the first) focused; ↑ ↓ Home End move; Enter or a click
 *  picks; Esc, Tab or a click elsewhere close it and give the focus back to the button. Rows never
 *  wrap: the list is as wide as its longest row (docs/frontend.md, one line when there is room).
 *  The list stays in the window: it opens above the trigger when it does not fit under it and
 *  there is more room above, scrolls inside when it is taller than the room it has, and moves
 *  back from the window's edge (user report 2026-10-11: in a short window the home page's menus
 *  ran past its bottom). */
export function Menu({
  trigger,
  label,
  triggerLabel,
  sections,
  onSelect,
  align = "start",
  side = "bottom",
  className,
  triggerClassName,
  title,
  disabled = false,
  onOpen,
  "data-testid": testId,
}: MenuProps) {
  const touch = usePresentation() === "touch";
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  /** The row the menu focuses once it is open: the checked choice, else the first one that can be
   *  chosen. */
  const focusOnOpen = useRef(0);
  const flat = sections.flatMap((s) => s.items);
  const choosable = (i: number) => {
    const item = flat[i];
    return item !== undefined && item.disabled !== true;
  };

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  }, []);
  const fit = useFitPanel(open, wrapper, list, side, align);

  const openMenu = () => {
    const checked = flat.findIndex((i, at) => i.kind === "radio" && i.checked && choosable(at));
    const first = flat.findIndex((_, at) => choosable(at));
    focusOnOpen.current = checked >= 0 ? checked : Math.max(first, 0);
    setOpen(true);
    onOpen?.();
  };

  useEffect(() => {
    if (open) items.current[focusOnOpen.current]?.focus();
  }, [open]);

  // On the stack the dialogs use: Esc and the system back close the menu before the dialog it opened
  // in. A press anywhere else closes it (without taking the focus back).
  useEffect(() => {
    if (!open) return;
    const layer = openLayer(() => {
      close(true);
    });
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !layer.isTop()) return;
      // On `window`, in the capture phase: before a dialog's own listener on `document`.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    const onPointer = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !wrapper.current?.contains(e.target)) close(false);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      layer.remove();
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open, close]);

  /** The next row from `from` in the direction of `delta` that can be chosen, wrapping around. */
  const move = (from: number, delta: number) => {
    const n = flat.length;
    for (let step = 1; step <= n; step += 1) {
      const at = (((from + delta * step) % n) + n) % n;
      if (choosable(at)) {
        items.current[at]?.focus();
        return;
      }
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const index = items.current.findIndex((el) => el === document.activeElement);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(index, 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(index < 0 ? 0 : index, -1);
        break;
      case "Home":
        e.preventDefault();
        move(-1, 1);
        break;
      case "End":
        e.preventDefault();
        move(flat.length, -1);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  // Each section's first row in `flat` (the arrow keys move across sections).
  const starts = sections.map((_, s) =>
    sections.slice(0, s).reduce((n, section) => n + section.items.length, 0),
  );
  return (
    // `min-w-0`: in a crowded row (the title bar at 960 px) the menu button shrinks and its text
    // truncates instead of running over what follows it.
    <div
      ref={wrapper}
      className={cx(
        "relative inline-flex min-w-0",
        touch && cx(TOUCH_CONTROL, "select-none"),
        className,
      )}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel ?? label}
        title={title}
        disabled={disabled}
        data-testid={testId}
        onClick={() => {
          if (open) close(false);
          else openMenu();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            openMenu();
          }
        }}
        // The phone: a 44 px target around the trigger, and a pressed state whatever it looks like.
        className={
          touch ? cx(triggerClassName, TOUCH_TARGET, "enabled:active:opacity-70") : triggerClassName
        }>
        {trigger}
      </button>
      {open && (
        <div
          ref={list}
          id={menuId}
          role="menu"
          aria-label={label}
          // Inside the title bar's drag region: a press on a heading or the padding must not move
          // the window (Tauri's drag script stops at "false").
          data-tauri-drag-region="false"
          onKeyDown={onMenuKey}
          data-testid={testId === undefined ? undefined : `${testId}-menu`}
          style={fitStyle(fit)}
          // The UI font whatever the trigger sits in (the title bar's readout is mono). Capped to
          // the room it has, the list scrolls up and down only: it is as wide as its rows.
          className={cx(
            "absolute z-50 flex w-max min-w-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain rounded-inner border border-raised-edge bg-raised p-1 font-ui whitespace-nowrap shadow-pop",
            (fit?.side ?? side) === "top" ? "bottom-full mb-1" : "top-full mt-1",
            align === "end" ? "right-0" : "left-0",
          )}>
          {sections.map((section, s) => (
            <div
              key={section.label ?? `section-${s}`}
              role="group"
              aria-label={section.label}
              className={cx(s > 0 && "mt-1 border-t border-border pt-1")}>
              {section.label !== undefined && (
                <div aria-hidden className="px-2.5 pt-1 pb-0.5 text-caption text-fg-subtle">
                  {section.label}
                </div>
              )}
              {section.items.map((item, i) => {
                const at = (starts[s] ?? 0) + i;
                const off = item.disabled === true;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      items.current[at] = el;
                    }}
                    type="button"
                    role={item.kind === "radio" ? "menuitemradio" : "menuitem"}
                    aria-checked={item.kind === "radio" ? item.checked : undefined}
                    // The detail reads as its own phrase (「OpenAI · 缺少密钥」), not run into the label.
                    aria-label={
                      item.kind === "radio" && item.detail !== undefined
                        ? `${item.label} · ${item.detail}`
                        : undefined
                    }
                    aria-disabled={off ? true : undefined}
                    disabled={off}
                    title={item.kind === "radio" ? item.title : undefined}
                    tabIndex={-1}
                    onClick={() => {
                      close(true);
                      onSelect(item.id);
                    }}
                    className={cx(
                      "flex",
                      // The phone: rows 44 px tall (in pixels: rem follows the type-size setting),
                      // and a pressed state below.
                      touch ? "min-h-[44px]" : "h-8",
                      "w-full items-center gap-2 rounded-key px-2.5 text-left text-control outline-none",
                      off
                        ? "cursor-default text-fg-subtle"
                        : "text-fg hover:bg-inset focus-visible:bg-inset focus:bg-inset",
                      touch && !off && "active:bg-inset2",
                    )}>
                    <span className="flex w-4 shrink-0 justify-center text-accent-text">
                      {item.kind === "radio" && item.checked && <Icon name="check" size={14} />}
                      {item.kind === "action" && item.icon !== undefined && (
                        <Icon name={item.icon} size={14} className="text-fg-muted" />
                      )}
                    </span>
                    {item.kind === "radio" && item.mark}
                    <span
                      {...(item.kind === "radio" && item.userText ? { "data-user-text": "" } : {})}>
                      {item.label}
                    </span>
                    {item.kind === "radio" && item.detail !== undefined && (
                      <span className="ml-auto pl-6 text-caption text-fg-subtle">
                        {item.detail}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 更多: a `Menu` behind three dots, for the actions of a row or a page that are rarely wanted. The
 *  label names it and is its tooltip. */
export function MoreMenu({
  label,
  ...menu
}: Omit<MenuProps, "trigger" | "triggerClassName" | "title">) {
  return (
    <Menu
      {...menu}
      label={label}
      title={label}
      trigger={<Icon name="more" size={18} strokeWidth={2.6} />}
      triggerClassName="flex size-[28px] items-center justify-center rounded-segment text-fg-muted transition-colors hover:bg-inset hover:text-fg"
    />
  );
}
