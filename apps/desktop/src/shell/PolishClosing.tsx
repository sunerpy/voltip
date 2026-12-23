import { enginesReported } from "@voltip/shared";
import { BuiltinPolishDialog, useBackend, useLayerOpen, useUiState } from "@voltip/ui";
import { useEffect, useState } from "react";
import { isBackgroundRoute, aiProviderRoute, useRouter } from "../app/router";
import { useShell } from "../app/shell-context";

/** The page is there first: what opens with it (a drawer its address names) has the window then. */
const AFTER_PAGE_MS = 300;

/** Tells whoever uses the built-in AI polish, once, that it closes (docs/dictation.md §3.19). It
 *  comes unasked, so it waits for its turn: not over the setup guide, 设置, the update dialog, a
 *  confirmation or anything else that is open, and not while a take runs. What the user opens while
 *  it is there takes its place until it is closed again; a take that starts meanwhile leaves it.
 *  Whatever answers it is the end of it; the home page's card stays. */
export function PolishClosing() {
  const { backend } = useBackend();
  const { route, navigate } = useRouter();
  const shell = useShell();
  const layered = useLayerOpen();
  const { engines, refine_closing: closing, dictation } = useUiState();
  const [shown, setShown] = useState(false);
  const [answered, setAnswered] = useState(false);
  const { phase } = dictation.phase;
  const running = phase === "listening" || phase === "processing";
  const wanted =
    !answered &&
    closing?.reminder === "dialog" &&
    enginesReported(engines) &&
    isBackgroundRoute(route) &&
    !shell.updateOpen &&
    !shell.paletteOpen &&
    shell.pending === undefined;
  if (shown && !wanted) setShown(false);
  // Once it is open the layer is its own, and a take no longer matters.
  const clear = wanted && !shown && !running && !layered;
  useEffect(() => {
    if (!clear) return undefined;
    const timer = setTimeout(() => {
      setShown(true);
    }, AFTER_PAGE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [clear]);
  return (
    <BuiltinPolishDialog
      open={shown && wanted}
      onAnswered={() => {
        // It goes at once: not being saved only brings it back with the app's next start.
        setAnswered(true);
        void backend.invoke("refine_reminder", { reminder: "reminded" });
      }}
      onConfigure={(provider) => {
        navigate(aiProviderRoute(provider));
      }}
    />
  );
}
