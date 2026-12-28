import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../cx";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
  padding?: "none" | "sm" | "md";
  /** A card, or a block inside one: a quieter surface with its own edge and no shadow. */
  level?: "panel" | "inner";
  /** Hover affordance for clickable cards (border darkens). */
  interactive?: boolean;
  selected?: boolean;
}

/** The only container in the app: the theme's panel surface with its edge and shadow, translucent
 *  in the glass themes (tokens.css). */
export function Card({
  children,
  padding = "md",
  level = "panel",
  interactive = false,
  selected = false,
  className,
  ...rest
}: CardProps) {
  return (
    <div
      className={cx(
        level === "panel"
          ? "rounded-panel border border-panel-edge bg-panel shadow-panel"
          : "rounded-inner border border-line bg-inner",
        padding === "md" && (level === "panel" ? "p-[var(--card-pad)]" : "p-4"),
        padding === "sm" && "p-3",
        interactive && "transition-colors hover:border-fg-subtle",
        // Not `ring-inset`: the palette's `inset` colour token makes Tailwind emit `ring-inset` as a
        // ring colour too, which beats the ring's own; the inset-ring utilities have their own var.
        selected && "inset-ring-2 inset-ring-accent-text",
        className,
      )}
      {...rest}>
      {children}
    </div>
  );
}
