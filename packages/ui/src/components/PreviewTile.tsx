import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { cx } from "../cx";
import { Icon } from "./Icon";

export interface PreviewTileProps {
  name: string;
  /** Right of the name, one or two words. */
  caption?: ReactNode;
  /** Under the name: what the choice does. */
  description?: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  /** What stands before the name: a sun, a moon, or both for a pair. */
  glyph?: ReactNode;
  /** The picture of the choice. */
  children: ReactNode;
  /** The pointer or the focus came to the tile, or left it: a moving picture plays meanwhile. */
  onWatch?: (watched: boolean) => void;
  tabIndex?: number;
  value?: string;
}

/** One radio with a picture of what it chooses: the picture in a frame, the accent's ring and a
 *  check while it is chosen, and the name under it. */
export function PreviewTile({
  name,
  caption,
  description,
  selected,
  disabled = false,
  onSelect,
  glyph,
  children,
  onWatch,
  tabIndex,
  value,
}: PreviewTileProps) {
  const describedBy = useId();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={name}
      aria-describedby={description === undefined ? undefined : describedBy}
      disabled={disabled}
      tabIndex={tabIndex}
      data-value={value}
      onClick={onSelect}
      onPointerEnter={() => onWatch?.(true)}
      onPointerLeave={() => onWatch?.(false)}
      onFocus={() => onWatch?.(true)}
      onBlur={() => onWatch?.(false)}
      className={cx(
        "group flex w-full min-w-0 flex-col gap-2 rounded-inner text-left",
        disabled && "cursor-not-allowed opacity-50",
      )}>
      <span
        className={cx(
          "relative flex w-full overflow-hidden rounded-inner border transition-colors",
          selected
            ? "border-accent-text ring-1 ring-accent-text"
            : "border-line group-enabled:group-hover:border-fg-subtle",
        )}>
        {children}
        {selected && (
          <span className="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-primary text-primary-fg">
            <Icon name="check" size={10} strokeWidth={3} />
          </span>
        )}
      </span>
      {/* A long name takes a second line; its caption stays beside the first, in a line of its own
          height so that it does not make this one taller than the other tiles'. */}
      <span className="flex w-full min-w-0 items-baseline gap-1.5 px-0.5">
        {glyph !== undefined && (
          <span className="flex shrink-0 self-center text-fg-muted">{glyph}</span>
        )}
        <span className="min-w-0 text-control leading-snug font-medium wrap-break-word text-fg">
          {name}
        </span>
        {caption !== undefined && (
          <span className="ml-auto shrink-0 text-caption leading-none text-fg-muted">
            {caption}
          </span>
        )}
      </span>
      {description !== undefined && (
        <span id={describedBy} className="-mt-1 px-0.5 text-aux leading-normal text-fg-muted">
          {description}
        </span>
      )}
    </button>
  );
}

const STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/** The arrow keys, Home and End in a radio group whose radios are buttons: they go to another radio
 *  and choose it, around the ends. */
export function moveInRadioGroup(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:enabled')];
  const at = radios.findIndex((radio) => radio === e.target);
  const step = STEP[e.key];
  if (at < 0 || (step === undefined && e.key !== "Home" && e.key !== "End")) return;
  const to =
    step === undefined
      ? e.key === "Home"
        ? 0
        : radios.length - 1
      : (at + step + radios.length) % radios.length;
  e.preventDefault();
  radios[to]?.focus();
  radios[to]?.click();
}

export interface PreviewTileOption<V extends string> {
  value: V;
  name: string;
  caption?: ReactNode;
  description?: string;
  /** The name of the group it belongs to; the options of one stand together under it. */
  group?: string;
}

export interface PreviewTilesProps<V extends string> {
  label: string;
  options: readonly PreviewTileOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** The picture of a choice; `playing` while it is the chosen one, or the pointer or the focus is
   *  on it. */
  preview: (value: V, playing: boolean) => ReactNode;
  /** The narrowest tile, in px: as many stand in a row as fit, and they share its width. */
  min?: number;
  /** The columns instead, as classes that may follow the tiles' own room (`@min-[…]:`): for a
   *  number of tiles that would leave one in a row by itself. */
  columns?: string;
  className?: string;
}

/** Tiles of which one is chosen: one stop for Tab, and the arrow keys choose. */
export function PreviewTiles<V extends string>({
  label,
  options,
  value,
  onChange,
  preview,
  min = 160,
  columns,
  className,
}: PreviewTilesProps<V>) {
  const [watched, setWatched] = useState<V>();
  const known = options.some((option) => option.value === value);
  const first = options[0]?.value;
  const groups = [...new Set(options.map((option) => option.group))];
  const grid = {
    className: cx("grid gap-x-3 gap-y-4", columns),
    style:
      columns === undefined
        ? { gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))` }
        : undefined,
  };
  const tile = ({ group: _, ...option }: PreviewTileOption<V>) => {
    const selected = option.value === value;
    return (
      <PreviewTile
        key={option.value}
        {...option}
        selected={selected}
        tabIndex={selected || (!known && option.value === first) ? 0 : -1}
        onSelect={() => {
          onChange(option.value);
        }}
        onWatch={(on) => {
          setWatched((now) => (on ? option.value : now === option.value ? undefined : now));
        }}>
        {preview(option.value, selected || watched === option.value)}
      </PreviewTile>
    );
  };
  const radios = { role: "radiogroup", "aria-label": label, onKeyDown: moveInRadioGroup } as const;
  if (groups.length < 2) {
    return (
      <div {...radios} className={cx("@container", className)}>
        <div {...grid}>{options.map(tile)}</div>
      </div>
    );
  }
  return (
    <div {...radios} className={cx("@container flex flex-col gap-5", className)}>
      {groups.map((group) => (
        <div key={group} role="group" aria-label={group} className="flex flex-col gap-2">
          <span aria-hidden className="text-aux font-medium text-fg-muted">
            {group}
          </span>
          <div {...grid}>{options.filter((option) => option.group === group).map(tile)}</div>
        </div>
      ))}
    </div>
  );
}
