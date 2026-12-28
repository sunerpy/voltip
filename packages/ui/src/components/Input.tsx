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
  sm: "h-control-sm text-aux",
  md: "h-control text-control",
  lg: "h-11 text-body",
} as const;

/** The fonts of a field that takes a key, an address or an id: what is typed in the code font, and
 *  its placeholder too when that is an example of it. A placeholder of words is read, not typed. */
function monoClass(placeholder: string | undefined): string {
  const words = placeholder !== undefined && /\p{Script=Han}|\p{L} \p{L}/u.test(placeholder);
  return words ? "mono placeholder:font-ui" : "mono";
}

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
        <label htmlFor={inputId} className="text-aux text-fg-muted">
          {label}
        </label>
      )}
      <div
        className={cx(
          "flex items-center gap-2 rounded-control border border-field-edge bg-field px-2.5 transition-colors",
          "focus-within:border-accent-text focus-within:shadow-[0_0_0_3px_var(--accent-soft)]",
          error &&
            "border-danger focus-within:border-danger focus-within:shadow-[0_0_0_3px_var(--danger-soft)]",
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
            mono && monoClass(rest.placeholder),
            // Over the field's touch target, so a tap on the text still places the caret.
            touch && "relative",
          )}
          {...rest}
        />
        {keys && <Keycaps keys={keys} size="sm" />}
        {trailing}
      </div>
      {error ? (
        <p id={errorId} className="text-aux text-danger">
          {error}
        </p>
      ) : (
        help && <p className="text-aux text-fg-subtle">{help}</p>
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
        <label htmlFor={inputId} className="text-aux text-fg-muted">
          {label}
        </label>
      )}
      <textarea
        id={inputId}
        className={cx(
          "w-full resize-none rounded-inner border border-field-edge bg-field p-3 text-body leading-normal outline-none",
          "placeholder:text-fg-subtle focus:border-accent-text focus:shadow-[0_0_0_3px_var(--accent-soft)]",
          mono && monoClass(rest.placeholder),
          touch && "touch-manipulation",
        )}
        {...rest}
      />
    </div>
  );
}
