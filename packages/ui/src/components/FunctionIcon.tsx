import { cx } from "../cx";
import { Icon, type IconName } from "./Icon";

/** What the app does, as it is shown everywhere: talking, translating, asking, polishing, editing a
 *  selection, the smart home, and the phone. */
export type FunctionKind = "talk" | "translate" | "ask" | "polish" | "edit" | "home" | "phone";

export const FUNCTION_ICONS: Readonly<Record<FunctionKind, IconName>> = {
  talk: "mic",
  translate: "translate",
  ask: "ask",
  polish: "sparkles",
  edit: "edit",
  home: "home",
  phone: "phone",
};

/** The block's soft colour and its glyph's. Voice edit is a part of asking, so it takes the
 *  question's colour; the phone takes the accent. */
const TONE_CLASS: Readonly<Record<FunctionKind, string>> = {
  talk: "bg-fn-talk-soft text-fn-talk-icon",
  translate: "bg-fn-translate-soft text-fn-translate-icon",
  ask: "bg-fn-ask-soft text-fn-ask-icon",
  polish: "bg-fn-polish-soft text-fn-polish-icon",
  edit: "bg-fn-ask-soft text-fn-ask-icon",
  home: "bg-fn-warn-soft text-fn-warn-icon",
  phone: "bg-accent-soft text-accent-text",
};

export interface FunctionIconProps {
  kind: FunctionKind;
  /** Two actions of one function can have different glyphs, e.g. spoken and selected text. */
  icon?: IconName;
  /** The block's side in px. */
  size?: number;
  /** Its name, when nothing beside it says what it is; decorative otherwise. */
  label?: string;
  className?: string;
}

/** The tinted block that stands for one function. */
export function FunctionIcon({ kind, icon, size = 40, label, className }: FunctionIconProps) {
  return (
    <span
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      data-function={kind}
      className={cx(
        "inline-flex shrink-0 items-center justify-center",
        TONE_CLASS[kind],
        className,
      )}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}>
      <Icon name={icon ?? FUNCTION_ICONS[kind]} size={Math.round(size * 0.48)} strokeWidth={1.9} />
    </span>
  );
}
