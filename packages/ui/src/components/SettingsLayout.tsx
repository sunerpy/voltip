import { type SettingsSummaryItem, summaryText } from "@voltip/shared";
import { Fragment, type ReactNode, createContext, useContext, useId, useState } from "react";
import { cx } from "../cx";
import { useI18n, useT } from "../i18n/I18nProvider";
import { usePresentation } from "../presentation/PresentationProvider";
import { Icon } from "./Icon";
import { SettingIcon, type SettingIconProps } from "./StatusRow";
import { LampText, type LampTextProps } from "./LampText";

export interface SettingsPaneProps {
  /** Pane title; absent where the frame around the pane already shows it (the settings' header). */
  title?: ReactNode;
  /** One sentence under the title. */
  lede?: ReactNode;
  /** Right side of the title row (a pane-wide action). */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/** One settings page: title + lede, then its sections 24 px apart, or its parts (`SettingsPart`)
 *  36 px apart. Every pane uses it, so titles, spacing and section rhythm are the same everywhere. */
export function SettingsPane({
  title,
  lede,
  actions,
  children,
  className,
  ...rest
}: SettingsPaneProps) {
  return (
    <div
      className={cx("flex flex-col gap-6 has-[>[data-part]]:gap-9", className)}
      data-testid={rest["data-testid"]}>
      {(title !== undefined || lede !== undefined || actions !== undefined) && (
        <header className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            {title !== undefined && <h2 className="text-section font-semibold text-fg">{title}</h2>}
            {lede !== undefined && <p className="text-body leading-normal text-fg-muted">{lede}</p>}
          </div>
          {actions !== undefined && (
            <div className="flex shrink-0 items-center gap-2">{actions}</div>
          )}
        </header>
      )}
      {children}
    </div>
  );
}

/** Whether a section stands inside a part: its heading is one level below the part's. */
const InPart = createContext(false);

export interface SettingsPartProps {
  /** The part's id in the catalogue (`SETTINGS_PARTS`), which a link to it names. */
  id: string;
  title: ReactNode;
  /** A sentence under the title. */
  description?: ReactNode;
  /** Right side of the title row: a count, a small action. */
  aside?: ReactNode;
  children: ReactNode;
  /** The part is one setting as a whole (场景): its anchor in the catalogue. */
  anchor?: string;
  "data-testid"?: string;
}

/** One part of a settings page that has several: a heading over its rows and sections, with 更多选项
 *  (`SettingsAdvanced`) last. */
export function SettingsPart({
  id,
  title,
  description,
  aside,
  children,
  anchor,
  ...rest
}: SettingsPartProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex scroll-mt-2 flex-col gap-4 outline-none"
      data-part={id}
      data-setting={anchor}
      data-testid={rest["data-testid"] ?? `part-${id}`}>
      <div className="flex flex-col gap-1">
        <div className="flex min-h-7 items-center justify-between gap-3">
          <h3 id={headingId} className="text-section font-semibold text-fg">
            {title}
          </h3>
          {aside !== undefined && (
            <div className="flex min-w-0 items-center gap-2 text-caption">{aside}</div>
          )}
        </div>
        {description !== undefined && (
          <p className="text-aux leading-normal text-fg-muted">{description}</p>
        )}
      </div>
      <InPart value={true}>{children}</InPart>
    </section>
  );
}

export interface SettingsSectionProps {
  /** What the section is about. */
  title: ReactNode;
  /** A sentence under the label. */
  description?: ReactNode;
  /** Right side of the label row: a status lamp, a count, a small action. */
  aside?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** The setting's anchor in the catalogue (`data-setting`, docs/frontend.md §4). */
  anchor?: string;
  "data-testid"?: string;
  /** Extra attributes some tests read (`data-state`, `data-mode`, …). */
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
}

/** A labelled block inside a pane: heading + aside, optional description, content 12 px below. The
 *  heading is a real one, so screen readers can jump between sections; inside a part it is smaller
 *  than the part's. On the phone it is the small label over a group. */
export function SettingsSection({
  title,
  description,
  aside,
  children,
  className,
  anchor,
  data,
  ...rest
}: SettingsSectionProps) {
  const headingId = useId();
  const inPart = useContext(InPart);
  const touch = usePresentation() === "touch";
  const Heading = inPart ? "h4" : "h3";
  return (
    <section
      aria-labelledby={headingId}
      className={cx("flex flex-col gap-3", className)}
      data-testid={rest["data-testid"]}
      data-setting={anchor}
      {...data}>
      <div className="flex min-h-5 items-center justify-between gap-3">
        <Heading
          id={headingId}
          data-section-title=""
          className={
            touch ? "eyebrow" : cx("font-semibold text-fg", inPart ? "text-body" : "text-section")
          }>
          {title}
        </Heading>
        {aside !== undefined && (
          <div className="flex min-w-0 items-center gap-2 text-caption">{aside}</div>
        )}
      </div>
      {description !== undefined && (
        <p className="text-aux leading-normal text-fg-muted">{description}</p>
      )}
      {children}
    </section>
  );
}

const ROWS_PANEL = "rounded-panel border border-panel-edge bg-panel px-5 shadow-panel";

/** The card a list of `StatusRow`s sits in, the same panel as the cards of the pages; inside 更多选项
 *  the rows are part of its card. */
export function SettingsRows({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-rows className={cx(ROWS_PANEL, className)}>
      {children}
    </div>
  );
}

export interface CardGridProps {
  children: ReactNode;
  /** Smallest card width in px at the default 字号; columns follow the pane width. */
  min?: number;
  role?: "list" | "listbox";
  "aria-label"?: string;
  className?: string;
}

