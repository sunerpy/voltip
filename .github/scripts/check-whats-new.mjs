#!/usr/bin/env node
// The lists of new features the apps carry (packages/shared/src/whats-new/manifests.ts,
// docs/dictation.md §40) against the release they belong to.
//
//   node .github/scripts/check-whats-new.mjs --base <rev> [--version <x.y.z>] [--repo <dir>]
//
// <rev> is the commit the change goes onto (a pull request's base, a release PR's main); its
// .release-please-manifest.json names the last release. The working tree is the change.
//
// 1. A list whose version is at most the last release has shipped: it stays exactly as the base
//    has it. Only dropping it is allowed, when the bundle keeps five versions.
// 2. New items go into a list newer than the last release. An item of a shipped list never moves to
//    another version: that is release-please rewriting the marked version of a shipped list, after
//    a release no change has opened a new list for.
// 3. At most one list is newer than the last release: the list being prepared, which is the first
//    and the only one whose version line is marked. No two lists carry the same version.
// 4. A release (--version, or a working tree whose .release-please-manifest.json is past the
//    base's): every list newer than the last release has exactly the version being built.
//
// A source without the file (a tag from before the lists) has no lists, and passes.
//
// Prints what it found; exit 1 with a line per problem and the way to fix it, 2 on a usage error.
// Tests: scripts/release/test_check_whats_new.py.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const MANIFESTS = "packages/shared/src/whats-new/manifests.ts";
const RELEASED = ".release-please-manifest.json";
const MARKER = "// x-release-please-version";

function usage(message) {
  console.error(`check-whats-new: ${message}`);
  console.error("usage: check-whats-new.mjs --base <rev> [--version <x.y.z>] [--repo <dir>]");
  process.exit(2);
}

function args(argv) {
  const out = { repo: ".", base: undefined, version: undefined };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined || value.startsWith("--")) usage(`${flag} needs a value`);
    if (flag === "--repo") out.repo = value;
    else if (flag === "--base") out.base = value;
    else if (flag === "--version") out.version = value;
    else usage(`unknown argument ${flag}`);
  }
  if (out.base === undefined) usage("--base is required");
  return out;
}

/** `0.4.1` as numbers, as the apps read it: a leading `v` and anything after `-` or `+` ignored. */
function parse(version) {
  const core = String(version).trim().replace(/^v/, "").split(/[-+]/)[0] ?? "";
  const parts = core.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) return undefined;
  return parts.map(Number);
}

function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (x === undefined || y === undefined) return undefined;
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The same value, its keys in one order: two lists compare by content, not by layout. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

async function lists(source, where) {
  // Node's type stripping, quietly: it still calls itself experimental.
  process.removeAllListeners("warning");
  let module;
  try {
    const code = stripTypeScriptTypes(source);
    module = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  } catch (error) {
    throw new Error(`${where}: ${MANIFESTS} does not load: ${error.message}`, { cause: error });
  }
  const blocks = module.WHATS_NEW_MANIFESTS;
  if (!Array.isArray(blocks)) throw new Error(`${where}: ${MANIFESTS} exports no WHATS_NEW_MANIFESTS`);
  return blocks;
}

