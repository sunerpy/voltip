import { cx } from "@voltip/ui";
import type { ReactNode } from "react";

/** One of a few choices as a card, in a `radiogroup`: the chosen one has the accent's ring and its
 *  soft tint. */
export function OnboardingChoice({
  selected,
  onSelect,
  className,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx(
        "rounded-inner border text-left transition-colors",
        selected
          ? "border-transparent bg-accent-soft/40 inset-ring-2 inset-ring-accent-text"
          : "border-line bg-float hover:border-border-strong",
        className,
      )}>
      {children}
    </button>
  );
}