/** Fluid card grid: as many columns as fit at `min` px, more of them with larger text, never a fixed
 *  panel width. */
export function CardGrid({ children, min = 300, role, className, ...rest }: CardGridProps) {
  return (
    <div
      role={role}
      aria-label={rest["aria-label"]}
      className={cx("grid gap-4", className)}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, calc(${min}px * var(--type-scale, 1))), 1fr))`,
      }}>
      {children}
    </div>
  );
}

export interface SettingsSummaryProps {
  items: readonly SettingsSummaryItem[];
}

/** `中继：已连接 · 常开配对：开`: the settings and their values in one line, the names muted and the
 *  values in the text colour; 均为默认设置 when there is none to name. Where the line is cut off, a
 *  hover gives the whole of it. */
export function SettingsSummary({ items }: SettingsSummaryProps) {
  const i18n = useI18n();
  const { t } = i18n;
  if (items.length === 0)
    return <span className="block truncate text-fg-muted">{t("settings.advancedDefault")}</span>;
  return (
    <span
      className="block truncate text-fg-muted"
      onMouseEnter={(e) => {
        const line = e.currentTarget;
        if (line.scrollWidth > line.clientWidth) line.title = summaryText(items, i18n);
        else line.removeAttribute("title");
      }}>
      {items.map(({ label, value }, i) => (
        <Fragment key={label}>
          {i > 0 && " · "}
          <span className="text-fg-muted">
            {t("settings.summaryItem", { name: label, value: "" })}
          </span>
          <span className="text-fg">{value}</span>
        </Fragment>
      ))}
    </span>
  );
}

export interface SettingsAdvancedProps {
  /** Name the settings hidden inside. A generic heading remains available for other surfaces. */
  label?: string;
  /** What the rows inside are set to, in one line, while they are folded away. */
  summary?: ReactNode;
  /** Something inside needs attention: unfold by itself. */
  alert?: boolean;
  children: ReactNode;
  "data-testid"?: string;
}

/** 更多选项: the rows few people change, folded away until asked for (docs/frontend.md §4). A native
 *  `details`, so the rows stay in the page: the settings search opens it to show the row it leads
 *  to, and the webview's own find does too. */
export function SettingsAdvanced({
  label,
  summary,
  alert = false,
  children,
  ...rest
}: SettingsAdvancedProps) {
  const t = useT();
  const [open, setOpen] = useState(alert);
  const [alerted, setAlerted] = useState(alert);
  // Once per alert: folding it again is up to the user.
  if (alerted !== alert) {
    setAlerted(alert);
    if (alert) setOpen(true);
  }
  return (
    <details
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
      className={cx(
        "group",
        ROWS_PANEL,
        "[&_[data-rows]]:rounded-none [&_[data-rows]]:border-0 [&_[data-rows]]:bg-transparent [&_[data-rows]]:px-0 [&_[data-rows]]:shadow-none",
      )}
      data-testid={rest["data-testid"]}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-control py-2 select-none [&::-webkit-details-marker]:hidden">
        <Icon
          name="chevronRight"
          size={14}
          className="shrink-0 text-fg-muted transition-transform group-open:rotate-90"
        />
        <span className="max-w-[65%] text-body font-medium text-fg">
          {label ?? t("settings.advanced")}
        </span>
        {summary !== undefined && (
          <span className="min-w-0 flex-1 truncate text-right text-aux text-fg-muted group-open:invisible">
            {summary}
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-6 border-t border-border pb-2 [&>:not([data-rows]):first-child]:pt-4">
        {children}
      </div>
    </details>
  );
}

export interface SettingsLinkRowProps extends SettingIconProps {
  label: ReactNode;
  help?: ReactNode;
  /** The state of what the row leads to. */
  value?: ReactNode;
  /** A lamp before the value; none for a plain one. */
  tone?: LampTextProps["tone"];
  /** Under the value: a second fact (`安全提示`). */
  note?: ReactNode;
  onOpen: () => void;
  disabled?: boolean;
  anchor?: string;
  "data-testid"?: string;
}

/** A row that leads to the page with the full control: what it is and its state now, a chevron at
 *  the end. The whole row is the button. */
export function SettingsLinkRow({
  label,
  icon,
  iconKind,
  help,
  value,
  tone,
  note,
  onOpen,
  disabled,
  anchor,
  ...rest
}: SettingsLinkRowProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      data-setting-row="link"
      data-setting={anchor}
      data-testid={rest["data-testid"]}
      className="group flex min-h-[52px] w-full items-center gap-4 border-b border-border py-3 text-left last:border-b-0 disabled:opacity-60">
      <SettingIcon icon={icon} iconKind={iconKind} />
      <span data-row-label="" className="min-w-0 flex-1">
        <span className="block text-body font-medium text-fg">{label}</span>
        {help !== undefined && (
          <span className="mt-0.5 block text-aux leading-normal text-fg-muted">{help}</span>
        )}
      </span>
      <span data-row-control="" className="flex max-w-[60%] min-w-0 items-center gap-2">
        <span className="flex min-w-0 flex-col items-end gap-1">
          {value !== undefined &&
            (tone === undefined ? (
              <span className="max-w-full truncate text-aux text-fg-muted">{value}</span>
            ) : (
              <LampText tone={tone} size="sm">
                {value}
              </LampText>
            ))}
          {note !== undefined && <span className="text-caption text-fg-subtle">{note}</span>}
        </span>
        <Icon
          name="chevronRight"
          size={15}
          className="shrink-0 text-fg-subtle group-enabled:group-hover:text-fg"
        />
      </span>
    </button>
  );
}
