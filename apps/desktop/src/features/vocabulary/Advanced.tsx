import { Icon, useT } from "@voltip/ui";
import type { ReactNode } from "react";

export interface AdvancedProps {
  /** One fact per line. */
  lines: readonly ReactNode[];
  "data-testid"?: string;
}

/** 高级 above the dictionary's and the rules' list: how the matching works, the limits, the
 *  file format — what few people need, folded away until asked for. */
export function Advanced({ lines, ...rest }: AdvancedProps) {
  const t = useT();
  return (
    <details
      className="vocab-advanced group text-aux text-fg-muted"
      data-testid={rest["data-testid"]}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-8 py-0.5 font-medium select-none hover:text-fg [&::-webkit-details-marker]:hidden">
        {t("common.advanced")}
        <Icon
          name="chevronDown"
          size={14}
          className="shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <ul className="flex flex-col gap-2 leading-normal">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </details>
  );
}
