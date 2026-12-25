// What a page tells the app's log about an error nobody caught (docs/feedback.md 「运行日志」). A
// release build's webview has no console anybody could read.

/** At most this many reports a window: an error that comes back with every frame says nothing new. */
export const MAX_ERROR_REPORTS = 20;
/** The top of a stack is where the error was. */
const STACK_FRAMES = 6;

/** `error` in words for the log. What a command of the shell refused with is worded for the user
 *  and may name a file or a rule of theirs, so only its code goes along. `origin` is the page's own
 *  address, which says nothing in a stack. */
export function reportedError(error: unknown, origin = ""): string {
  if (!(error instanceof Error)) {
    if (typeof error !== "string") return `a thrown ${error === null ? "null" : typeof error}`;
    const code = /^[a-z][a-z0-9_]*(?=:|$)/.exec(error)?.[0];
    return `a refused command: ${code ?? `${error.length} characters`}`;
  }
  const said = `${error.name}: ${error.message}`;
  const frames = (error.stack ?? "")
    .split("\n")
    .map((line) => line.trim())
    // The engines differ: V8 repeats the message first, JavaScriptCore and Hermes write `f@…`.
    .filter((line) => /^at |@/.test(line) && !said.includes(line))
    .slice(0, STACK_FRAMES);
  return withoutOrigin([said, ...frames].join(" | "), origin);
}

/** `text` with the page's own address taken out of the places it names. */
export function withoutOrigin(text: string, origin: string): string {
  return origin.length === 0 ? text : text.replaceAll(`${origin}/`, "");
}

/** Passes `report` each error once, and no more than {@link MAX_ERROR_REPORTS}. */
export function errorReporter(
  report: (message: string) => void,
  origin = "",
): (where: string, error: unknown) => void {
  const seen = new Set<string>();
  return (where, error) => {
    const message = `${where}: ${reportedError(error, origin)}`;
    if (seen.has(message) || seen.size >= MAX_ERROR_REPORTS) return;
    seen.add(message);
    report(message);
  };
}
