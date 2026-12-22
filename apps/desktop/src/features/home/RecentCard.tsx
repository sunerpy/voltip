import { activationHint, groupByDay, startOfDay, takeKeys } from "@voltip/shared";
import { Button, Card, EmptyState, Icon, cx, useI18n, useUiState } from "@voltip/ui";
import { type RefObject, useRef, useState } from "react";
import { useRouter } from "../../app/router";
import { useRowsThatFit } from "../history/recent-rows";
import { RecentRow, hasOrigin } from "./RecentRow";
import { LIST_PAD, ROW_PAD } from "./row-pad";

/** The fewest rows; a taller window, or a taller column beside them, has more. */
const ROWS_MIN = 4;

/** The newest entries of the history by day, each opened in place; 全部历史 has the rest. */
export function RecentCard({
  page,
  aside,
  now,
}: {
  page: RefObject<HTMLElement | null>;
  /** The column beside the list, or under it in a narrow window. */
  aside: RefObject<HTMLElement | null>;
  now: number;
}) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const entries = state.history_recent;
  const card = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | undefined>(undefined);
  // The entries that begin a day bring its heading with them.
  const starts = entries.map(
    (entry, i) => i === 0 || startOfDay(entry.at_ms) !== startOfDay(entries[i - 1]?.at_ms ?? 0),
  );
  const rows = useRowsThatFit({ page, card, list, aside }, ROWS_MIN, starts);
  const { talk } = takeKeys(state, t);
  const shown = entries.slice(0, rows);
  const origins = shown.some(hasOrigin);
  return (
    <Card
      ref={card}
      padding="none"
      className="@container relative z-10 min-w-0 pt-[var(--card-pad)] pb-3 has-[button[aria-expanded=true]]:z-40"
      data-testid="home-recent">
      <div className="flex items-center justify-between gap-3 px-[var(--card-pad)]">
        <h2 className="text-section font-semibold text-fg">{t("home.recent.title")}</h2>
        <Button
          variant="text"
          size="sm"
          // Its arrow ends where the rows under it do.
          className="-mr-2.5"
          onClick={() => {
            navigate({ name: "history" });
          }}>
          {t("home.recent.all")}
          <Icon name="chevronRight" size={14} />
        </Button>
      </div>
      <div ref={list} className={cx("mt-1", LIST_PAD)} data-testid="home-recent-list">
        {entries.length === 0 ? (
          <EmptyState icon="mic" title={t("home.recent.emptyTitle")} className="min-h-[160px]">
            {t("home.recent.emptyBody")}
            {talk !== undefined && (
              <span className="mt-1 block text-aux">
                {activationHint(state.settings.activation, talk.join("+"), locale)}
              </span>
            )}
          </EmptyState>
        ) : (
          groupByDay(shown, now, locale).map((group) => (
            <section key={group.day} aria-label={group.day}>
              <h3
                data-recent-day
                className={cx("pt-2.5 pb-1 text-aux font-medium text-fg-subtle", ROW_PAD)}>
                {group.day}
              </h3>
              <ul className="flex flex-col">
                {group.items.map((entry) => (
                  <RecentRow
                    key={entry.id}
                    entry={entry}
                    now={now}
                    open={open === entry.id}
                    origins={origins}
                    onToggle={(next) => {
                      setOpen(next ? entry.id : undefined);
                    }}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </Card>
  );
}
