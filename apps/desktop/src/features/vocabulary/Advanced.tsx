import { Icon, useT } from "@voltip/ui";
import type { ReactNode } from "react";

export interface AdvancedProps {
  /** One fact per line. */
  lines: readonly ReactNode[];
  "data-testid"?: string;
}

/** 高级 at the foot of the dictionary's and the rules' list: how the matching works, the limits, the
 *  file format — what few people need, folded away until asked for. */
export function Advanced({ lines, ...rest }: AdvancedProps) {
  const t = useT();
  return (
    <details className="group text-aux text-fg-muted" data-testid={rest["data-testid"]}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-8 py-0.5 font-medium select-none hover:text-fg [&::-webkit-details-marker]:hidden">
        <Icon
          name="chevronRight"
          size={12}
          className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {t("common.advanced")}
      </summary>
      <ul className="mt-1 flex flex-col gap-1 pl-4 leading-normal">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </details>
  );
}
