import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { cx } from "../../cx";
import { useT } from "../../i18n/I18nProvider";
import { Icon } from "../Icon";
import { Keycap, type KeycapProps } from "../Keycap";
import { Lamp } from "../Lamp";

// The small parts of the pill: what a take is, where it comes from and goes to, its clock, and what
// there is to know about it.

/** The take's kind (`编辑`), leading the box in the take's colour. */
export function KindTag({ label }: { label: string }) {
  return (
    <span
      className="shrink-0 rounded-tag bg-(--pill-soft) px-2 py-0.5 font-medium text-(--pill-ink)"
      data-testid="pill-tag">
      {label}
    </span>
  );
}

/** Words that belong together, a dot between them; on a second line where one has no room.
 *
 *  The dots are elements of their own, not a style of every part but the last: WebKitGTK does not
 *  always style a part again when `预览` joins the row after it. A child that draws nothing must be
 *  left out, not be empty. */
export function Dotted({ children }: { children: ReactNode }) {
  const parts = Children.toArray(children);
  return (
    <span className="flex min-w-0 flex-wrap items-center text-pill-muted" data-testid="pill-about">
      {parts.map((part, at) => (
        <span key={isValidElement(part) ? part.key : at} className="flex min-w-0 items-center">
          {part}
          {at < parts.length - 1 && <span className="mx-[0.45em] shrink-0">·</span>}
        </span>
      ))}
    </span>
  );
}

/** A text that holds a dot of its own (`预览 · 本地模型`) within a [`Dotted`] row: its dot has the
 *  room the row's have, not the narrow spaces of the text. */
export function DottedText({ text }: { text: string }) {
  const [first = "", ...rest] = text.split(" · ");
  return (
    <>
      {first}
      {rest.map((part) => (
        <Fragment key={part}>
          <span className="mx-[0.2em]"> · </span>
          {part}
        </Fragment>
      ))}
    </>
  );
}

/** That the text in the box is the take's own, no longer the preview. */
export function ResultTag({ children }: { children: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-baseline gap-1 font-medium text-(--pill-ink)"
      data-testid="pill-result-tag">
      {/* The line keeps its height: the words set the baseline, not the check. */}
      <Icon name="check" size={12} strokeWidth={2.6} className="self-center" />
      {children}
    </span>
  );
}

/** What the take records. */
export function SourceTag({ name }: { name: string }) {
  return (
    <span className="shrink-0" data-testid="pill-source">
      {name}
    </span>
  );
}

/** Where the audio goes, or what the current step runs with. */
export function ModeTag({ children }: { children: string }) {
  return <span className="shrink-0">{children}</span>;
}

/** The matched scene's name (the user's text, clipped), titled `场景：<name>`. */
export function SceneTag({ name }: { name: string }) {
  const t = useT();
  return (
    <span
      className="max-w-[10em] min-w-0 truncate"
      data-testid="pill-scene"
      title={t("ui.pill.scene", { name })}>
      {name}
    </span>
  );
}

/** A long take's recognition count next to the timer. */
export function SegmentCount({ text }: { text: string | undefined }) {
  if (text === undefined || text.length === 0) return null;
  return (
    <span className="shrink-0" data-testid="pill-progress">
      {text}
    </span>
  );
}

/** Why the inserted text is not polished, or what happens to the rest of a take's text: a warning
 *  lamp and the reason, on as many lines as it takes. */
export function NoteTag({
  text,
  testId = "pill-note",
}: {
  text: string | undefined;
  testId?: string;
}) {
  if (text === undefined || text.length === 0) return null;
  return (
    <span
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-tag bg-fn-warn-soft px-2 py-0.5 leading-normal text-fn-warn-text"
      data-testid={testId}>
      <Lamp tone="warn" size={6} />
      <span className="min-w-0 break-words whitespace-normal">{text}</span>
    </span>
  );
}

/** What a result card's last button did (docs/dictation.md §28). */
export function FeedbackTag({ text }: { text: string }) {
  return (
    <span className="min-w-0 truncate text-pill-muted" title={text} data-testid="pill-feedback">
      {text}
    </span>
  );
}

/** How to end a take that a single press began, for the first few of them, and how to give it up
 *  where Esc does. */
export function KeyHint({
  stop,
  cancelKey,
}: {
  stop: readonly KeycapProps["children"][];
  cancelKey: boolean;
}) {
  const t = useT();
  const around = (text: string, key: ReactNode) => {
    const [before = "", after = ""] = text.split(KEY_MARK);
    return (
      <span className="inline-flex items-center gap-1.5">
        {before.trim().length > 0 && <span>{before.trim()}</span>}
        {key}
        {after.trim().length > 0 && <span>{after.trim()}</span>}
      </span>
    );
  };
  return (
    <span
      className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-pill-muted"
      data-testid="pill-key-hint">
      {around(
        t("ui.pill.keyHint.stop", { key: KEY_MARK }),
        <span className="inline-flex items-center gap-1">
          {stop.map((cap) => (
            <Keycap key={cap} size="sm">
              {cap}
            </Keycap>
          ))}
        </span>,
      )}
      {cancelKey && (
        <>
          <span aria-hidden>·</span>
          {around(t("ui.pill.keyHint.cancel", { key: KEY_MARK }), <Keycap size="sm">Esc</Keycap>)}
        </>
      )}
    </span>
  );
}
/** Stands for the key in a sentence until its keycap takes the place. */
const KEY_MARK = "\u0001";

/** A round button of the capsule: ending the take, or giving it up. */
export function RoundButton({
  icon,
  label,
  size,
  quiet = false,
  onClick,
}: {
  icon: "check" | "x";
  label: string;
  size: number;
  /** Drawn as its mark alone until the pointer is on it. */
  quiet?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      style={{ width: size, height: size }}
      className={cx(
        "flex shrink-0 items-center justify-center rounded-full transition-colors",
        quiet
          ? "text-pill-muted hover:bg-fn-danger-soft hover:text-fn-danger-text"
          : "bg-(--pill-soft) text-(--pill-ink) hover:brightness-[0.97]",
      )}>
      <Icon name={icon} size={Math.round(size * 0.54)} strokeWidth={quiet ? 2 : 2.3} />
    </button>
  );
}
