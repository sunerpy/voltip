import { Button, FunctionIcon, type FunctionKind, Icon, Popover, cx, useT } from "@voltip/ui";
import type { ReactNode } from "react";
import { ROW_PAD } from "./row-pad";

export interface ServiceRowProps {
  kind: FunctionKind;
  /** Another glyph on the same block: recognition takes the waveform. */
  icon?: "wave" | "speaker";
  name: string;
  /** The model or the device in use, for the row's accessible name. */
  value: string;
  /** What stands after the name: the model, the device. */
  children: ReactNode;
  /** Short tags at the end of the line. */
  tags?: ReactNode;
  /** What is said under the line: it takes none of the line's room. */
  note?: ReactNode;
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

/** The parts of a row's line. The first is cut when it is too long; a later one that has no room
 *  beside it is left out whole, and so is all of it where only a letter or two would show: the panel
 *  says it. */
export function ServiceLine({ children }: { children: ReactNode }) {
  return (
    <span className="hidden h-[1.5em] min-w-0 flex-wrap content-start items-center gap-x-1 overflow-hidden leading-normal [&>*]:max-w-full [&>*]:truncate @min-[4em]/line:flex">
      {children}
    </span>
  );
}

/** One of the services at work: a press anywhere on the row opens its panel, except on the switches
 *  that stand in it. */
export function ServiceRow({
  kind,
  icon,
  name,
  value,
  tags,
  note,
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
      className={cx(
        "home-service group relative flex min-h-[2.5rem] items-center gap-2.5 rounded-row py-1 transition-colors hover:bg-nav-active",
        ROW_PAD,
      )}
      data-testid={testId}
      data-state={state}>
      <Popover
        panel
        align="end"
        label={name}
        triggerLabel={t("home.services.open", { name, value })}
        className="absolute! inset-0"
        triggerClassName={cx(
          "absolute inset-0 flex items-center justify-end rounded-row text-fg-subtle",
          ROW_PAD,
        )}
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
        <FunctionIcon kind={kind} size={30} className="pointer-events-none relative" />
      ) : (
        <span
          aria-hidden
          className={cx(
            "pointer-events-none relative grid size-[30px] shrink-0 place-items-center rounded-[10px]",
            GLYPH,
          )}>
          <Icon name={icon} size={16} />
        </span>
      )}
      <div className="home-service-info pointer-events-none relative flex min-w-0 flex-1 items-center gap-2">
        {/* Names of up to four characters leave what follows them in one column. */}
        <h3 className="min-w-[4.2em] shrink-0 text-body font-medium whitespace-nowrap text-fg">
          {name}
        </h3>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2" data-testid="home-row-line">
            <div className="@container/line min-w-0 flex-1 text-aux text-fg-muted">{children}</div>
            {tags}
          </div>
          {note}
        </div>
      </div>
      {controls !== undefined && (
        <div className="relative flex shrink-0 items-center gap-2">{controls}</div>
      )}
      {/* Room for the chevron, which belongs to the button behind. */}
      <span aria-hidden className="pointer-events-none w-4 shrink-0" />
    </div>
  );
}
