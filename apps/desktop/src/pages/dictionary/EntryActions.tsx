import { type DictionaryEntry, activeDictionary, HEARD_AS_JOINER } from "@voltip/shared";
import { Button, Icon, fitPanel, useT, useUiState } from "@voltip/ui";
import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { withCommand } from "../../app/page-shortcuts";

export interface EntryAction {
  kind: "remove" | "move";
  anchor: HTMLButtonElement;
  entry: DictionaryEntry;
}

/** The table scrolls independently, so position against the viewport instead of
 * clipping a confirmation inside the cell. A deferred scroll event from focusing
 * an off-screen trigger must not immediately close the new panel. */
export function EntryActions({
  action,
  close,
  move,
  remove,
}: {
  action: EntryAction;
  close: () => void;
  move: (to: number) => void;
  remove: () => void;
}) {
  const { entry, kind, anchor } = action;
  const t = useT();
  const state = useUiState();
  const index = state.dictionary.indexOf(entry);
  const last = state.dictionary.length - 1;
  const panel = useRef<HTMLDivElement>(null);
  const caption = useId();
  const deleting = kind === "remove";

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    let origin = anchor.getBoundingClientRect();
    const measure = () => {
      const r = anchor.getBoundingClientRect();
      origin = r;
      const width = el.offsetWidth;
      const height = el.scrollHeight + el.offsetHeight - el.clientHeight;
      const left = deleting ? r.right - width : r.left;
      const gap = deleting ? 15 : 8;
      const fit = fitPanel({
        trigger: r,
        panel: { width, height },
        left,
        bounds: { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight },
        side: r.bottom > window.innerHeight * 0.57 ? "top" : "bottom",
        gap,
      });
      const above = fit.side === "top";
      el.style.left = String(left + fit.shift) + "px";
      el.style.top =
        String(above ? r.top - Math.min(height, fit.maxHeight) - gap : r.bottom + gap) + "px";
      el.style.maxHeight = String(fit.maxHeight) + "px";
      el.dataset.side = fit.side;
    };
    const outside = (e: PointerEvent | FocusEvent) => {
      if (e.target instanceof Node && !el.contains(e.target) && !anchor.contains(e.target)) close();
    };
    const scroll = () => {
      if (Math.abs(anchor.getBoundingClientRect().top - origin.top) > 1) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
        anchor.focus({ preventScroll: true });
        return;
      }
      if (!(e.target instanceof Node) || !el.contains(e.target)) return;
      // These popovers aren't modals. Keep the page's add and undo commands
      // from acting on another row behind the open confirmation.
      if (withCommand(e) && !e.altKey && !e.shiftKey && /^[nz]$/i.test(e.key)) {
        e.preventDefault();
        return;
      }
      const arrow = !deleting && (e.key === "ArrowDown" || e.key === "ArrowUp");
      if (arrow || e.key === "Tab") {
        const list = Array.from(el.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const i = list.findIndex((button) => button === document.activeElement);
        const step = e.shiftKey || e.key === "ArrowUp" ? -1 : 1;
        e.preventDefault();
        list[(i + step + list.length) % list.length]?.focus();
      }
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    observer?.observe(anchor);
    el.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    window.addEventListener("resize", measure);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, deleting, close]);

  const term = entry.term;
  return createPortal(
    <div
      className={
        deleting ? "dict-entry-action dict-entry-remove" : "dict-entry-action dict-entry-order"
      }
      role={deleting ? "alertdialog" : "dialog"}
      aria-labelledby={caption}
      ref={panel}>
      <h2 id={caption} data-user-text>
        {deleting && (
          <span>
            <Icon name="trash" size={17} />
          </span>
        )}
        {deleting ? t("dictionary.row.deleteAsk", { term }) : t("dictionary.entry.order", { term })}
      </h2>
      {deleting ? (
        <>
          <p data-user-text>
            {t("dictionary.entry.deleteNote", { name: activeDictionary(state, t) })}
          </p>
          {entry.heard_as.length > 0 && (
            <div className="dict-entry-pair">
              <span data-user-text>{entry.heard_as.join(HEARD_AS_JOINER)}</span>
              <Icon name="arrowRight" size={15} />
              <strong data-user-text>{term}</strong>
            </div>
          )}
          <footer>
            <Button
              size="sm"
              onClick={() => {
                close();
                anchor.focus({ preventScroll: true });
              }}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="danger" aria-label={t("common.delete")} onClick={remove}>
              {t("dictionary.entry.delete")}
            </Button>
          </footer>
        </>
      ) : (
        <>
          <Button
            variant="ghost"
            icon="chevronUp"
            disabled={index === 0}
            onClick={() => move(index - 1)}>
            {t("dictionary.row.up", { term })}
          </Button>
          <Button
            variant="ghost"
            icon="chevronDown"
            disabled={index === last}
            onClick={() => move(index + 1)}>
            {t("dictionary.row.down", { term })}
          </Button>
          <hr />
          <Button
            variant="ghost"
            icon="chevronsLeft"
            disabled={index === 0}
            onClick={() => move(0)}>
            {t("dictionary.entry.first")}
          </Button>
          <Button
            variant="ghost"
            icon="chevronsRight"
            disabled={index === last}
            onClick={() => move(last)}>
            {t("dictionary.entry.last")}
          </Button>
        </>
      )}
    </div>,
    document.body,
  );
}
