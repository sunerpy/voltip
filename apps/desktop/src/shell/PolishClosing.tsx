import { enginesReported } from "@voltip/shared";
import { BuiltinPolishDialog, useBackend, useLayerOpen, useUiState } from "@voltip/ui";
import { useEffect, useState } from "react";
import { isBackgroundRoute, aiProviderRoute, useRouter } from "../app/router";
import { useShell } from "../app/shell-context";

/** The page is there first: what opens with it (a drawer its address names) has the window then. */
const AFTER_PAGE_MS = 300;

/** Tells whoever uses the built-in AI polish, once, that it closes (docs/dictation.md §3.19). It
 *  comes unasked, so it waits for its turn: not over the setup guide, 设置, the update dialog, a
 *  confirmation or anything else that is open, not while a take runs, and not while a message is on
 *  screen (the one that says where the setup guide is stands there as the guide is left). A new
 *  install's guide comes first and may say it (§15.1): not in a start that has yet to open it. What the
 *  user opens while it is there takes its place until it is closed again; a take or a message that comes
 *  meanwhile leaves it. Whatever answers it is the end of it; the home page's card stays. */
export function PolishClosing() {
  const { backend } = useBackend();
  const { route, navigate } = useRouter();
  const shell = useShell();
  const layered = useLayerOpen();
  const { engines, refine_closing: closing, dictation, settings } = useUiState();
  const [shown, setShown] = useState(false);
  const [answered, setAnswered] = useState(false);
  const { phase } = dictation.phase;
  const running = phase === "listening" || phase === "processing";
  const wanted =
    !answered &&
    closing?.reminder === "dialog" &&
    enginesReported(engines) &&
    settings.setup_guide_pending !== true &&
    isBackgroundRoute(route) &&
    !shell.updateOpen &&
    !shell.paletteOpen &&
    shell.pending === undefined;
  if (shown && !wanted) setShown(false);
  // Once it is open the layer is its own, and a take or a message no longer matters.
  const quiet = !running && !layered && shell.toasts.toasts.length === 0;
  const clear = wanted && !shown && quiet;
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
