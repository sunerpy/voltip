import { cx } from "../cx";

/** `sm` for a hint inside a button, a field or a menu; `md` beside text; `lg` takes the size of the
 *  text it is given. */
export type KeycapSize = "sm" | "md" | "lg";
/** `danger`: the key that throws something away (the pill's Esc). `accent`: the one key a page is
 *  about, in the theme's accent. A function's name: the key that starts it, in that function's
 *  colour. */
export type KeycapTone = "default" | "danger" | "accent" | "talk" | "translate" | "ask";

export interface KeycapProps {
  children: string;
  tone?: KeycapTone;
  size?: KeycapSize;
  /** The key is held down: it sinks onto its base. */
  pressed?: boolean;
  className?: string;
}

const SIZE_CLASS: Record<KeycapSize, string> = {
  sm: "h-[1.75em] min-w-[1.75em] rounded-[0.56em] px-[0.5em] text-caption font-medium",
  md: "h-[2.08em] min-w-[2.08em] rounded-key px-[0.68em] text-aux font-medium",
  lg: "h-[2.1em] min-w-[2.1em] rounded-[0.55em] px-[0.68em] font-semibold",
};

const TONE_CLASS: Record<KeycapTone, string> = {
  default: "text-fg",
  danger: "text-danger [--key-base:46%] [--key-hue:var(--fn-danger)]",
  accent:
    "text-accent-text [--key-base:var(--key-main-base)] [--key-cast:var(--key-main-cast)] [--key-hue:var(--key-main-hue)] [--key-rim:var(--key-main-rim)] [--key-rise:var(--key-main-rise)] [--key-shade:var(--key-main-shade)]",
  talk: "text-fn-talk-text [--key-base:46%] [--key-hue:var(--fn-talk)]",
  translate: "text-fn-translate-text [--key-base:46%] [--key-hue:var(--fn-translate)]",
  ask: "text-fn-ask-text [--key-base:46%] [--key-hue:var(--fn-ask)]",
};

/** `<kbd>`: a raised key, its face lit from above over a base a little darker than it
 *  (`@utility keycap`, tokens.css). */
export function Keycap({
  children,
  tone = "default",
  size = "md",
  pressed = false,
  className,
}: KeycapProps) {
  return (
    <kbd
      data-pressed={pressed || undefined}
      className={cx(
        "keycap inline-flex shrink-0 items-center justify-center font-ui leading-none whitespace-nowrap",
        SIZE_CLASS[size],
        TONE_CLASS[tone],
        pressed && "keycap-pressed",
        className,
      )}>
      {children}
    </kbd>
  );
}

export interface KeycapsProps {
  /** `Ctrl+Alt+Space` or `Ctrl Alt Space`. */
  keys: string | readonly string[];
  /** Render `+` between caps (the home status row) instead of a gap. */
  plus?: boolean;
  tone?: KeycapTone;
  size?: KeycapSize;
  className?: string;
}

export function splitKeys(keys: string): string[] {
  return keys
    .split(/\s*\+\s*|\s+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

export function Keycaps({
  keys,
  plus = false,
  tone = "default",
  size = "md",
  className,
}: KeycapsProps) {
  const parts = typeof keys === "string" ? splitKeys(keys) : keys;
  const gap = size === "sm" ? "gap-1" : "gap-1.5";
  return (
    <span className={cx("inline-flex items-center", gap, className)} aria-label={parts.join(" ")}>
      {parts.map((part, i) => (
        <span key={`${part}-${i}`} className={cx("inline-flex items-center", gap)}>
          {plus && i > 0 && <span className="text-aux text-fg-muted">+</span>}
          <Keycap tone={tone} size={size}>
            {part}
          </Keycap>
        </span>
      ))}
    </span>
  );
}
