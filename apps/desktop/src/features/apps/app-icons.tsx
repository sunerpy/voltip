import { type Backend, MAX_APP_ICON_IDS } from "@voltip/shared";
import { useBackend, useUiState } from "@voltip/ui";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { isDarkImage } from "./icon-tone";

/** An application's icon as the window draws it. */
export interface AppIcon {
  /** Its address for an `<img>`. */
  src: string;
  /** It is black, or close to it: a dark theme puts it on a light ground. */
  dark: boolean;
}

/** How many questions follow up on icons that were still on their way before their letters stay
 *  until the history changes: each waits up to a second and a half, so this is half a minute. */
const MAX_FOLLOW_UPS = 20;

/** The icons of the applications the history names (docs/dictation.md §18.12), as far as the
 *  window knows them. What is drawn at one moment goes out as one question; an application is asked
 *  about once, again while its icon is on its way, and one without an icon after the history
 *  changed. */
export class AppIconStore {
  private readonly backend: Pick<Backend, "appIcons">;
  private readonly icons = new Map<string, AppIcon>();
  /** Who draws an application now, by its id. */
  private readonly watchers = new Map<string, Set<() => void>>();
  /** The applications asked about since the history last changed. */
  private readonly asked = new Set<string>();
  /** The ones for the next question. */
  private readonly waiting = new Set<string>();
  /** The questions about icons on their way since the history last changed. */
  private followUps = 0;
  /** Ends when the history is cleared: an answer to a question from before is dropped. */
  private epoch = 0;

  constructor(backend: Pick<Backend, "appIcons">) {
    this.backend = backend;
  }

  icon(id: string): AppIcon | undefined {
    return this.icons.get(id);
  }

  /** `id` is on the screen until the returned function is called; `changed` tells that its icon is
   *  another one. */
  watch(id: string, changed: () => void): () => void {
    const drawn = this.watchers.get(id) ?? new Set();
    this.watchers.set(id, drawn.add(changed));
    this.want(id);
    return () => {
      drawn.delete(changed);
      if (drawn.size === 0 && this.watchers.get(id) === drawn) this.watchers.delete(id);
    };
  }

  /** The history changed; `empty`: nothing is left of it. */
  historyChanged(empty: boolean): void {
    if (empty) {
      this.epoch += 1;
      const known = [...this.icons.keys()];
      this.icons.clear();
      for (const id of known) this.tell(id);
    }
    this.asked.clear();
    this.followUps = 0;
    for (const id of this.watchers.keys()) this.want(id);
  }

  private want(id: string): void {
    if (this.icons.has(id) || this.asked.has(id)) return;
    this.asked.add(id);
    // Whatever else is put on the screen at this moment goes into the same question.
    if (this.waiting.size === 0) queueMicrotask(() => this.send());
    this.waiting.add(id);
  }

  private send(): void {
    const ids = [...this.waiting];
    this.waiting.clear();
    for (let at = 0; at < ids.length; at += MAX_APP_ICON_IDS)
      void this.ask(ids.slice(at, at + MAX_APP_ICON_IDS));
  }

  private async ask(ids: string[]): Promise<void> {
    const { epoch } = this;
    let answer: [string, AppIcon][];
    let late: string[];
    try {
      const icons = Object.entries(await this.backend.appIcons(ids));
      late = icons.flatMap(([id, src]) => (src === null ? [id] : []));
      answer = await Promise.all(
        icons.flatMap(([id, src]) =>
          src === null
            ? []
            : [isDarkImage(src).then((dark): [string, AppIcon] => [id, { src, dark }])],
        ),
      );
    } catch {
      // The letters stay.
      return;
    }
    if (epoch !== this.epoch) return;
    for (const [id, icon] of answer) {
      this.icons.set(id, icon);
      this.tell(id);
    }
    if (late.length === 0 || this.followUps >= MAX_FOLLOW_UPS) return;
    this.followUps += 1;
    for (const id of late) {
      this.asked.delete(id);
      if (this.watchers.has(id)) this.want(id);
    }
  }

  private tell(id: string): void {
    for (const changed of this.watchers.get(id) ?? []) changed();
  }
}

const AppIconsContext = createContext<AppIconStore | undefined>(undefined);

/** Around the pages of the main window, which share the icons. The settings in a window of their
 *  own and the pill have none, so nothing there asks for any. */
export function AppIconsProvider({ children }: { children: ReactNode }) {
  const { backend } = useBackend();
  const { history_recent: recent } = useUiState();
  const store = useMemo(() => new AppIconStore(backend), [backend]);
  // Every change of the history comes with a new list of the recent entries.
  useEffect(() => {
    store.historyChanged(recent.length === 0);
  }, [store, recent]);
  return <AppIconsContext value={store}>{children}</AppIconsContext>;
}

/** The icon of the application `id`; `undefined` while it is not known, and for an application
 *  without one. */
export function useAppIcon(id: string): AppIcon | undefined {
  const store = useContext(AppIconsContext);
  const subscribe = useCallback(
    (changed: () => void) => store?.watch(id, changed) ?? (() => undefined),
    [store, id],
  );
  return useSyncExternalStore(subscribe, () => store?.icon(id));
}
