import type { Backend, DictationStatus, SwitchRefusal } from "@voltip/shared";
import { useEffect, useEffectEvent, useState } from "react";

/** How long the pill says why the recording take could not become another kind. */
export const SWITCH_NOTICE_MS = 5_000;
/** How long after the end of a take the start that waited for it may come. The core makes it at once;
 *  a start that was given up never comes, and its reason is not one for a take begun later. */
const SWITCH_NOTICE_WAIT_MS = 1_000;

interface Refused {
  reason: SwitchRefusal;
  /** The take it is about. */
  session: number;
}

/** Why a second key or the pill could not turn the recording take into another kind
 *  (docs/dictation.md §39.4), for a few seconds of that take. The user is looking at the application
 *  in front, and the main window that says it in a toast may be hidden. */
export function useSwitchRefusal(
  backend: Backend,
  dictation: DictationStatus,
): SwitchRefusal | undefined {
  const [refused, setRefused] = useState<Refused | undefined>();
  const { session, phase } = dictation;
  const listening = phase.phase === "listening";
  const processing = phase.phase === "processing";
  // State that follows other values, adjusted during render (as the pill's own state is): the take
  // stopped recording, or a later one runs.
  if (
    refused !== undefined &&
    (session > refused.session || (session === refused.session && !listening))
  ) {
    setRefused(undefined);
  }
  const rendered = useEffectEvent(() => dictation);
  useEffect(() => {
    // The take as the events tell it, in their order: the page may not have painted it yet.
    let told: DictationStatus | undefined;
    return backend.on((event) => {
      if (event.type === "dictation") told = event;
      else if (event.type === "state") told = event.dictation;
      if (event.type !== "error" || event.switch_refused === undefined) return;
      // Asked with nothing recording: there is no take to say it on.
      if (event.switch_refused === "not_listening") return;
      const take = told ?? rendered();
      setRefused({
        reason: event.switch_refused,
        // While the last take is processed it is about the start that waits: the next take.
        session: take.phase.phase === "listening" ? take.session : take.session + 1,
      });
    });
  }, [backend]);
  const shown = listening && refused?.session === session;
  useEffect(() => {
    if (refused === undefined || (!shown && processing)) return;
    const timer = setTimeout(
      () => {
        setRefused(undefined);
      },
      shown ? SWITCH_NOTICE_MS : SWITCH_NOTICE_WAIT_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [refused, shown, processing]);
  return shown ? refused?.reason : undefined;
}
