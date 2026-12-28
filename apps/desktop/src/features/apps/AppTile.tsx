import { cx } from "@voltip/ui";
import { useState } from "react";
import { useAppIcon } from "./app-icons";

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

/** The tile at the head of a row, and the one before a name in a line of text. */
const SIZES = {
  row: {
    box: "size-[1.65rem] rounded-[0.5rem]",
    letter: "text-aux",
    icon: "[--app-icon-inset:0.2rem]",
  },
  line: {
    box: "size-4 rounded-[0.3rem]",
    letter: "text-[0.625rem] leading-none",
    icon: "[--app-icon-inset:0.125rem]",
  },
} as const;

/** An application by its icon, in the room and with the corners of the letter that stands for one
 *  without: the first letter of its name on its own colour. Its name is always beside it. */
export function AppTile({
  app,
  size = "row",
}: {
  app: { id: string; name: string };
  size?: keyof typeof SIZES;
}) {
  const icon = useAppIcon(app.id);
  // The one the webview could not draw.
  const [broken, setBroken] = useState<string>();
  const { box, letter, icon: inset } = SIZES[size];
  if (icon !== undefined && icon.src !== broken) {
    return (
      <img
        src={icon.src}
        alt=""
        aria-hidden
        draggable={false}
        data-testid="app-icon"
        className={cx("app-icon shrink-0 object-contain", icon.dark && "app-icon-dark", box, inset)}
        onError={() => {
          setBroken(icon.src);
        }}
      />
    );
  }
  return (
    <span
      aria-hidden
      data-testid="home-app"
      className={cx("grid shrink-0 place-items-center font-bold", box, letter, appHue(app.id))}>
      {Array.from(app.name)[0]?.toUpperCase()}
    </span>
  );
}
