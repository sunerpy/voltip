// Errors nobody caught in the app's scripts go into its log (`page_error`, docs/feedback.md
// 「运行日志」). In a release build such an error ends the app, so the report goes first: React
// Native's own handler runs once the shell has written it, or after a moment without an answer.
import { type Backend, errorReporter } from "@voltip/shared";

type Handler = (error: unknown, fatal?: boolean) => void;

/** React Native's global handler, as `global.ErrorUtils` holds it. */
export interface ErrorHandling {
  getGlobalHandler: () => Handler | undefined;
  setGlobalHandler: (handler: Handler) => void;
}

export const REPORT_TIMEOUT_MS = 500;

/** Returns the uninstaller. */
export function installErrorReports(
  handling: ErrorHandling | undefined,
  backend: Pick<Backend, "pageError">,
): () => void {
  if (handling === undefined) return () => undefined;
  const previous = handling.getGlobalHandler();
  handling.setGlobalHandler((thrown, fatal) => {
    let written: Promise<void> = Promise.resolve();
    errorReporter((message) => {
      written = backend.pageError(message).catch(() => undefined);
    })(fatal === true ? "fatal" : "uncaught", thrown);
    let passed = false;
    const pass = () => {
      if (passed) return;
      passed = true;
      previous?.(thrown, fatal);
    };
    const timer = setTimeout(pass, REPORT_TIMEOUT_MS);
    void written.then(() => {
      clearTimeout(timer);
      pass();
    });
  });
  return () => {
    if (previous !== undefined) handling.setGlobalHandler(previous);
  };
}
