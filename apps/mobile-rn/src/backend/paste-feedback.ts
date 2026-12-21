import { PASTE_RESULTS } from "./bubble";

// BubblePasteDebug.kt emits plain decimal integers. Accept API 26 (the app minimum)
// through 99, up to 99,999 ms per lookup and up to 999 windows. These generous
// bounds keep long numeric identifiers out of otherwise legitimate fields.
const HEADER = /^api=(?:2[6-9]|[3-9][0-9]) mode=(?:direct|swipe|both) connected=(?:true|false)$/;
const TIMING = /^phase=(capture|check) ms=(?:0|[1-9][0-9]{0,4}) result=([a-zA-Z]+)$/;
const COUNT = "(0|[1-9][0-9]{0,2})";
const KIND = "(?:none|multiple|otherDisplay|invalid|app|ime|system)";
const WINDOWS = new RegExp(
  `^windows=${COUNT} apps=${COUNT} focus=${KIND} active=${KIND} cache=(?:off|default)$`,
);
const FIELD = "(?:skip|none|blocked|inactive|hidden|ok)";
const OWNER = "(?:skip|none|otherDisplay|invalid|ime|system|focused|unfocused)";
const INPUT = new RegExp(
  `^global=${FIELD} windowRoot=${FIELD} activeRoot=(?:noRoot|${FIELD}) owner=${OWNER}$`,
);
const END =
  /^result=([a-zA-Z]+) action=(?:skip|pending|accepted|unconfirmed) connected=(?:true|false)$/;
const LOOKUP_RESULTS = new Set([
  "found",
  ...PASTE_RESULTS.filter(
    (key) => !["copied", "limited", "focusChanged", "declined", "requested"].includes(key),
  ),
]);

/** A lookup either stopped after begin() or completed with exactly two more lines. */
function lookup(lines: string[], phase: "capture" | "check"): string | undefined {
  const line = lines.shift() ?? "";
  if (line === `phase=${phase} result=incomplete`) return "incomplete";
  const timing = TIMING.exec(line);
  if (!timing || timing[1] !== phase || !LOOKUP_RESULTS.has(timing[2] ?? "")) return undefined;
  const windows = WINDOWS.exec(lines.shift() ?? "");
  if (!windows || Number(windows[2]) > Number(windows[1]) || !INPUT.test(lines.shift() ?? "")) {
    return undefined;
  }
  return timing[2];
}

/** The local preview can tolerate unknown words. Feedback only accepts the exact
 * native report format, without trimming, truncating or accepting arbitrary text. */
export function validPasteReport(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length > 1024) return false;
  const lines = value.split("\n");
  if (!HEADER.test(lines.shift() ?? "")) return false;
  const end = END.exec(lines.pop() ?? "");
  if (!end || !PASTE_RESULTS.some((key) => key === end[1])) return false;
  if (lines.length === 0) return true;
  const captured = lookup(lines, "capture");
  if (!captured) return false;
  if (lines.length === 0) return true;
  return captured === "found" && lookup(lines, "check") !== undefined && lines.length === 0;
}
