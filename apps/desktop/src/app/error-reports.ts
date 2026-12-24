import { type Backend, errorReporter } from "@voltip/shared";

import { currentLocationPath } from "./router";

/** Chromium's note that a resize was answered a frame later; nothing went wrong. */
const HARMLESS = /ResizeObserver loop/;

/** The page alone: what follows the question mark of 历史's address is what was searched for. */
export function placeOf(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

/** Errors nobody caught in this window go into the app's log (`page_error`, docs/feedback.md
 *  「运行日志」), with the page they happened on. Returns the uninstaller. */
export function installErrorReports(win: Window, backend: Pick<Backend, "pageError">): () => void {
  const report = errorReporter((message) => {
    void backend.pageError(message).catch(() => undefined);
  }, win.location.origin);
  const place = () => placeOf(currentLocationPath(win.location));
  const onError = (event: ErrorEvent) => {
    if (HARMLESS.test(event.message)) return;
    report(`uncaught on ${place()}`, event.error ?? new Error(event.message));
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    report(`unhandled on ${place()}`, event.reason);
  };
  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onRejection);
  return () => {
    win.removeEventListener("error", onError);
    win.removeEventListener("unhandledrejection", onRejection);
  };
}
