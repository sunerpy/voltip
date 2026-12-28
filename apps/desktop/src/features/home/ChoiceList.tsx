import { Icon, type MenuItem, type MenuSection, cx } from "@voltip/ui";
import type { KeyboardEvent, ReactNode } from "react";

type Choice = Extract<MenuItem, { kind: "radio" }>;

function isChoice(item: MenuItem): item is Choice {
  return item.kind === "radio";
}

/** The arrow keys move the focus and the choice stays: picking one may load a model, or send the
 *  recording somewhere else, so it takes a press. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (step === undefined) return;
  const rows = [
    ...e.currentTarget.querySelectorAll<HTMLButtonElement>("[role='radio']:not(:disabled)"),
  ];
  const at = rows.findIndex((row) => row === document.activeElement);
  e.preventDefault();
  rows[(at + step + rows.length) % rows.length]?.focus();
}

/** The choices of a menu (its `radio` rows, under their headings) laid out in a panel: the one in
 *  use on the accent's soft fill. */
export function ChoiceList({
  label,
  sections,
  onSelect,
  note,
  className,
  "data-testid": testId,
}: {
  label: string;
  sections: readonly MenuSection[];
  onSelect: (id: string) => void;
  /** A line under the choice in use. */
  note?: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  const groups = sections
    .map((section) => ({ label: section.label, choices: section.items.filter(isChoice) }))
    .filter((group) => group.choices.length > 0);
  const checked = groups.flatMap((group) => group.choices).find((choice) => choice.checked);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      onKeyDown={moveFocus}
      className={cx("-mx-1.5 flex max-h-[17rem] flex-col gap-1 overflow-y-auto", className)}>
      {groups.map((group, g) => (
        <div key={group.label ?? g} className="flex flex-col">
          {group.label !== undefined && groups.length > 1 && (
            <span className="px-3 pt-1.5 pb-0.5 text-caption text-fg-subtle">{group.label}</span>
          )}
          {group.choices.map((choice, i) => (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={choice.checked}
              disabled={choice.disabled}
              tabIndex={choice.checked || (checked === undefined && g + i === 0) ? 0 : -1}
              onClick={() => {
                if (!choice.checked) onSelect(choice.id);
              }}
              className={cx(
                "flex w-full items-center gap-3 rounded-control px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                choice.checked ? "bg-accent-soft" : "enabled:hover:bg-inset",
              )}>
              <span
                aria-hidden
                className={cx(
                  "grid size-[1.15rem] shrink-0 place-items-center rounded-full border",
                  choice.checked
                    ? "border-accent-text text-accent-text"
                    : "border-fg-subtle text-transparent",
                )}>
                <span className="size-[0.55rem] rounded-full bg-current" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cx(
                    "truncate text-control",
                    choice.checked ? "font-medium text-accent-text" : "text-fg",
                  )}
                  title={choice.label}
                  {...(choice.userText === true ? { "data-user-text": "" } : {})}>
                  {choice.label}
                </span>
                {choice.checked && note !== undefined && note}
              </span>
              {choice.detail !== undefined && (
                <span className="max-w-[45%] shrink-0 truncate text-caption text-fg-muted">
                  {choice.detail}
                </span>
              )}
              {choice.checked && <Icon name="check" size={15} className="text-accent-text" />}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
