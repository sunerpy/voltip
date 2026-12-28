import type { ReactNode } from "react";
import { cx } from "../cx";

import { FunctionIcon, type FunctionKind } from "./FunctionIcon";
import { Icon, type IconName } from "./Icon";

export interface SettingIconProps {
  icon?: IconName;
  iconKind?: FunctionKind;
}

/** One visual vocabulary for settings that change in place, unfold, or lead to another page. */
export function SettingIcon({ icon, iconKind }: SettingIconProps) {
  if (iconKind !== undefined) return <FunctionIcon kind={iconKind} icon={icon} size={34} />;
  if (icon === undefined) return null;
  return (
    <span
      aria-hidden
      className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-inner bg-inset text-fg-muted">
      <Icon name={icon} size={18} />
    </span>
  );
}

export interface StatusRowProps extends SettingIconProps {
  label: ReactNode;
  help?: ReactNode;
  /** Right column: the control or readout. */
  children?: ReactNode;
  /** Extra line under the control (a readout such as `prefers-color-scheme: light`). */
  note?: ReactNode;
  className?: string;
  /** The setting's anchor in the catalogue (`data-setting`, docs/frontend.md §4). */
  anchor?: string;
  "data-testid"?: string;
  /** Extra attributes some tests read (`data-script`, …). */
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
}

/** Settings form row: label + help on the left, taking the width the control leaves (no fixed cap:
 *  help that fits the row stays on one line), control right-aligned,
 *  hairline below. */
export function StatusRow({
  label,
  icon,
  iconKind,
  help,
  children,
  note,
  className,
  anchor,
  data,
  ...rest
}: StatusRowProps) {
  return (
    <div
      data-testid={rest["data-testid"]}
      data-setting-row=""
      data-setting={anchor}
      {...data}
      className={cx(
        "flex min-h-[52px] items-center justify-between gap-4 border-b border-border py-3 last:border-b-0",
        className,
      )}>
      <SettingIcon icon={icon} iconKind={iconKind} />
      <div data-row-label="" className="min-w-0 flex-1">
        <div className="text-body font-medium text-fg">{label}</div>
        {help !== undefined && (
          <div className="mt-0.5 text-aux leading-normal text-fg-muted">{help}</div>
        )}
      </div>
      {/* The control keeps its size up to 60 % of the row; long readouts (commands, paths)
          truncate inside it instead of squeezing the label away. */}
      <div data-row-control="" className="flex min-w-0 max-w-[60%] flex-col items-end gap-1">
        {children}
        {note !== undefined && (
          <span className="tabular-nums text-caption text-fg-subtle">{note}</span>
        )}
      </div>
    </div>
  );
}
