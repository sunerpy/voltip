import type { Backend, DictationStatus, SwitchRefusal } from "@voltip/shared";
import { useEffect, useState } from "react";

/** How long the pill says why the recording take could not become another kind. */
export const SWITCH_NOTICE_MS = 5_000;
/** How long a reason waits for the recording it is about: the start that asked for it runs once the
 *  take before it is processed. */
const SWITCH_NOTICE_WAIT_MS = 60_000;

interface Refused {
  reason: SwitchRefusal;
  /** The take it is about; unknown until that take records. */
  session?: number;
}

/** Why a second key or the pill could not turn the recording take into another kind
 *  (docs/dictation.md §39.4), for a few seconds of that take. The user is looking at the application
 *  in front, and the main window that says it in a toast may be hidden. */
export function useSwitchRefusal(
  backend: Backend,
  dictation: DictationStatus,
): SwitchRefusal | undefined {
  const [refused, setRefused] = useState<Refused | undefined>();
  const listening = dictation.phase.phase === "listening";
  const { session } = dictation;
  // State that follows other values, adjusted during render (as the pill's own state is).
  if (refused !== undefined && refused.session === undefined && listening) {
    setRefused({ reason: refused.reason, session });
  }
  useEffect(
    () =>
      backend.on((event) => {
        if (event.type !== "error" || event.switch_refused === undefined) return;
        // Asked with nothing recording: there is no take to say it on.
        if (event.switch_refused === "not_listening") return;
        setRefused({ reason: event.switch_refused });
      }),
    [backend],
  );
  useEffect(() => {
    if (refused === undefined) return;
    const timer = setTimeout(
      () => {
        setRefused(undefined);
      },
      refused.session === undefined ? SWITCH_NOTICE_WAIT_MS : SWITCH_NOTICE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [refused]);
  return listening && refused?.session === session ? refused.reason : undefined;
}
