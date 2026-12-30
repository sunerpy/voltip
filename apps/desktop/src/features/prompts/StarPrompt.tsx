// How the invitation to star Voltip looks (docs/dictation.md §40): a message in the window's
// corner after the first takes and an hour saved, which takes no focus and goes by itself; a small
// dialog with the figures after a while of use.
import type { PromptStats, StarMoment } from "@voltip/shared";
import { Button, Dialog, Icon, IconButton, floatingTheme, useI18n } from "@voltip/ui";
import { useEffect, useRef, useState } from "react";
import { useAppearance } from "../../app/appearance";
import { starText } from "./star";

/** How long the message stays while the pointer is not on it. */
export const STAR_TOAST_MS = 20_000;

export interface StarPromptProps {
  moment: StarMoment;
  stats: PromptStats;
  /** 去 GitHub Star. */
  onOpen: () => void;
  /** 以后再说, ✕, Esc, or the message's time ran out: this time only. */
  onLater: () => void;
}

/** The message in the bottom right corner: it stays `STAR_TOAST_MS` and waits while the pointer or
 *  the focus is on it. */
export function StarToast({ moment, stats, onOpen, onLater }: StarPromptProps) {
  const { t, locale } = useI18n();
  const appearance = useAppearance();
  const { title, body } = starText(moment, stats, t, locale);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const later = useRef(onLater);
  useEffect(() => {
    later.current = onLater;
  }, [onLater]);
  const left = useRef(STAR_TOAST_MS);
  useEffect(() => {
    if (paused) return undefined;
    const started = Date.now();
    const timer = setTimeout(() => {
      later.current();
    }, left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [paused]);
  return (
    <div
      data-theme={floatingTheme(appearance.resolvedTheme)}
      className="pointer-events-none fixed right-6 bottom-6 z-40 bg-transparent">
      <section
        role="status"
        aria-label={title}
        data-testid="star-toast"
        data-moment={moment}
        onMouseEnter={() => {
          setHovered(true);
        }}
        onMouseLeave={() => {
          setHovered(false);
        }}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
            setFocused(false);
        }}
        className="pointer-events-auto relative flex w-[24rem] max-w-[calc(100vw-3rem)] flex-col gap-3 overflow-hidden rounded-float border border-raised-edge bg-raised p-4 shadow-pop glass-blur">
        <div className="flex items-start gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-row bg-accent-soft text-accent-text">
            <Icon name="star" size={16} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-body font-semibold text-fg">{title}</p>
            <p className="text-aux text-fg-muted">{body}</p>
          </div>
          <IconButton icon="x" label={t("prompts.star.close")} onClick={onLater} />
        </div>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onLater}>
            {t("prompts.star.later")}
          </Button>
          <Button size="sm" variant="primary" icon="star" onClick={onOpen}>
            {t("prompts.star.open")}
          </Button>
        </div>
        <span
          aria-hidden
          className="absolute bottom-0 left-0 h-0.5 bg-primary"
          style={{
            animation: `vt-drain ${STAR_TOAST_MS}ms linear forwards`,
            animationPlayState: paused ? "paused" : "running",
          }}
        />
      </section>
    </div>
  );
}

/** The dialog after a while of use, with the days, the takes and the time saved. 以后再说 has the
 *  focus. */
export function StarDialog({
  open,
  moment,
  stats,
  onOpen,
  onLater,
}: StarPromptProps & { open: boolean }) {
  const { t, locale } = useI18n();
  const { title, body } = starText(moment, stats, t, locale);
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onLater}
      actions={
        <>
          <Button size="sm" variant="ghost" data-autofocus onClick={onLater}>
            {t("prompts.star.later")}
          </Button>
          <Button size="sm" variant="primary" icon="star" onClick={onOpen}>
            {t("prompts.star.open")}
          </Button>
        </>
      }>
      <p data-testid="star-dialog">{body}</p>
    </Dialog>
  );
}
