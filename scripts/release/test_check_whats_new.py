"""Tests for .github/scripts/check-whats-new.mjs (the lists of new features against the release) on
real Git repos.

Run: python3 -m unittest discover -s scripts/release -p 'test_*.py'
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/scripts/check-whats-new.mjs"
MANIFESTS = "packages/shared/src/whats-new/manifests.ts"
MARKER = "// x-release-please-version"


def item(entry_id: str, kind: str = "feature", platforms: str = '["all"]') -> str:
    return f'{{ id: "{entry_id}", kind: "{kind}", platforms: {platforms} }}'


def block(version: str, *items: str, marked: bool = False) -> str:
    mark = f" {MARKER}" if marked else ""
    entries = "".join(f"\n      {i}," for i in items)
    return f'  {{\n    version: "{version}",{mark}\n    entries: [{entries}\n    ],\n  }},\n'


def manifests(*blocks: str) -> str:
    return (
        'import type { WhatsNewBlock } from "./types";\n\n'
        "export const WHATS_NEW_MANIFESTS: readonly WhatsNewBlock[] = [\n"
        + "".join(blocks)
        + "];\n"
    )


@unittest.skipIf(shutil.which("node") is None, "node is not installed")
class WhatsNewCheck(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo = Path(self._tmp.name)
        self.git("init", "-q", "-b", "main")

    # ---------------------------------------------------------------------------- helpers

    def git(self, *args: str) -> str:
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@example.test",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@example.test",
        }
        done = subprocess.run(
            ["git", "-C", str(self.repo), *args], env=env, check=True, capture_output=True, text=True
        )
        return done.stdout.strip()

    def write(self, path: str, text: str) -> None:
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def released(self, version: str) -> None:
        self.write(".release-please-manifest.json", f'{{\n  ".": "{version}"\n}}\n')

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def base(self, version: str, *blocks: str) -> str:
        self.released(version)
        if blocks:
            self.write(MANIFESTS, manifests(*blocks))
        return self.commit(f"base at {version}")

    def check(self, base: str, *extra: str) -> tuple[int, str]:
        done = subprocess.run(
            ["node", str(SCRIPT), "--repo", str(self.repo), "--base", base, *extra],
            capture_output=True,
            text=True,
        )
        return done.returncode, done.stdout + done.stderr

    def errors(self, out: str) -> list[str]:
        return re.findall(r"^::error title=What's new::(.*)$", out, re.M)

    # ------------------------------------------------------------------------------ tests

    def test_the_first_list_after_a_release_without_any_passes(self) -> None:
        base = self.base("0.4.0")
        self.write(MANIFESTS, manifests(block("0.4.1", item("a"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 0, out)
        self.assertIn("last release 0.4.0; lists 0.4.1", out)
        self.assertNotIn("::warning", out)

    def test_items_added_to_the_list_being_prepared_pass(self) -> None:
        base = self.base("0.4.0", block("0.4.1", item("a"), marked=True))
        self.write(MANIFESTS, manifests(block("0.4.1", item("a"), item("b"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 0, out)

    def test_an_item_added_to_a_shipped_list_fails_and_says_how_to_fix_it(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        self.write(MANIFESTS, manifests(block("0.4.1", item("a"), item("b"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        [error] = self.errors(out)
        self.assertIn("0.4.1: this list has shipped (the last release is 0.4.1)", error)
        self.assertIn("open a new list for the next release above it", error)
        self.assertIn(MARKER, error)

    def test_a_shipped_list_with_a_changed_item_fails(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        self.write(MANIFESTS, manifests(block("0.4.1", item("a", platforms='["android"]'), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        self.assertIn("0.4.1: this list has shipped", out)

    def test_a_shipped_list_laid_out_differently_still_passes(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        same = (
            'import type { WhatsNewBlock } from "./types";\n'
            'export const WHATS_NEW_MANIFESTS: readonly WhatsNewBlock[] = [\n'
            '  { entries: [{ platforms: ["all"], kind: "feature", id: "a" }], version: "0.4.1" },\n'
            "];\n"
        )
        self.write(MANIFESTS, same)
        code, out = self.check(base)
        self.assertEqual(code, 0, out)

    def test_the_new_list_above_a_shipped_one_passes(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        self.write(
            MANIFESTS,
            manifests(block("0.4.2", item("b"), marked=True), block("0.4.1", item("a"))),
        )
        code, out = self.check(base)
        self.assertEqual(code, 0, out)

    def test_a_new_list_for_a_version_that_is_out_fails(self) -> None:
        base = self.base("0.4.2", block("0.4.2", item("b"), marked=True))
        self.write(MANIFESTS, manifests(block("0.4.2", item("b"), marked=True), block("0.4.1", item("a"))))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        self.assertIn("0.4.1: a new list for a version that is out already", out)

    def test_dropping_the_oldest_shipped_list_passes(self) -> None:
        base = self.base(
            "0.4.2",
            block("0.4.2", item("b"), marked=True),
            block("0.4.1", item("a")),
        )
        self.write(MANIFESTS, manifests(block("0.4.3", item("c"), marked=True), block("0.4.2", item("b"))))
        code, out = self.check(base)
        self.assertEqual(code, 0, out)

    def test_regression_release_please_renaming_a_shipped_list_fails(self) -> None:
        # After 0.4.1 shipped with the marker still on its list, the next release PR rewrites the
        # marked line: 0.4.1's items would show again as 0.4.2's.
        base = self.base("0.4.1", block("0.4.1", item("a"), item("b"), marked=True))
        self.released("0.4.2")
        self.write(MANIFESTS, manifests(block("0.4.2", item("a"), item("b"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        [error] = self.errors(out)
        self.assertIn("0.4.1: its items (a, b) moved to 0.4.2", error)
        self.assertIn("In a pull request to main, open a new list", error)

    def test_a_pull_request_leaving_the_marker_on_a_shipped_list_is_warned(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        self.write("README.md", "a change elsewhere\n")
        code, out = self.check(base)
        self.assertEqual(code, 0, out)
        self.assertIn("::warning title=What's new::the marked list 0.4.1 has shipped", out)

    def test_a_release_pr_whose_list_carries_the_version_being_built_passes(self) -> None:
        base = self.base("0.4.0", block("0.4.1", item("a"), marked=True))
        self.released("0.5.0")
        self.write(MANIFESTS, manifests(block("0.5.0", item("a"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 0, out)
        self.assertIn("building 0.5.0", out)

    def test_a_release_pr_whose_list_kept_another_version_fails(self) -> None:
        # release-please did not rewrite the line: the marker is missing, or it was not registered.
        base = self.base("0.4.0", block("0.4.1", item("a"), marked=True))
        self.released("0.5.0")
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        self.assertIn("0.4.1: the release being built is 0.5.0", out)

    def test_the_candidate_names_the_version_it_builds(self) -> None:
        base = self.base("0.4.0", block("0.4.1", item("a"), marked=True))
        head = self.commit("no release files changed")
        code, out = self.check(base, "--version", "0.4.1")
        self.assertEqual(code, 0, out)
        code, out = self.check(head, "--version", "0.4.2")
        self.assertEqual(code, 1, out)
        self.assertIn("0.4.1: the release being built is 0.4.2", out)
        # A test build is its version.
        code, out = self.check(base, "--version", "0.4.1-rc.1")
        self.assertEqual(code, 0, out)

    def test_regression_two_lists_newer_than_the_last_release_fail(self) -> None:
        # release-please writes the version on one line: a second list after the last release
        # would ship under a version that is never built.
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        self.write(
            MANIFESTS,
            manifests(block("0.4.3", item("c"), marked=True), block("0.4.2", item("b")), block("0.4.1", item("a"))),
        )
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        [error] = self.errors(out)
        self.assertIn("0.4.3, 0.4.2: only one list may be newer than the last release 0.4.1", error)
        self.assertIn("put their items together", error)

    def test_regression_the_list_being_prepared_is_the_first_and_marked(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        # Opened above the shipped list, the marker left behind: the release PR would rewrite 0.4.1.
        self.write(MANIFESTS, manifests(block("0.4.2", item("b")), block("0.4.1", item("a"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        self.assertIn(f"0.4.2: the list being prepared needs `{MARKER}` on its version line", out)
        self.assertIn(f"`{MARKER}` is on the version line of 0.4.1", out)
        # Marked, but opened below the shipped list.
        self.write(MANIFESTS, manifests(block("0.4.1", item("a")), block("0.4.2", item("b"), marked=True)))
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        [error] = self.errors(out)
        self.assertIn("0.4.2: the list being prepared comes first", error)

    def test_regression_a_version_twice_fails_in_every_mode(self) -> None:
        base = self.base("0.4.1", block("0.4.1", item("a"), marked=True))
        # A shipped list copied whole: the apps would show it twice.
        self.write(
            MANIFESTS,
            manifests(block("0.4.2", item("b"), marked=True), block("0.4.1", item("a")), block("0.4.1", item("a"))),
        )
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        [error] = self.errors(out)
        self.assertIn("0.4.1: 2 lists carry this version", error)
        # The candidate: two lists that both became the version being built.
        self.write(
            MANIFESTS,
            manifests(block("0.4.2", item("b"), marked=True), block("0.4.2-rc.1", item("c")), block("0.4.1", item("a"))),
        )
        code, out = self.check(base, "--version", "0.4.2")
        self.assertEqual(code, 1, out)
        self.assertIn("0.4.2: 2 lists carry this version", out)

    def test_regression_a_source_from_before_the_lists_has_none(self) -> None:
        # A backfilled candidate of a tag older than the lists: neither the tag nor main before it
        # has the file, and the check failed with ENOENT.
        base = self.base("0.3.9")
        self.released("0.4.0")
        self.commit("release 0.4.0")
        code, out = self.check(base, "--version", "0.4.0")
        self.assertEqual(code, 0, out)
        self.assertIn("what's new: last release 0.3.9; lists none; building 0.4.0", out)
        self.assertEqual(self.errors(out), [])

    def test_a_list_that_does_not_load_fails(self) -> None:
        base = self.base("0.4.0")
        self.write(MANIFESTS, "export const WHATS_NEW_MANIFESTS = [\n")
        code, out = self.check(base)
        self.assertEqual(code, 1, out)
        self.assertIn("the working tree: packages/shared/src/whats-new/manifests.ts does not load", out)

    def test_usage_errors(self) -> None:
        base = self.base("0.4.0")
        self.write(MANIFESTS, manifests(block("0.4.1", item("a"), marked=True)))
        for args in (
            [],
            ["--base"],
            ["--base", "no-such-commit"],
            ["--base", base, "--version", "next"],
            ["--base", base, "--colour", "x"],
        ):
            with self.subTest(args=args):
                done = subprocess.run(
                    ["node", str(SCRIPT), "--repo", str(self.repo), *args],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)

    def test_the_repository_s_own_lists_load(self) -> None:
        # The bundle as it stands, against its own commit.
        done = subprocess.run(
            ["node", str(SCRIPT), "--repo", str(ROOT), "--base", "HEAD"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("what's new: last release", done.stdout)


if __name__ == "__main__":
    unittest.main()
