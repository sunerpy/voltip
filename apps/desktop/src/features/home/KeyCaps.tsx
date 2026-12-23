import type { KeyCaps as Caps } from "@voltip/shared";
import { Keycap, type KeycapSize, type KeycapTone, cx } from "@voltip/ui";

/** 「Right Alt」 as 「R Alt」; the languages that write the side in one character have nothing to
 *  shorten. */
export function shortKey(cap: string): string {
  return cap.replace(/^(Right|Left) (?=\S)/, (side) => `${side.charAt(0)} `);
}

/** The keys of one shortcut, pressed together: 「右 Alt」 + 「右 Shift」. */
export function KeyCaps({
  caps,
  size = "md",
  tone,
  wrap = false,
  pressed = false,
  className,
}: {
  caps: Caps;
  size?: KeycapSize;
  tone?: KeycapTone;
  /** Where there may be no room for all of them side by side. */
  wrap?: boolean;
  /** They are held down right now. */
  pressed?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center",
        size === "sm" ? "gap-1" : "gap-[0.35em]",
        wrap ? "min-w-0 flex-wrap" : "shrink-0",
        className,
      )}>
      {caps.map((cap, i) => (
        <span key={`${cap}-${i}`} className="inline-flex items-center gap-[inherit]">
          {i > 0 && (
            <span aria-hidden className="text-aux font-normal text-fg-subtle">
              +
            </span>
          )}
          <Keycap size={size} tone={tone} pressed={pressed}>
            {cap}
          </Keycap>
        </span>
      ))}
    </span>
  );
}
