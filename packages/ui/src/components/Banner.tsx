import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { useBannerStack } from "./BannerStack";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { Lamp, type LampTone } from "./Lamp";

export type BannerTone = "neutral" | "ok" | "danger" | "warn" | "info";

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  /** The close button's name; 「关闭」 when absent. */
  dismissLabel?: string;
  /** `bar`: 3 px colour bar at the left edge (load errors, conflicts). `lamp`: 8 px dot. `icon`: ⚠. */
  marker?: "bar" | "lamp" | "icon";
  className?: string;
}

const LAMP_TONE: Record<BannerTone, LampTone> = {
  neutral: "idle",
  ok: "ok",
  danger: "danger",
  warn: "warn",
  info: "accent",
};
const BAR_CLASS: Record<BannerTone, string> = {
  neutral: "border-l-fg-subtle",
  ok: "border-l-ok",
  danger: "border-l-danger",
  warn: "border-l-warning",
  info: "border-l-accent",
};
const SOFT_CLASS: Record<BannerTone, string> = {
  neutral: "bg-panel",
  ok: "bg-panel",
  danger: "bg-danger-soft",
  warn: "bg-warning-soft",
  info: "bg-info-soft",
};

/** A notice in the page. In a `BannerStack` with others its title opens and folds it. */
export function Banner({
  tone = "neutral",
  title,
  children,
  actions,
  onDismiss,
  dismissLabel,
  marker = "lamp",
  className,
}: BannerProps) {
  const t = useT();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const stack = useBannerStack();
  const register = stack?.register;
  useLayoutEffect(
    () => (root.current === null ? undefined : register?.(id, root.current)),
    [register, id],
  );
  const foldable = stack !== undefined && stack.count > 1 && title !== undefined;
  const folded = foldable && stack.open !== id;
  return (
    <div
      ref={root}
      role={tone === "danger" ? "alert" : "status"}
      data-tone={tone}
      data-folded={folded || undefined}
      className={cx(
        "flex items-start gap-3 rounded-panel border border-panel-edge px-4 text-body shadow-panel",
        folded ? "py-2" : "py-3",
        marker === "bar" ? cx("border-l-[3px]", BAR_CLASS[tone], SOFT_CLASS[tone]) : "bg-panel",
        className,
      )}>
      {marker === "lamp" && <Lamp tone={LAMP_TONE[tone]} className="mt-[6px]" />}
      {marker === "icon" && (
        <Icon
          name="alert"
          size={16}
          className={cx("mt-0.5 shrink-0", tone === "danger" ? "text-danger" : "text-fg-muted")}
        />
      )}
      <div className="min-w-0 flex-1">
        {title !== undefined &&
          (foldable ? (
            <button
              type="button"
              aria-expanded={!folded}
              className="flex w-full items-center gap-1.5 text-left font-medium text-fg"
              onClick={() => {
                stack.toggle(id);
              }}>
              <span className="min-w-0">{title}</span>
              <Icon
                name={folded ? "chevronDown" : "chevronUp"}
                size={14}
                className="shrink-0 text-fg-subtle"
              />
            </button>
          ) : (
            <div className="font-medium text-fg">{title}</div>
          ))}
        {children !== undefined && !folded && (
          <div className="text-aux leading-normal text-fg-muted">{children}</div>
        )}
      </div>
      {actions !== undefined && !folded && (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      )}
      {onDismiss && (
        <IconButton icon="x" label={dismissLabel ?? t("ui.banner.close")} onClick={onDismiss} />
      )}
    </div>
  );
}
