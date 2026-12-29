import { useBackend } from "@voltip/ui";
import { useEffect, useRef } from "react";

/** How long the row stays tinted (`[data-setting-shown]` in tokens.css). */
export const SHOWN_MS = 2000;
/** A page that is still loading (a drawer, a list the core sends) may add the row later. */
const WAIT_MS = 2000;

const FOCUSABLE = [
  "button:not(:disabled)",
  'input:not(:disabled):not([type="hidden"])',
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "a[href]",
  '[tabindex="0"]',
].join(",");

function findRow(anchor: string): HTMLElement | undefined {
  const find = (attribute: string) =>
    [...document.querySelectorAll<HTMLElement>(`[${attribute}="${anchor}"]`)].find(
      // The page beneath a dialog may hold a row of the same name.
      (el) => el.closest("[inert]") === null,
    );
  return find("data-setting") ?? find("data-part");
}

/** Brings a part of a settings page into view: to the top, with the focus on it. */
export function showPart(part: HTMLElement): void {
  part.scrollIntoView?.({ block: "start" });
  part.tabIndex = -1;
  part.focus({ preventScroll: true });
}

/** Brings a setting's row into view: unfolds what it is folded away in (更多选项), scrolls it to the
 *  middle (a list taller than the pane starts at the top), focuses the control and tints the row. */
export function showSetting(row: HTMLElement): void {
  for (
    let el = row.closest("details");
    el !== null;
    el = el.parentElement?.closest("details") ?? null
  )
    el.open = true;
  const panel = row.closest('[role="tabpanel"]');
  const tall = panel !== null && row.offsetHeight > panel.clientHeight;
  row.scrollIntoView?.({ block: tall ? "start" : "center" });
  // The model sections put navigation and add shortcuts in their headers.
  // A search hit should open the first provider or toggle the fallback chain.
  const primary = row.querySelector<HTMLElement>(
    ':scope[data-setting="providers"] article button[aria-haspopup="dialog"]:not(:disabled), ' +
      ':scope[data-setting="fallback"] button[role="switch"]:not(:disabled)',
  );
  const control =
    primary ?? (row.matches(FOCUSABLE) ? row : row.querySelector<HTMLElement>(FOCUSABLE));
  if (control === null) row.tabIndex = -1;
  else if (tall || primary) control.scrollIntoView?.({ block: "nearest" });
  (control ?? row).focus({ preventScroll: true });
  row.dataset.settingShown = "";
  // Not tied to the effect that called: the route drops the anchor at once, the tint stays.
  setTimeout(() => {
    delete row.dataset.settingShown;
  }, SHOWN_MS);
}

/** Shows the row `anchor` names (`data-setting`, the settings catalogue's anchors), or the part of a
 *  settings page (`data-part`), once it is on the page, then calls `onShown`, which drops the anchor from the route, so that choosing the same
 *  setting again shows it again. It waits for the core's state, which decides the rows and which of
 *  them can be changed; a row that does not come within two seconds after that is given up. */
export function useSettingAnchor(anchor: string | undefined, onShown: () => void): void {
  const loaded = useBackend().state !== undefined;
  const done = useRef(onShown);
  useEffect(() => {
    done.current = onShown;
  }, [onShown]);
  useEffect(() => {
    if (anchor === undefined || !loaded) return;
    // The catalogue's anchors are plain words; anything else in a link names no row.
    if (!/^[a-z_]+$/.test(anchor)) {
      done.current();
      return;
    }
    let finished = false;
    const finish = () => {
      finished = true;
      watch.disconnect();
      clearTimeout(timer);
    };
    const attempt = () => {
      if (finished) return;
      const row = findRow(anchor);
      if (row === undefined) return;
      finish();
      if (row.dataset.setting === undefined) showPart(row);
      else showSetting(row);
      done.current();
    };
    const watch = new MutationObserver(attempt);
    watch.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(() => {
      finish();
      done.current();
    }, WAIT_MS);
    attempt();
    return finish;
  }, [anchor, loaded]);
}
