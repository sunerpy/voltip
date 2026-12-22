import { Button, FunctionIcon, type FunctionKind, Icon, Popover, cx, useT } from "@voltip/ui";
import type { ReactNode } from "react";

export interface ServiceRowProps {
  kind: FunctionKind;
  /** Another glyph on the same block: recognition takes the waveform. */
  icon?: "wave" | "speaker";
  name: string;
  /** The model or the device in use, for the row's accessible name. */
  value: string;
  /** Short tags after the name. */
  tags?: ReactNode;
  /** The line under the name. */
  children: ReactNode;
  /** What the row switches without opening. */
  controls?: ReactNode;
  /** The panel that opens under the row. */
  panel: ReactNode;
  /** Where the rest of the settings are. */
  onMore: () => void;
  testId: string;
  /** What the row reads its state from in tests and styles. */
  state?: string;
}

const GLYPH = "bg-fn-talk-soft text-fn-talk-icon";

/** One of the services at work: a press anywhere on the row opens its panel, except on the switches
 *  that stand in it. */
export function ServiceRow({
  kind,
  icon,
  name,
  value,
  tags,
  children,
  controls,
  panel,
  onMore,
  testId,
  state,
}: ServiceRowProps) {
  const t = useT();
  return (
    <div
      className="group relative flex min-h-[3.6rem] items-center gap-3 rounded-row px-2.5 py-1.5 transition-colors hover:bg-nav-active hover:shadow-row"
      data-testid={testId}
      data-state={state}>
      <Popover
        panel
        align="end"
        label={name}
        triggerLabel={t("home.services.open", { name, value })}
        className="absolute! inset-0"
        triggerClassName="absolute inset-0 flex items-center justify-end rounded-row pr-2.5 text-fg-subtle"
        trigger={<Icon name="chevronDown" size={16} />}
        data-testid={`${testId}-open`}>
        {(close) => (
          <div className="flex flex-col gap-3.5">
            {panel}
            <div className="flex justify-end border-t border-line pt-2.5">
              <Button
                variant="text"
                size="sm"
                data-testid={`${testId}-more`}
                onClick={() => {
                  close();
                  onMore();
                }}>
                {t("home.services.more")}
                <Icon name="chevronRight" size={14} />
              </Button>
            </div>
          </div>
        )}
      </Popover>
      {icon === undefined ? (
        <FunctionIcon kind={kind} size={32} className="pointer-events-none relative" />
      ) : (
        <span
          aria-hidden
          className={cx(
            "pointer-events-none relative grid size-[32px] shrink-0 place-items-center rounded-[10px]",
            GLYPH,
          )}>
          <Icon name={icon} size={16} />
        </span>
      )}
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="shrink-0 text-body font-medium whitespace-nowrap text-fg">{name}</h3>
          {tags}
        </div>
        <div className="flex min-w-0 items-center text-aux text-fg-muted">{children}</div>
      </div>
      {controls !== undefined && (
        <div className="relative flex shrink-0 items-center gap-2">{controls}</div>
      )}
      {/* Room for the chevron, which belongs to the button behind. */}
      <span aria-hidden className="pointer-events-none w-4 shrink-0" />
    </div>
  );
}
