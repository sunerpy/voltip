import type { ReactNode } from "react";
import { cx } from "../cx";
import { Icon, type IconName } from "./Icon";

export interface EmptyStateProps {
  title: ReactNode;
  children?: ReactNode;
  /** A line of identifiers under the text: a path, a file name. */
  mono?: ReactNode;
  icon?: IconName;
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  title,
  children,
  mono,
  icon,
  actions,
  compact = false,
  className,
}: EmptyStateProps) {
  return (
    <div
      role="status"
      className={cx(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-2 px-4 py-6" : "gap-3 px-4 py-12",
        className,
      )}>
      {icon ? (
        <span
          aria-hidden
          className={cx(
            "grid place-items-center rounded-full bg-accent-soft text-accent-text",
            compact ? "size-10" : "size-12",
          )}>
          <Icon name={icon} size={compact ? 18 : 22} />
        </span>
      ) : null}
      <div className={cx("font-medium text-fg", compact ? "text-body" : "text-section")}>
        {title}
      </div>
      {children !== undefined && (
        <div className="max-w-[640px] text-body leading-normal text-fg-muted">{children}</div>
      )}
      {mono !== undefined && <div className="mono text-caption text-fg-subtle">{mono}</div>}
      {actions !== undefined && <div className="mt-1 flex items-center gap-2">{actions}</div>}
    </div>
  );
}
