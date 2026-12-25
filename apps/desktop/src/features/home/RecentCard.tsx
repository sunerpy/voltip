import { activationHint, groupByDay, takeKeys } from "@voltip/shared";
import { Button, Card, EmptyState, Icon, cx, useI18n, useUiState } from "@voltip/ui";
import { type RefObject, useState } from "react";
import { useRouter } from "../../app/router";
import { RecentRow, hasOrigin } from "./RecentRow";
import { LIST_PAD, ROW_PAD } from "./row-pad";

/** The newest entries of the history by day, each opened in place; 全部历史 has the rest. */
export function RecentCard({
  card,
  list,
  rows,
  now,
  onOpenChange,
}: {
  card: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLDivElement | null>;
  /** How many of the newest entries there is room for. */
  rows: number;
  now: number;
  /** Before an entry opens, and before the last one closes. */
  onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const entries = state.history_recent;
  const [open, setOpen] = useState<string | undefined>(undefined);
  const { talk } = takeKeys(state, t);
  const shown = entries.slice(0, rows);
  const origins = shown.some(hasOrigin);
  return (
    <Card
      ref={card}
      padding="none"
      className="@container relative z-10 flex min-w-0 flex-1 flex-col pt-[var(--card-pad)] pb-3 has-[button[aria-expanded=true]]:z-40"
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
      <div
        ref={list}
        className={cx(
          "mt-1",
          LIST_PAD,
          entries.length === 0 && "flex flex-1 flex-col justify-center",
        )}
        data-testid="home-recent-list">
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
                      onOpenChange(next);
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
