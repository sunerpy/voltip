import { Icon, SettingIcon, type SettingIconProps, buttonClass, cx, useT } from "@voltip/ui";
import { type ReactNode, useEffect, useRef } from "react";

interface SettingDetailsProps extends SettingIconProps {
  title: string;
  help?: ReactNode;
  value?: ReactNode;
  children: ReactNode;
  anchor?: string;
  /** Show a registration error even when this row was closed. */
  alert?: boolean;
  onCollapse?: () => void;
  "data-testid"?: string;
}

/** Keep the real controls in the document. showSetting opens every enclosing details before
 *  moving focus, including when a link comes from another window. An update to the current value
 *  must never close an editor the user just opened. */
export function SettingDetails({
  title,
  help,
  value,
  children,
  anchor,
  alert = false,
  onCollapse,
  icon,
  iconKind,
  ...rest
}: SettingDetailsProps) {
  const t = useT();
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (alert && box.current) box.current.open = true;
  }, [alert]);
  return (
    <details
      ref={box}
      data-setting={anchor}
      data-testid={rest["data-testid"]}
      onToggle={(e) => {
        if (!e.currentTarget.open) onCollapse?.();
      }}
      className="group/setting min-w-0 border-b border-border last:border-b-0">
      <summary
        data-setting-row="summary"
        className="flex cursor-pointer list-none items-center gap-3 rounded-control py-4 text-left select-none [&::-webkit-details-marker]:hidden">
        <SettingIcon icon={icon} iconKind={iconKind} />
        <span data-row-label="" className="min-w-0 flex-1">
          <span data-section-title="" className="block text-body font-semibold text-fg">
            {title}
          </span>
          {help !== undefined && (
            <span className="mt-1 block text-aux leading-normal text-fg-muted">{help}</span>
          )}
        </span>
        <span
          data-row-control=""
          className="flex max-w-[52%] min-w-0 items-center justify-end gap-x-4 gap-y-2">
          {value !== undefined && (
            <span className="flex min-w-0 flex-col items-end gap-2 text-right text-control font-medium text-fg">
              {value}
            </span>
          )}
          <span
            className={cx(
              buttonClass("outline", "sm"),
              "settings-disclosure group-open/setting:bg-inset group-hover/setting:bg-inset",
            )}>
            <span className="group-open/setting:hidden">{t("settings.editAction")}</span>
            <span className="hidden group-open/setting:inline">{t("common.collapse")}</span>
            <Icon
              name="chevronDown"
              size={14}
              className="text-fg-muted group-open/setting:rotate-180"
            />
          </span>
        </span>
      </summary>
      <div data-setting-editor="" className="min-w-0 border-t border-border py-4">
        {children}
      </div>
    </details>
  );
}
