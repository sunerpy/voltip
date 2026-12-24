/** The tones of the live caption (docs/dictation.md §11–§12): sentences the streaming recogniser
 *  committed, the one still being spoken, and — under `live_inject` — the committed sentences
 *  already pasted into the front app (drawn fainter). */
export interface PillLiveCaption {
  committed: string;
  current: string;
  injected?: string;
  /** All of it is a preview: the take's text is recognised once the recording is over. */
  provisional?: boolean;
  /** The preview tag naming whose words these are (`预览 豆包语音`, docs/dictation.md §11.10); plain
   *  `预览` when absent, and none when empty: they are the take's text. */
  tag?: string;
}

/** How many characters (code points) of the live caption stay visible on one line: the tail, so the
 *  words being spoken are always on screen. */
export const LIVE_CAPTION_MAX_CHARS = 40;
/** The same for the text shown in full: more than its four lines hold, so the box's own height
 *  decides what is seen, and a take of minutes does not lay out all of its words at every one. */
export const LIVE_TEXT_MAX_CHARS = 280;

/** Keep the caption's tail: drop leading characters — the pasted text first, then the committed
 *  text — until at most `max` remain, marking the cut with a leading ellipsis on the first part
 *  that survives. Counted in code points (one CJK char = 1). The preview tag stays as it is. */
export function clipLiveCaption(
  live: PillLiveCaption,
  max = LIVE_CAPTION_MAX_CHARS,
): PillLiveCaption & { clipped: boolean } {
  const injected = Array.from(live.injected ?? "");
  const committed = Array.from(live.committed);
  const current = Array.from(live.current);
  let drop = injected.length + committed.length + current.length - max;
  if (drop <= 0) return { ...live, clipped: false };
  let marked = false;
  const keep = (part: string[]): string => {
    if (!marked && drop >= part.length) {
      drop -= part.length;
      return "";
    }
    const kept = part.slice(drop).join("");
    drop = 0;
    if (marked) return kept;
    marked = true;
    return `…${kept}`;
  };
  const shownInjected = keep(injected);
  const shownCommitted = keep(committed);
  const shownCurrent = keep(current);
  return {
    ...(live.injected === undefined ? {} : { injected: shownInjected }),
    committed: shownCommitted,
    current: shownCurrent,
    ...(live.provisional === undefined ? {} : { provisional: live.provisional }),
    // The tag names whose words these are (§11.10); clipping the words does not change that.
    ...(live.tag === undefined ? {} : { tag: live.tag }),
    clipped: true,
  };
}

/** The last `max` characters of a preview line, with a leading ellipsis when cut. */
export function clipTail(text: string, max = LIVE_CAPTION_MAX_CHARS): string {
  return clipLiveCaption({ committed: text, current: "" }, max).committed;
}
