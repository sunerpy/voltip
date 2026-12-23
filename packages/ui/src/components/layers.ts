import { useSyncExternalStore } from "react";

/** What is open over the page, the most recent last: dialogs, menus, and a touch `Select`'s list of
 *  options. Esc and the phone's system back close only the layer on top: a confirmation over an
 *  editor closes and the editor stays; a list opened in a dialog closes and the dialog stays. */
const layers: { close: () => void }[] = [];
/** Told when a layer opens or leaves. */
const watchers = new Set<() => void>();
const changed = () => {
  for (const watcher of watchers) watcher();
};
const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
};
const anyOpen = () => layers.length > 0;

export interface Layer {
  /** No layer opened after this one is still open. */
  isTop(): boolean;
  /** Takes the layer off the stack once it has closed. */
  remove(): void;
}

/** Puts a layer on top of the others; `close` is what Esc or the system back do to it. */
export function openLayer(close: () => void): Layer {
  const entry = { close };
  layers.push(entry);
  changed();
  return {
    isTop: () => layers.at(-1) === entry,
    remove: () => {
      const at = layers.indexOf(entry);
      if (at < 0) return;
      layers.splice(at, 1);
      changed();
    },
  };
}

/** Whether anything is open over the page now: what nobody asked for waits until it is not. */
export function useLayerOpen(): boolean {
  return useSyncExternalStore(watch, anyOpen);
}

/** Closes the layer on top as Esc does; `false` when none is open. */
export function dismissTopLayer(): boolean {
  const top = layers.at(-1);
  if (top === undefined) return false;
  top.close();
  return true;
}
