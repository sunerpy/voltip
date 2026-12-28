import { type ReactNode, useEffect, useId, useRef } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { Keycap } from "./Keycap";
import { dismissTopLayer, openLayer } from "./layers";

export interface DialogProps {
  open: boolean;
  title: ReactNode;
  children?: ReactNode;
  /** Mono facts row under the body (`history.db · 1.8 MB · 上限 500 条 / 30 天`). */
  facts?: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  /** Footer hint, defaults to `Esc 取消`; `""` for none. */
  hint?: ReactNode;
  width?: number;
  /** Keep the title and actions visible when the content is taller than the window. */
  scrollBody?: boolean;
}

/** Close the dialog on top as Esc does, for the phone's system back; `false` when none is open.
 *  Dialogs share their stack with a touch `Select`'s open list (`layers.ts`): a list on top closes
 *  first. */
export function dismissTopDialog(): boolean {
  return dismissTopLayer();
}

/** Modal over a 28 % scrim; Esc and scrim click close. Focuses `[data-autofocus]` or the dialog.
 *  Its title names it (an id of its own, so a dialog over another one keeps its name). */
export function Dialog({
  open,
  title,
  children,
  facts,
  actions,
  onClose,
  hint,
  width = 420,
  scrollBody = false,
}: DialogProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // The latest close handler, so a new one (a re-render) neither re-focuses the dialog nor moves
  // it on top of one opened after it.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    // The open dialogs, the most recent last: Esc closes only that one (a confirmation over an
    // editor closes, the editor stays).
    const layer = openLayer(() => {
      close.current();
    });
    const node = ref.current;
    const target = node?.querySelector<HTMLElement>("[data-autofocus]") ?? node;
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !layer.isTop()) return;
      // Every dialog listens on `document`, so stopPropagation cannot order them; the dialog on
      // top marks the key consumed and outer listeners (the settings dialog) check the flag.
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    // Capture phase: it runs before every bubble-phase document listener regardless of the order
    // they were registered in.
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      layer.remove();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center scrim"
      onClick={onClose}
      data-testid="dialog-scrim">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
        }}
        className={cx(
          scrollBody && "max-h-[calc(100vh-24px)]",
          "flex flex-col gap-4 rounded-float border border-raised-edge bg-raised p-6 outline-none shadow-pop glass-blur",
        )}
        // Never wider than the screen (a 720 px editor on a phone).
        style={{ width, maxWidth: "calc(100vw - 24px)" }}>
        <h2 id={titleId} className="text-section font-semibold text-fg">
          {title}
        </h2>
        {children !== undefined && (
          <div
            className={cx(
              "text-body leading-normal text-fg-muted",
              scrollBody && "min-h-0 overflow-y-auto overscroll-contain",
            )}>
            {children}
          </div>
        )}
        {facts !== undefined && (
          <div className="tabular-nums text-caption text-fg-subtle">{facts}</div>
        )}
        {/* Long labels, a large text size: what has no room beside the hint goes under it. */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="tabular-nums flex items-center gap-1.5 text-caption text-fg-subtle">
            {hint ?? (
              <>
                <Keycap size="sm">Esc</Keycap> {t("ui.dialog.escCancel")}
              </>
            )}
          </span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>
        </div>
      </div>
    </div>
  );
}
