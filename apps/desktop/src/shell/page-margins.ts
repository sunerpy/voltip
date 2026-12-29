import { useLayoutEffect } from "react";

/** The width the scroll bar takes beside a page, in px, on the document's root. 0 where the
 *  platform draws it over the content (macOS by default). */
export const GUTTER_VAR = "--scroll-gutter";

/** An area that scrolls a page: the scroll bar's room is kept whether there is one or not, so that a
 *  page that grows past the window does not move to the left. */
export const PAGE_SCROLL = "overflow-auto [scrollbar-gutter:stable]";

/** A page's margins in such an area: the room kept for the scroll bar is part of the right one, so
 *  that the page ends where the header above it does. Settings supply their responsive `--page-end`. */
export const PAGE_MARGINS = "p-6 pr-[calc(var(--page-end,1.5rem)_-_var(--scroll-gutter,0px))]";

/** One width for every destination in the desktop navigation. The title bar
 *  uses the same limit, while its drag region and system buttons span the window. */
export const DESKTOP_PAGE = `desktop-page mx-auto w-full max-w-(--desktop-page-width) ${PAGE_MARGINS}`;

function measure(): void {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;width:100px;height:100px";
  // Hidden scrollbars can still reserve space in a stable gutter.
  probe.className = "overflow-y-scroll [scrollbar-gutter:stable]";
  document.body.append(probe);
  const width = Math.max(0, probe.offsetWidth - probe.clientWidth);
  probe.remove();
  document.documentElement.style.setProperty(GUTTER_VAR, `${width}px`);
}

/** Keeps `--scroll-gutter`: measured once, and again when the window changes, since another scale
 *  of the screen gives the scroll bar another width. */
export function useScrollGutter(): void {
  useLayoutEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, []);
}
