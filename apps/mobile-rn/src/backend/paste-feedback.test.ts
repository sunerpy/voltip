import { fakeBubble } from "../test/fakeBubble";
import { parseBubbleStatus } from "./bubble";
import { validPasteReport } from "./paste-feedback";

// These are Jest-only. The phone app has no Node types or file-system dependency.
declare const require: { resolve(moduleName: string): string };
const fs = jest.requireActual<{
  readFileSync(path: string, encoding: "utf8"): string;
}>("node:fs");

const start = "api=37 mode=direct connected=true";
const lookup = [
  "phase=capture ms=12 result=systemFocus",
  "windows=3 apps=1 focus=system active=app cache=off",
  "global=skip windowRoot=skip activeRoot=skip owner=skip",
].join("\n");
const stopped = "result=systemFocus action=skip connected=true";
const failure = [start, lookup, stopped].join("\n");
const captured = [
  "phase=capture ms=0 result=found",
  "windows=1 apps=1 focus=none active=app cache=off",
  "global=none windowRoot=skip activeRoot=ok owner=focused",
].join("\n");
const checked = [
  "phase=check ms=7 result=found",
  "windows=2 apps=1 focus=app active=app cache=off",
  "global=ok windowRoot=skip activeRoot=skip owner=skip",
].join("\n");

describe("the paste report included in feedback", () => {
  // BubblePasteDebugTest.kt checks this exact text against a real Kotlin report.
  it("regression: feedback accepts the exact report emitted by Android", () => {
    const path =
      require.resolve("../../modules/voltip-native/android/src/test/resources/paste-feedback.txt");
    const report = fs.readFileSync(path, "utf8").replace(/\n$/, "");
    const status = fakeBubble({
      enabled: true,
      running: true,
      pasteEnabled: true,
      directPasteEnabled: true,
      pasteDisclosureAccepted: true,
      accessibilityEnabled: true,
      pasteDebugEnabled: true,
      pasteDebugLog: report,
    }).peek();
    const { pasteDebugLog } = parseBubbleStatus(JSON.stringify(status));
    expect(pasteDebugLog).toBe(report);
    expect(validPasteReport(pasteDebugLog)).toBe(true);
  });

  it("accepts the native report with both lookups, a single lookup or neither", () => {
    expect(validPasteReport(failure)).toBe(true);
    expect(
      validPasteReport(
        "api=26 mode=swipe connected=false\nresult=unavailable action=skip connected=false",
      ),
    ).toBe(true);
    expect(
      validPasteReport(
        "api=35 mode=swipe connected=true\nresult=copied action=skip connected=true",
      ),
    ).toBe(true);
    for (const result of [
      "result=requested action=accepted connected=true",
      "result=declined action=unconfirmed connected=true",
      "result=unavailable action=pending connected=false",
      "result=focusChanged action=skip connected=true",
    ]) {
      expect(
        validPasteReport(["api=37 mode=both connected=true", captured, checked, result].join("\n")),
      ).toBe(true);
    }
    expect(
      validPasteReport([start, captured, "result=limited action=skip connected=true"].join("\n")),
    ).toBe(true);
  });

  it("preserves native interrupted lookups without inventing missing fields", () => {
    const end = "result=unavailable action=skip connected=false";
    expect(validPasteReport([start, "phase=capture result=incomplete", end].join("\n"))).toBe(true);
    expect(
      validPasteReport([start, captured, "phase=check result=incomplete", end].join("\n")),
    ).toBe(true);
  });

  // The local preview previously allowed arbitrary ASCII words in an approved field.
  it("regression: never uploads free text or unknown values under a known key", () => {
    for (const [from, to] of [
      ["mode=direct", "mode=secret"],
      ["connected=true", "connected=address"],
      ["result=systemFocus", "result=other_app"],
      ["result=systemFocus", "result=requested"],
      ["focus=system", "focus=org.example.editor"],
      ["active=app", "active=secret"],
      ["cache=off", "cache=on"],
      ["global=skip", "global=noRoot"],
      ["windowRoot=skip", "windowRoot=user_input"],
      ["activeRoot=skip", "activeRoot=app"],
      ["owner=skip", "owner=multiple"],
      ["action=skip", "action=untrusted"],
      [stopped, "result=found action=skip connected=true"],
    ] as const) {
      expect(validPasteReport(failure.replace(from, to))).toBe(false);
    }
  });

  it("rejects unbounded or noncanonical numbers and impossible window counts", () => {
    for (const [from, to] of [
      ["api=37", "api=25"],
      ["api=37", "api=12345678"],
      ["ms=12", "ms=-1"],
      ["ms=12", "ms=100000"],
      ["ms=12", "ms=1.2"],
      ["windows=3", "windows=03"],
      ["windows=3", "windows=1000"],
      ["apps=1", "apps=4"],
    ] as const) {
      expect(validPasteReport(failure.replace(from, to))).toBe(false);
    }
  });

  it("refuses extra, missing, repeated or reordered fields and phases", () => {
    for (const value of [
      undefined,
      "",
      failure.padEnd(1025, "a"),
      failure.replace("apps=1", "path=user"),
      failure.replace("apps=1", "apps=1 apps=1"),
      failure.replace("apps=1 ", ""),
      failure.replace("api=37 mode=direct", "mode=direct api=37"),
      failure.replace("api=37 ", "api=37  "),
      failure.replace("\n", "\r\n"),
      failure + "\n",
      failure + "\u2028",
      start,
      [start, checked, stopped].join("\n"),
      [start, lookup, checked, stopped].join("\n"),
      [start, captured, captured, stopped].join("\n"),
      [start, captured, checked, checked, stopped].join("\n"),
      [start, "phase=capture ms=5 result=found", stopped].join("\n"),
    ]) {
      expect(validPasteReport(value)).toBe(false);
    }
  });
});
