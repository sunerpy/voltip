import { type OverlayText, liveTextGap } from "@voltip/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cx } from "../../cx";
import { useT } from "../../i18n/I18nProvider";
import { type PillLiveCaption, clipLiveCaption } from "./caption";
import { type PillMetrics, TEXT_LINES } from "./look";

/** Text that grows at its end. In full it takes up to four lines and then loses the oldest, which
 *  fades at the top; on one line the *start* is what gets cut, so the words being spoken stay on
 *  screen (a plain `truncate` would hide the tail instead). */
export function Words({
  size,
  text,
  clipped = false,
  children,
}: {
  size: PillMetrics;
  text: Exclude<OverlayText, "off">;
  /** Its start was cut before it got here. */
  clipped?: boolean;
  children: ReactNode;
}) {
  const words = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  const full = text === "full";
  const most = full ? TEXT_LINES * size.line : size.line;
  // Measured whenever the words' own box changes: only what was laid out says how many lines they
  // take, and an observer hears it before the frame is painted.
  useEffect(() => {
    const box = words.current;
    if (box === null || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setOver(
        full
          ? box.offsetHeight > most + 1
          : box.offsetWidth > (box.parentElement?.clientWidth ?? 0),
      );
    });
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
  }, [full, most]);
  return (
    <span
      className={cx(
        "flex min-w-0 overflow-hidden",
        full ? "flex-col justify-end" : "justify-end",
        (over || clipped) &&
          (full
            ? "[mask-image:linear-gradient(to_bottom,transparent,#000_1.5em)]"
            : "[mask-image:linear-gradient(to_right,transparent,#000_2em)]"),
      )}
      style={{ maxHeight: most, fontSize: size.text, lineHeight: `${size.line}px` }}>
      <span
        ref={words}
        className={cx(
          "shrink-0",
          full ? "block w-full break-words whitespace-pre-wrap" : "whitespace-nowrap",
          // Shorter than the line, it starts where the line does.
          !full && !over && "mr-auto",
        )}>
        {children}
      </span>
    </span>
  );
}

/** The words being spoken, in their three tones, and the cursor after them. A preview has one tone:
 *  none of it is the take's text yet. */
export function LiveWords({
  live,
  size,
  text,
  max,
}: {
  live: PillLiveCaption;
  size: PillMetrics;
  text: Exclude<OverlayText, "off">;
  max: number;
}) {
  const t = useT();
  const caption = clipLiveCaption(live, max);
  const { injected = "", committed, current } = caption;
  return (
    <span
      className="block min-w-0"
      data-testid="pill-live"
      data-clipped={caption.clipped ? "true" : undefined}>
      <Words size={size} text={text} clipped={caption.clipped}>
        {injected.length > 0 && (
          <span
            className="text-pill-muted opacity-60"
            data-testid="pill-live-injected"
            title={t("ui.pill.injectedTitle")}>
            {injected}
          </span>
        )}
        <span
          className={cx(live.provisional === true && "text-pill-muted")}
          data-testid="pill-live-committed">
          {liveTextGap(injected, committed)}
          {committed}
        </span>
        {current.length > 0 && (
          <span className="text-pill-muted" data-testid="pill-live-current">
            {liveTextGap(`${injected}${committed}`, current)}
            {current}
          </span>
        )}
        <span
          className="ml-[3px] inline-block h-[1.05em] w-[2px] rounded-full bg-(--pill-hue) align-[-0.16em]"
          aria-hidden
        />
      </Words>
    </span>
  );
}
