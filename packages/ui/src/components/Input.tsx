import {
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  useId,
} from "react";
import { cx } from "../cx";
import { usePresentation } from "../presentation/PresentationProvider";
import { NO_TAP_HIGHLIGHT, TOUCH_FIELD_TARGET } from "../presentation/touch";
import { Icon, type IconName } from "./Icon";
import { Keycaps } from "./Keycap";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  icon?: IconName;
  /** Keycap hint at the right edge (e.g. `Ctrl F`). */
  keys?: string;
  mono?: boolean;
  error?: string;
  label?: string;
  help?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** A control inside the field at its right edge (a key field's show / hide button). */
  trailing?: ReactNode;
}

const SIZE_CLASS = {
  sm: "h-7 text-[12px]",
  md: "h-8 text-[13px]",
  lg: "h-11 text-[15px]",
} as const;

export function Input({
  icon,
  keys,
  mono = false,
  error,
  label,
  help,
  size = "md",
  trailing,
  className,
  id,
  ...rest
}: InputProps) {
  const touch = usePresentation() === "touch";
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  return (
    <div className={cx("flex flex-col gap-1", className, touch && NO_TAP_HIGHLIGHT)}>
      {label && (
        <label htmlFor={inputId} className="text-[12px] text-fg-muted">
          {label}
        </label>
      )}
      <div
        className={cx(
          "flex items-center gap-2 rounded-control border border-field-edge bg-field px-2.5 transition-colors",
          "focus-within:border-fg focus-within:shadow-[0_0_0_1px_var(--fg)]",
          error &&
            "border-danger focus-within:border-danger focus-within:shadow-[0_0_0_1px_var(--danger)]",
          SIZE_CLASS[size],
          // The phone: the field takes taps 44 px tall, around its icon and keycaps too.
          touch && cx("touch-manipulation", TOUCH_FIELD_TARGET),
          trailing !== undefined && "pr-1",
        )}
        onClick={
          touch
            ? (e) => {
                const input = e.currentTarget.querySelector("input");
                // A press on the trailing control is that control's, not the field's.
                const onControl =
                  e.target instanceof Element && e.target.closest("button") !== null;
                if (input !== null && e.target !== input && !onControl) input.focus();
              }
            : undefined
        }>
        {icon && <Icon name={icon} size={14} className="shrink-0 text-fg-subtle" />}
        <input
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cx(
            "min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-subtle",
            mono && "mono",
            // Over the field's touch target, so a tap on the text still places the caret.
            touch && "relative",
          )}
          {...rest}
        />
        {keys && <Keycaps keys={keys} />}
        {trailing}
      </div>
      {error ? (
        <p id={errorId} className="text-[12px] text-danger">
          {error}
        </p>
      ) : (
        help && <p className="text-[12px] text-fg-subtle">{help}</p>
      )}
    </div>
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  label?: string;
}

/** At least 46 px tall with a single row (padding, leading and hairline), so on the phone it needs
 *  only the touch presentation's missing tap flash and double-tap zoom. */
export function Textarea({ mono = false, label, className, id, ...rest }: TextareaProps) {
  const touch = usePresentation() === "touch";
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className={cx("flex flex-col gap-1", className, touch && NO_TAP_HIGHLIGHT)}>
      {label && (
        <label htmlFor={inputId} className="text-[12px] text-fg-muted">
          {label}
        </label>
      )}
      <textarea
        id={inputId}
        className={cx(
          "w-full resize-none rounded-10 border border-field-edge bg-field p-3 text-[13px] leading-5 outline-none",
          "placeholder:text-fg-subtle focus:border-fg focus:shadow-[0_0_0_1px_var(--fg)]",
          mono && "mono",
          touch && "touch-manipulation",
        )}
        {...rest}
      />
    </div>
  );
}