function show(repo, rev, path) {
  try {
    return execFileSync("git", ["-C", repo, "show", `${rev}:${path}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return undefined;
  }
}

function releaseOf(text, where) {
  if (text === undefined) throw new Error(`${where} has no ${RELEASED}`);
  const version = JSON.parse(text)["."];
  if (parse(version) === undefined) throw new Error(`${where}: ${RELEASED} names no version`);
  return version;
}

async function main() {
  const { repo, base, version: building } = args(process.argv.slice(2));
  if (building !== undefined && parse(building) === undefined)
    usage(`--version ${building} is not a version`);
  try {
    execFileSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
      stdio: "ignore",
    });
  } catch {
    usage(`--base ${base} is not a commit in ${repo}`);
  }

  const released = releaseOf(show(repo, base, RELEASED), `the base ${base}`);
  const baseSource = show(repo, base, MANIFESTS);
  const before = baseSource === undefined ? [] : await lists(baseSource, `the base ${base}`);
  const path = join(repo, MANIFESTS);
  const source = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const after = source === undefined ? [] : await lists(source, "the working tree");
  const headReleased = releaseOf(readFileSync(join(repo, RELEASED), "utf8"), "the working tree");
  const release = building ?? (compare(headReleased, released) > 0 ? headReleased : undefined);

  const problems = [];
  const shipped = (block) => (compare(block.version, released) ?? 1) <= 0;
  const newList = `open a new list for the next release above it, its version line marked \`${MARKER}\`, and move the marker there`;

  for (const block of after) {
    if (parse(block.version) === undefined) {
      problems.push(`${block.version}: not a version`);
      continue;
    }
    if (!shipped(block)) continue;
    const was = before.find((b) => b.version === block.version);
    if (was === undefined)
      problems.push(
        `${block.version}: a new list for a version that is out already (the last release is ${released}); ${newList}`,
      );
    else if (canonical(was) !== canonical(block))
      problems.push(
        `${block.version}: this list has shipped (the last release is ${released}) and stays as it is; put new items in a list newer than ${released}: ${newList}`,
      );
  }

  // Where each item stands now.
  const now = new Map(after.flatMap((b) => b.entries.map((e) => [e.id, b.version])));
  for (const block of before.filter(shipped)) {
    const moved = block.entries.filter((e) => now.has(e.id) && now.get(e.id) !== block.version);
    if (moved.length > 0)
      problems.push(
        `${block.version}: its items (${moved.map((e) => e.id).join(", ")}) moved to ${now.get(moved[0].id)}. A shipped list keeps its version: release-please rewrote the marked line of a shipped list. In a pull request to main, ${newList}`,
      );
  }

  // One list a version, whatever its suffix: the apps compare the numbers.
  const versions = after.filter((b) => parse(b.version) !== undefined);
  const told = new Set();
  for (const block of versions) {
    const same = versions.filter((b) => compare(b.version, block.version) === 0);
    if (same.length < 2 || told.has(same[0])) continue;
    told.add(same[0]);
    problems.push(
      `${block.version}: ${same.length} lists carry this version; keep one list a version and put their items together`,
    );
  }

  // The marked lines, by the version they carry: release-please writes the release's on each.
  const markedLines = (source ?? "").split("\n").filter((line) => line.includes(MARKER));
  const markedVersions = markedLines.map((line) => /version:\s*["'`]([^"'`]*)["'`]/.exec(line)?.[1]);
  const pending = versions.filter((b) => !shipped(b));
  if (pending.length > 1)
    problems.push(
      `${pending.map((b) => b.version).join(", ")}: only one list may be newer than the last release ${released}, the first one, its version line marked \`${MARKER}\`; put their items together in it`,
    );
  else if (pending.length === 1) {
    const [prepared] = pending;
    if (after[0] !== prepared)
      problems.push(
        `${prepared.version}: the list being prepared comes first, above the shipped lists (newest first); move it to the top`,
      );
    const elsewhere = markedVersions.filter((v) => v !== prepared.version);
    if (!markedVersions.includes(prepared.version))
      problems.push(
        `${prepared.version}: the list being prepared needs \`${MARKER}\` on its version line, for release-please to write the release's version there${elsewhere.length > 0 ? `; \`${MARKER}\` is on the version line of ${elsewhere.map((v) => v ?? "a line without a version").join(", ")}: move it` : ""}`,
      );
    else if (elsewhere.length > 0)
      problems.push(
        `\`${MARKER}\` is on the version line of ${elsewhere.map((v) => v ?? "a line without a version").join(", ")} too; release-please would write the release's version there as well: keep it on ${prepared.version} only`,
      );
  }
  if (release !== undefined) {
    for (const block of pending.filter((b) => compare(b.version, release) !== 0))
      problems.push(
        `${block.version}: the release being built is ${release}, and every list after ${released} must carry that version (release-please writes it on the marked line)`,
      );
  }

  const marked = markedLines.length;
  const first = after[0];
  console.log(
    `what's new: last release ${released}; lists ${after.map((b) => b.version).join(", ") || "none"}` +
      `${release === undefined ? "" : `; building ${release}`}`,
  );
  if (problems.length === 0 && marked > 0 && first !== undefined && shipped(first))
    console.log(
      `::warning title=What's new::the marked list ${first.version} has shipped; the next release PR would rename it. Before that release, ${newList}.`,
    );
  if (problems.length > 0) {
    for (const p of problems) console.log(`::error title=What's new::${p}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.log(`::error title=What's new::${error.message}`);
  process.exit(1);
});
