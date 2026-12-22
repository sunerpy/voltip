import { cx } from "@voltip/ui";

/** The soft hues an app's letter tile takes, picked by the app's id so that an app keeps its colour
 *  from row to row. */
const APP_HUES = [
  "bg-accent-soft text-accent-text",
  "bg-ok-soft text-ok-text",
  "bg-warning-soft text-warning",
  "bg-info-soft text-info",
] as const;

export function appHue(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 1009;
  return APP_HUES[h % APP_HUES.length] ?? APP_HUES[0];
}

/** An application as the first letter of its name on its own colour. */
export function AppTile({ app }: { app: { id: string; name: string } }) {
  return (
    <span
      aria-hidden
      data-testid="home-app"
      className={cx(
        "grid size-[1.65rem] shrink-0 place-items-center rounded-[0.5rem] text-aux font-bold",
        appHue(app.id),
      )}>
      {Array.from(app.name)[0]?.toUpperCase()}
    </span>
  );
}
