import type { ReactNode } from "react";

/** Stands for what a sentence leaves open: `t(key, { key: SLOT })`. */
export const SLOT = "\u0000";

/** A sentence of the dictionary with something drawn in its place, such as the key in 「按住 {key}
 *  说话」: each language puts it where its own word order does. The spaces
 *  around it are for a screen reader; the line it stands in has gaps of its own. */
export function Sentence({ text, children }: { text: string; children: ReactNode }) {
  const [before = "", after = ""] = text.split(SLOT);
  return (
    <>
      {before.trim() !== "" && <span>{before}</span>}
      {children}
      {after.trim() !== "" && <span>{after}</span>}
    </>
  );
}
