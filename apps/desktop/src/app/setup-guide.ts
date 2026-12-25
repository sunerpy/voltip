import { useBackend } from "@voltip/ui";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "./router";

/** How long the window waits for the core to say whether the setup guide opens. On a new install
 *  the core creates its files and keys first; the home page after that would be a page that goes
 *  again. */
export const SETUP_GUIDE_WAIT_MS = 3000;

/** The setup guide of a new install (docs/dictation.md §15.1). Its first start opens the guide at
 *  step 1; later ones do until the guide has been left (`Settings.setup_guide_pending`). At most
 *  once per start, and only over the page the window starts on: a page asked for meanwhile (the
 *  tray, a shortcut) is the one that opens.
 *
 *  Leaving the guide by whatever way, its buttons, Esc, a page opened over it, tells the core once.
 *  The way out is a change of route: closing the window or quitting is none, and the next start
 *  opens the guide again.
 *
 *  `true` while the window has neither page to show: the core has not said yet whether the guide
 *  opens. The home page is not drawn then, so it does not flash before the guide. A core that takes
 *  longer than `SETUP_GUIDE_WAIT_MS` gets the home page all the same, with what it can do so far. */
export function useSetupGuide(): boolean {
  const { route, visits, navigate } = useRouter();
  const { backend, state } = useBackend();
  const [late, setLate] = useState(false);
  const pending = state?.settings.setup_guide_pending === true;
  const launch = route.name === "home" && visits === 0;
  // `core_state` answers before the core is up too, with settings nobody has read yet.
  const waiting = launch && (state?.identity ?? null) === null && !late;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setLate(true);
    }, SETUP_GUIDE_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting]);

  const opens = launch && pending;
  useEffect(() => {
    // It takes the place of the home page: going back from it leads nowhere.
    if (opens) navigate({ name: "onboarding", step: 1 }, { replace: true });
  }, [opens, navigate]);

  const page = route.name;
  const before = useRef(page);
  const left = useRef(false);
  useEffect(() => {
    if (before.current === "onboarding" && page !== "onboarding") left.current = true;
    before.current = page;
    // Left before the core had answered: told as soon as it has.
    if (!left.current || !pending) return;
    left.current = false;
    void backend.invoke("setup_guide_close");
  }, [page, pending, backend]);

  return opens || waiting;
}
