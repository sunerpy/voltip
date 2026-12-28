import type { ReactNode } from "react";
import { cx } from "../cx";
import { Lamp } from "./Lamp";

export type BadgeTone = "neutral" | "ok" | "accent" | "danger" | "warn" | "info" | "ink";

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  mono?: boolean;
  className?: string;
  /** Native tooltip, for a badge that shortens what it shows. */
  title?: string;
}

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "border border-line bg-inner text-fg-muted",
  ok: "border border-line bg-inner text-fg",
  accent: "bg-accent-soft text-accent-text",
  danger: "bg-danger-soft text-danger",
  warn: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
  ink: "bg-primary text-primary-fg",
};

/** Small status label. `ok` is neutral surface + green dot, never a green fill. */
export function Badge({ tone = "neutral", children, mono = false, className, title }: BadgeProps) {
  return (
    <span
      data-tone={tone}
      title={title}
      className={cx(
        "inline-flex h-[1.9em] items-center gap-1.5 rounded-tag px-2 text-caption leading-none font-medium whitespace-nowrap",
        mono && "mono",
        TONE_CLASS[tone],
        className,
      )}>
      {tone === "ok" && <Lamp tone="ok" size={6} />}
      {children}
    </span>
  );
}
