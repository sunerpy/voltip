import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from "react";
import { cx } from "../cx";

interface Entry {
  id: string;
  element: HTMLElement;
}

export interface BannerStackValue {
  /** How many notices there are. */
  count: number;
  /** The one that shows all of itself. */
  open: string | undefined;
  toggle: (id: string) => void;
  /** Called by each `Banner` as it appears; what it returns is called as it goes. */
  register: (id: string, element: HTMLElement) => () => void;
}

const BannerStackContext = createContext<BannerStackValue | undefined>(undefined);

/** The stack a `Banner` is in, if any. */
export function useBannerStack(): BannerStackValue | undefined {
  return useContext(BannerStackContext);
}

function inPageOrder(a: Entry, b: Entry): number {
  const where = a.element.compareDocumentPosition(b.element);
  return (where & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? -1 : 1;
}

/** Notices one above another, of which at most one is open: the others show their title alone, and
 *  a press opens one in its place. The first is open to begin with, and again when another notice
 *  comes. One notice by itself looks as it does outside a stack; with none there is no box. */
export function BannerStack({ children, className }: { children: ReactNode; className?: string }) {
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  // What the user chose: a notice, or none of them. Until then, the first.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const register = useCallback((id: string, element: HTMLElement) => {
    setEntries((list) => {
      const others = list.filter((e) => e.id !== id);
      const added = { id, element };
      const after = others.findIndex((e) => inPageOrder(added, e) < 0);
      return after < 0
        ? [...others, added]
        : [...others.slice(0, after), added, ...others.slice(after)];
    });
    setChosen(undefined);
    return () => {
      setEntries((list) => list.filter((e) => e.id !== id));
    };
  }, []);
  const first = entries[0]?.id;
  const open =
    chosen === null || entries.some((e) => e.id === chosen) ? (chosen ?? undefined) : first;
  const value = useMemo<BannerStackValue>(
    () => ({
      count: entries.length,
      open,
      toggle: (id) => {
        setChosen(open === id ? null : id);
      },
      register,
    }),
    [entries.length, open, register],
  );
  return (
    <BannerStackContext.Provider value={value}>
      <div className={cx("flex flex-col gap-2 empty:hidden", className)}>{children}</div>
    </BannerStackContext.Provider>
  );
}
