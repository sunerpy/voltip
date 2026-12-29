import { activationHint, groupByDay, takeKeys } from "@voltip/shared";
import { Button, Card, EmptyState, Icon, cx, useI18n, useUiState } from "@voltip/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "../../app/router";
import { dayStarts, useRowsThatFit } from "../history/recent-rows";
import { RecentRow } from "./RecentRow";

/** The newest entries of the history by day, each opened in place; 全部历史 has the rest. */
export function RecentCard({ now }: { now: number }) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const entries = state.history_recent;
  const list = useRef<HTMLDivElement>(null);
  const rows = useRowsThatFit(list, 4, dayStarts(entries));
  const [open, setOpen] = useState<string | undefined>(undefined);
  const { talk } = takeKeys(state, t);
  const shown = entries.slice(0, rows);
  // A removal or a smaller viewport can move the open entry out of the list.
  // Do not silently reopen it when a later resize brings it back.
  if (open && !shown.some((entry) => entry.id === open)) setOpen(undefined);

  useLayoutEffect(() => {
    const area = list.current;
    if (!open || !area || area.scrollHeight <= area.clientHeight) return;
    const item = area.querySelector<HTMLElement>(".home-recent-open");
    if (!item) return;
    // scrollIntoView would also move the outer page. Keep the row in place
    // when possible, revealing its start for details taller than the viewport.
    const visible = area.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    const top = row.top - visible.top;
    const bottom = row.bottom - visible.top - area.clientHeight;
    if (top < 0 || bottom > 0) area.scrollTop += Math.min(top, Math.max(0, bottom));
  }, [open]);
  return (
    <section
      className="home-section home-recent relative z-10 flex min-w-0 flex-1 flex-col has-[button[aria-expanded=true]]:z-40"
      data-testid="home-recent">
      <div className="home-section-head">
        <h2 className="text-section font-semibold text-fg">{t("home.recent.title")}</h2>
        <Button
          variant="text"
          size="sm"
          className="pr-0!"
          onClick={() => {
            navigate({ name: "history" });
          }}>
          {t("home.recent.all")}
          <Icon name="chevronRight" size={14} />
        </Button>
      </div>
      <Card
        padding="none"
        className="desktop-card home-recent-panel @container flex min-w-0 flex-1 flex-col">
        <div
          ref={list}
          className={cx(
            "home-recent-list min-h-0",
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
                  className="home-recent-day flex items-center justify-between gap-2">
                  <span>{group.day}</span>
                  <span className="text-aux font-normal text-fg-muted tabular-nums">
                    {t("count.entries", { n: group.items.length })}
                  </span>
                </h3>
                <ul className="flex flex-col">
                  {group.items.map((entry) => (
                    <RecentRow
                      key={entry.id}
                      entry={entry}
                      now={now}
                      open={open === entry.id}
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
    </section>
  );
}
