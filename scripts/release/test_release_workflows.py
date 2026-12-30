"""Contract tests for the release workflows (build once in release-candidate.yml, promote in
release.yml) and the CI hooks they depend on. The workflow files are read as text, block by
indentation, so the test needs nothing beyond the standard library.

Run: python3 -m unittest discover -s scripts/release -p 'test_*.py'
"""

from __future__ import annotations

import json
import re
import subprocess
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"


def code_lines(text: str) -> list[str]:
    """The lines of a YAML block without comment-only lines."""
    return [line for line in text.splitlines() if not line.lstrip().startswith("#")]


def top_block(text: str, key: str) -> str:
    """The lines under a top-level key (`on:`, `jobs:`) up to the next top-level key."""
    lines = text.splitlines()
    start = lines.index(f"{key}:")
    block = []
    for line in lines[start + 1 :]:
        if line and not line.startswith((" ", "#")):
            break
        block.append(line)
    return "\n".join(block)


def jobs(path: Path) -> dict[str, str]:
    """Each job's text (comments included), by job id."""
    found: dict[str, list[str]] = {}
    current = None
    for line in top_block(path.read_text(encoding="utf-8"), "jobs").splitlines():
        match = re.fullmatch(r"  ([A-Za-z0-9_-]+):", line)
        if match:
            current = match.group(1)
            found[current] = []
        elif current is not None:
            found[current].append(line)
    return {name: "\n".join(body) for name, body in found.items()}


class Promote(unittest.TestCase):
    """release.yml publishes what the candidate built; it never builds."""

    def setUp(self) -> None:
        self.jobs = jobs(WORKFLOWS / "release.yml")

    def test_the_promote_job_installs_no_toolchain_and_runs_no_build(self) -> None:
        body = "\n".join(code_lines(self.jobs["promote"]))
        forbidden = [
            r"\bcargo\b",
            r"\brustup\b",
            r"rust-toolchain",
            r"rust-cache",
            r"\b(pnpm|npm|npx|yarn|bun)\b",
            r"\bnode\b",
            r"setup-(node|python|go|java)",
            r"install-action",
            r"actions/cache",
            r"\bmake\b",
            r"\bpip3? install\b",
            r"\bbrew\b",
            r"tauri (build|bundle|dev)",
        ]
        for pattern in forbidden:
            with self.subTest(pattern=pattern):
                self.assertIsNone(re.search(pattern, body), f"promote matches {pattern}")
        # Its one package: minisign, for verify-signatures, through the mirror-safe installer.
        installs = re.findall(r"apt-install\.sh ([^\n]*)", body)
        self.assertEqual(installs, ["minisign"])
        actions = set(re.findall(r"uses: ([^@\s]+)@", body))
        self.assertEqual(
            actions, {"actions/checkout", "actions/download-artifact", "actions/attest"}
        )

    def test_the_promote_job_publishes_only_the_verified_candidate(self) -> None:
        body = self.jobs["promote"]
        self.assertIn("candidate.py verify", body)
        self.assertIn("--print-files", body)
        self.assertIn("gh attestation verify", body)
        self.assertIn("--deny-self-hosted-runners", body)
        self.assertIn("run-id: ${{ needs.resolve_release.outputs.candidate_run_id }}", body)
        self.assertIn("publish-release-draft.sh --publish", body)

    def test_nothing_listens_on_tags_or_releases(self) -> None:
        for path in sorted(WORKFLOWS.glob("*.yml")):
            triggers = top_block(path.read_text(encoding="utf-8"), "on")
            with self.subTest(workflow=path.name):
                self.assertNotRegex(triggers, r"(?m)^  release:")
                self.assertNotRegex(triggers, r"(?m)^    tags:")


class CandidateBuild(unittest.TestCase):
    """release-candidate.yml builds from the source commit with tooling from protected main."""

    DESKTOP_LEGS = ("bundle-windows", "bundle-linux", "bundle-macos")
    LEGS = (*DESKTOP_LEGS, "bundle-android")

    def setUp(self) -> None:
        self.path = WORKFLOWS / "release-candidate.yml"
        self.text = self.path.read_text(encoding="utf-8")
        self.jobs = jobs(self.path)

    def test_regression_the_legs_cache_no_target_directory(self) -> None:
        # 2026-10-05: the legs' target/ caches (release-*, about 4 GB) took the repository past
        # GitHub's 10 GB Actions cache limit, which evicts the least recently used entries first:
        # the macOS caches of ci.yml, which no pull request reads. The Intel Mac leg of main's CI
        # then built cold (47 min) and the v0.0.44 candidate's 45-minute source gate gave up on it.
        for leg in self.LEGS:
            body = "\n".join(code_lines(self.jobs[leg]))
            with self.subTest(leg=leg):
                self.assertIn("Swatinem/rust-cache@", body)
                self.assertIn("cache-targets: false", body)

    def test_the_delta_proof_has_no_escape(self) -> None:
        self.assertNotRegex(self.text, r"allow[_-]unproven")
        self.assertIn("check-release-delta.py", self.jobs["prepare"])

    def test_the_candidate_checks_the_what_s_new_lists_against_the_version_it_builds(self) -> None:
        # Every list after the last release carries the version being built (docs/dictation.md §40),
        # with the tooling of the workflow commit; a backfilled tag reads main before it.
        steps = re.split(r"\n      - name: ", "\n".join(code_lines(self.jobs["prepare"])))
        names = [step.splitlines()[0] for step in steps]
        check = steps[names.index("Check the what's-new lists against the version being built")]
        self.assertIn(
            'node .release-tooling/.github/scripts/check-whats-new.mjs --repo source --base "$base" --version "$VERSION"',
            check,
        )
        self.assertIn("VERSION: ${{ steps.identity.outputs.version }}", check)
        self.assertIn('base=${EXPECTED_BASE_SHA:-$(git -C source rev-parse "${EXPECTED_HEAD_SHA}^")}', check)
        self.assertLess(names.index("Node.js (the what's-new check)"), names.index("Check the what's-new lists against the version being built"))
        self.assertLess(names.index("Validate workflow, pull request, release delta, tree and version"), names.index("Node.js (the what's-new check)"))

    def test_only_the_aggregate_job_can_mint_attestations(self) -> None:
        holders = sorted(
            name for name, body in self.jobs.items() if "id-token: write" in "\n".join(code_lines(body))
        )
        self.assertEqual(holders, ["aggregate"])
        self.assertNotRegex("\n".join(code_lines(self.jobs["aggregate"])), r"\b(cargo|pnpm|make)\b")

    def test_each_leg_builds_the_source_with_tooling_from_the_workflow_commit(self) -> None:
        for leg in self.LEGS:
            with self.subTest(leg=leg):
                body = self.jobs[leg]
                source = body.index("- name: Checkout exact source")
                tooling = body.index("- name: Checkout trusted release tooling")
                # The source is checked out at the root first: a later root checkout would clean
                # .release-tooling away.
                self.assertLess(source, tooling)
                self.assertIn("ref: ${{ inputs.expected_head_sha }}", body[source:tooling])
                self.assertNotIn("path:", body[source:tooling])
                self.assertIn("ref: ${{ github.workflow_sha }}", body[tooling:])
                self.assertIn("path: .release-tooling", body[tooling:])
                self.assertIn(".release-tooling/scripts/release/updater-json.py collect", body)

    def test_the_linux_leg_refuses_a_library_its_packages_do_not_depend_on(self) -> None:
        self.assertIn("voltip_linux_sonames_accounted ../../target/release/voltip-desktop", self.jobs["bundle-linux"])

    def test_the_linux_leg_ships_the_headless_server_built_before_any_signing_key(self) -> None:
        body = self.jobs["bundle-linux"]
        build = body.index("- name: Build and package voltip-server (tar.gz)")
        signing = body.index("- name: Bundle and sign (deb, AppImage)")
        collect = body.index("- name: Collect bundles and evidence")
        self.assertLess(build, signing, "nothing is compiled after the signing step")
        step = "\n".join(code_lines(body[build:signing]))
        # The source's packaging script, then the trusted copy of the checks on the same binary.
        self.assertIn("scripts/build-server-linux-x64.sh dist/server-linux-x64", step)
        self.assertNotIn(".release-tooling/scripts/build-server-linux-x64.sh", step)
        self.assertIn(". .release-tooling/scripts/lib/artefact-checks.sh", step)
        self.assertIn("voltip_scan_provider_keys target/release/voltip-server release", step)
        self.assertIn("voltip_linux_sonames_accounted target/release/voltip-server release VOLTIP_SERVER_SONAMES", step)
        self.assertNotIn("secrets.", step)
        gather = body[collect:]
        self.assertIn("VERSION: ${{ needs.prepare.outputs.version }}", gather)
        self.assertIn(
            '--extra "voltip-server-${VERSION}-linux-x64.tar.gz=dist/server-linux-x64/voltip-server-${VERSION}-linux-x64.tar.gz"',
            gather,
        )

    def test_regression_the_linux_leg_bundles_an_apprun_every_user_can_run(self) -> None:
        # The AppImage catalogue's test of 0.2.1 (AppImage/appimage.github.io run 40927635842,
        # 2026-11): under firejail --appimage the app stopped at "AppRun.wrapped: Permission
        # denied". tauri-bundler had cached AppRun with mode 0770 and packaged it so
        # (scripts/lib/appimage.sh). The pinned copy, 0755, is placed in a step of its own before
        # the bundle step (the download is not where the signing key is), and the trusted copy of
        # the check reads every AppImage the leg collects; unsquashfs comes with squashfs-tools.
        steps = re.split(r"\n      - name: ", "\n".join(code_lines(self.jobs["bundle-linux"])))
        names = [step.split("\n", 1)[0] for step in steps]
        placing = [i for i, step in enumerate(steps) if "voltip_appimage_apprun" in step]
        checking = [i for i, step in enumerate(steps) if "voltip_check_appimage_permissions" in step]
        self.assertEqual(len(placing), 1, "one step places the AppRun")
        self.assertEqual(len(checking), 1, "one step checks the AppImage")
        bundled = names.index("Bundle and sign (deb, AppImage)")
        collected = names.index("Collect bundles and evidence")
        self.assertLess(placing[0], bundled)
        self.assertLess(bundled, checking[0])
        self.assertLess(checking[0], collected)
        for index in (placing[0], checking[0]):
            with self.subTest(step=names[index]):
                self.assertIn(". .release-tooling/scripts/lib/appimage.sh", steps[index])
                self.assertNotIn("secrets.", steps[index])
        self.assertIn("target/release/bundle/appimage/*.AppImage", steps[checking[0]])
        self.assertIn("squashfs-tools", steps[names.index("Linux system dependencies (Tauri bundler, webkit2gtk, ALSA, X11)")])

    def test_the_sherpa_fingerprint_is_cleared_in_the_source_target(self) -> None:
        # forget-sherpa-onnx-build.sh cds to the checkout it sits in and clears that target/. The
        # Android app links no sherpa-onnx.
        for leg in self.DESKTOP_LEGS:
            with self.subTest(leg=leg):
                body = self.jobs[leg]
                self.assertIn("run: .github/scripts/forget-sherpa-onnx-build.sh", body)
                self.assertNotIn(".release-tooling/.github/scripts/forget-sherpa-onnx-build.sh", body)

    def test_the_macos_legs_sign_with_the_release_certificate(self) -> None:
        # docs/runbook.md 发布 · macOS 签名: one fixed self-signed certificate, never ad hoc, checked on
        # the app and every Mach-O inside it against the one requirement release-targets.json names.
        body = self.jobs["bundle-macos"]
        imported = body.index("macos-signing-keychain.sh import --expect-sha1")
        bundled = body.index("- name: Bundle and sign (app, dmg)")
        checked = body.index("--expect-requirement")
        self.assertLess(imported, bundled)
        self.assertLess(bundled, checked)
        self.assertIn("APPLE_SIGNING_IDENTITY: ${{ secrets.MACOS_SIGNING_IDENTITY }}", body[bundled:checked])
        self.assertIn(".macos_signing.designated_requirement .release-tooling/.github/release-targets.json", body)
        self.assertIn("/.github/release-targets.json", body)
        removal = body.index("- name: Remove the release signing keychain")
        self.assertIn("if: always()", body[removal:])
        self.assertIn("macos-signing-keychain.sh remove", body[removal:])
        # Regression (candidate 36550741255, 2026-09-29): removing the admin trust setting waited
        # for a dialog and hung the leg. The clean-up is bounded and never fails the leg, and the
        # script no longer touches the trust setting on the way out.
        self.assertIn("timeout-minutes: 2", body[removal:])
        self.assertIn("continue-on-error: true", body[removal:])
        script = (ROOT / ".github/scripts/macos-signing-keychain.sh").read_text(encoding="utf-8")
        self.assertNotIn("remove-trusted-cert", script)
        self.assertIn("MACOS_CERTIFICATE_PRESENT", self.jobs["prepare"])
        # Local and ordinary CI builds stay ad hoc; the hardened runtime stays off (a certificate
        # without a Team ID would make library validation refuse the embedded dylibs).
        config = json.loads((ROOT / "apps/desktop/src-tauri/tauri.macos.conf.json").read_text(encoding="utf-8"))
        self.assertEqual(config["bundle"]["macOS"]["signingIdentity"], "-")
        self.assertFalse(config["bundle"]["macOS"]["hardenedRuntime"])

    def test_the_intel_package_builds_on_apple_silicon(self) -> None:
        # 2026-11-10: the Intel leg was the longest after the Linux one, 26.8 minutes in the 0.3.1
        # candidate (42733161564), 21.2 of them a cold build on macos-15-intel; the same build took
        # 12.0 on macos-15. macos-15-intel, GitHub's last x86_64 image, goes away in 2027-08. The leg
        # cross-builds with an explicit --target; the bundle check runs the app's --version, which on
        # Apple silicon runs the x86_64 binary under Rosetta 2, and requires this release's version.
        body = self.jobs["bundle-macos"]
        runners = dict(re.findall(r"(?m)^\s+- target: (\S+)\n\s+runner: (\S+)$", body))
        self.assertEqual(runners, {"aarch64-apple-darwin": "macos-15", "x86_64-apple-darwin": "macos-15"})
        targets = json.loads((ROOT / ".github/release-targets.json").read_text(encoding="utf-8"))["targets"]
        intel = next(entry for entry in targets if entry["target"] == "x86_64-apple-darwin")
        self.assertEqual((intel["runner"], intel["cross"]), ("macos-15", True))
        self.assertIn('cargo tauri build --ci --target "$MACOS_TARGET"', body)
        self.assertIn(".release-tooling/.github/scripts/check-macos-bundle.sh", body)
        check = (ROOT / ".github/scripts/check-macos-bundle.sh").read_text(encoding="utf-8")
        self.assertIn('reported=$("$app/Contents/MacOS/voltip-desktop" --version)', check)
        self.assertIn('[ "$reported" = "voltip $version" ]', check)

    def test_every_leg_is_sealed_and_gated(self) -> None:
        for job in ("aggregate", "gate"):
            match = re.search(r"(?m)^    needs: \[([^\]]*)\]$", self.jobs[job])
            self.assertIsNotNone(match, f"{job} lists its needs on one line")
            needs = {name.strip() for name in match.group(1).split(",")}
            with self.subTest(job=job):
                self.assertEqual(sorted(set(self.LEGS) - needs), [])
        legs = {name for name in self.jobs if name.startswith("bundle-")}
        self.assertEqual(legs, set(self.LEGS))

    def test_the_android_leg_signs_outside_the_build_with_the_pinned_certificate(self) -> None:
        # docs/runbook.md 发布 · Android: one key for the GitHub APK and for Google Play. Gradle builds
        # unsigned with no signing material; the key exists in the signing step alone, which runs
        # tooling from the workflow commit; the checks require the certificate release-targets.json
        # pins on both packages.
        body = self.jobs["bundle-android"]
        built = body.index("- name: Build (unsigned APK and AAB)")
        signed = body.index("- name: Sign with the release key")
        checked = body.index("- name: Check the APK and the AAB")
        collected = body.index("- name: Collect bundles and evidence")
        self.assertLess(built, signed)
        self.assertLess(signed, checked)
        self.assertLess(checked, collected)
        self.assertNotIn("secrets.ANDROID_", body[:signed])
        self.assertNotIn("secrets.ANDROID_", body[checked:])
        self.assertIn(".release-tooling/.github/scripts/sign-android-package.sh", body[signed:checked])
        self.assertIn("rm -f \"$ANDROID_KEYSTORE\"", body[signed:checked])
        self.assertIn(".android_signing.certificate_sha256 .release-tooling/.github/release-targets.json", body[checked:collected])
        self.assertIn(".release-tooling/.github/scripts/check-android-package.sh", body[checked:collected])
        self.assertIn("/.github/release-targets.json", body)
        self.assertIn("--updater-bundle none", body[collected:])
        self.assertIn("--updater false", body[collected:])
        self.assertIn("scripts/build-android-rn.sh --unsigned", body[built:signed])
        self.assertNotIn("VOLTIP_ANDROID_", self.text)
        # Every Android secret is required before a leg starts, and read nowhere but there and in
        # the signing step.
        prepare = self.jobs["prepare"]
        for name in ("ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_PASSWORD"):
            with self.subTest(secret=name):
                self.assertIn(f"{name}_PRESENT: ${{{{ secrets.{name} != '' }}}}", prepare)
                self.assertEqual(self.text.count(f"secrets.{name} "), 2)
        targets = json.loads((ROOT / ".github/release-targets.json").read_text(encoding="utf-8"))
        self.assertRegex(targets["android_signing"]["certificate_sha256"], r"^[0-9a-f]{64}$")

    def test_the_android_leg_builds_the_react_native_app_under_the_tauri_apps_package(self) -> None:
        # docs/mobile-rn.md §6: since 0.0.50 the Android app is the React Native one, under the
        # package the Tauri phone app had, and the Tauri app is no longer built (user decision
        # 2026-10-09). It comes from the source's build script, unsigned and before the key exists;
        # the signing step signs its APK and AAB with the release key, and both ship under the
        # release names an installed Tauri app's update check and Google Play take.
        body = self.jobs["bundle-android"]
        built = body.index("- name: Build (unsigned APK and AAB)")
        signed = body.index("- name: Sign with the release key")
        checked = body.index("- name: Check the APK and the AAB")
        collected = body.index("- name: Collect bundles and evidence")
        self.assertLess(built, signed, "nothing is compiled after the signing step")
        step = "\n".join(code_lines(body[built:signed]))
        self.assertIn("scripts/build-android-rn.sh --unsigned", step)
        self.assertNotIn(".release-tooling/scripts/build-android-rn.sh", step)
        self.assertNotIn("secrets.", step)
        self.assertIn(".release-tooling/.github/scripts/install-cargo-ndk.sh", body[:built])
        code = "\n".join(code_lines(body))
        for gone in ("cargo tauri android", "install-cargo-tauri.sh", "--app mobile", "Voltip-RN_", "--extra"):
            with self.subTest(gone=gone):
                self.assertNotIn(gone, code)
        self.assertIn(
            '.release-tooling/.github/scripts/sign-android-package.sh \\\n'
            '            "dist/android-rn/Voltip_${VERSION}_android_arm64-unsigned.apk" \\\n'
            '            "dist/android-rn/Voltip_${VERSION}_android_arm64-unsigned.aab" android-bundle "$VERSION"',
            body[signed:checked],
        )
        self.assertIn(
            '.release-tooling/.github/scripts/check-android-package.sh \\\n'
            '            "android-bundle/apk/Voltip_${VERSION}_android_arm64.apk" \\\n'
            '            "android-bundle/aab/Voltip_${VERSION}_android_arm64.aab" "$certificate" "$VERSION"',
            body[checked:collected],
        )
        gather = body[collected:]
        self.assertIn("--bundle-dir android-bundle", gather)
        self.assertIn("--bundles apk,aab,mapping\n", gather)
        # R8's map (docs/mobile-rn.md §6) goes into the bundle directory after the checks, unsigned.
        mapped = body.index("- name: Put R8's map beside the packages")
        self.assertLess(checked, mapped)
        self.assertLess(mapped, collected)
        self.assertIn(
            'cp "dist/android-rn/Voltip_${VERSION}_android_arm64-mapping.txt" android-bundle/mapping/',
            body[mapped:collected],
        )
        targets = json.loads((ROOT / ".github/release-targets.json").read_text(encoding="utf-8"))
        android = next(entry for entry in targets["targets"] if entry["platform"] == "android")
        self.assertEqual(android["bundles"], ["apk", "aab", "mapping"])
        # The app takes its version from the repository, which release-please writes, and the
        # package the Tauri app had.
        config = (ROOT / "apps/mobile-rn/app.config.js").read_text(encoding="utf-8")
        self.assertIn('require("../../package.json")', config)
        app = json.loads((ROOT / "apps/mobile-rn/app.json").read_text(encoding="utf-8"))["expo"]
        self.assertNotIn("version", app)
        self.assertNotIn("versionCode", app["android"])
        self.assertEqual(app["android"]["package"], "dev.voltip.mobile")
        self.assertEqual(app["name"], "Voltip")
        # The history holds what was said: it stays out of the system's cloud backup. Expo's
        # default is to back the data folder up.
        self.assertIs(app["android"].get("allowBackup"), False)

    def test_regression_the_release_apk_starts_on_a_device_before_it_is_sealed(self) -> None:
        # 2026-10-01: 0.0.18 and 0.0.19 closed at once on the user's phone although every package
        # check passed; nothing had started the APK. The signed leg runs on an emulator in a job
        # with no secrets, and both the seal and the gate wait for it.
        body = self.jobs["device-android"]
        self.assertIn("needs: [prepare, bundle-android]", body)
        self.assertIn("name: candidate-aarch64-linux-android", body)
        self.assertIn(".release-tooling/.github/scripts/android-device-smoke.sh android-leg/dist device\n", body)
        self.assertNotIn("--app", body)
        self.assertNotIn("secrets.", body)
        self.assertNotRegex(body, r"name: candidate-(?!aarch64-linux-android)")
        for job in ("aggregate", "gate"):
            with self.subTest(job=job):
                self.assertRegex(self.jobs[job], r"(?m)^    needs: \[[^\]]*\bdevice-android\b")

    def test_every_leg_bakes_in_the_feedback_endpoint(self) -> None:
        # The phone sends feedback of its own too (user decision 2026-10-01): a leg without the
        # endpoint would ship a 反馈 page that can only point to GitHub.
        for leg in self.LEGS:
            with self.subTest(leg=leg):
                body = self.jobs[leg]
                self.assertIn("VOLTIP_FEEDBACK_URL: ${{ secrets.VOLTIP_FEEDBACK_URL }}", body)
                self.assertIn("VOLTIP_FEEDBACK_TOKEN: ${{ secrets.VOLTIP_FEEDBACK_TOKEN }}", body)

    def test_the_packages_carry_every_built_in_engine(self) -> None:
        # docs/dictation.md §3.19: the built-in clean-up is part of the packages until it closes, beside
        # the recognition, the relay and the device tickets.
        baked_in = (
            "VOLTIP_ASR_URL", "VOLTIP_ASR_TOKEN", "VOLTIP_ASR_MODEL", "VOLTIP_REFINE_URL", "VOLTIP_REFINE_API_KEY", "VOLTIP_REFINE_MODEL",
            "VOLTIP_RELAY_URL", "VOLTIP_AUTH_URL",
        )
        for leg in self.LEGS:
            for name in baked_in:
                with self.subTest(leg=leg, name=name):
                    self.assertIn(f"{name}: ${{{{ secrets.{name} }}}}", self.jobs[leg])
        # A package without one of them is refused before anything is built.
        prepare = self.jobs["prepare"]
        required = re.search(r"for name in ((?:VOLTIP_\w+ ?)+); do", prepare)
        assert required is not None
        self.assertEqual(set(required.group(1).split()), {*baked_in, "VOLTIP_ACCESS_MASTER"})
        for name in required.group(1).split():
            with self.subTest(required=name):
                self.assertIn(f"{name}_PRESENT: ${{{{ secrets.{name} != '' }}}}", prepare)
        # Every desktop package and the server is still searched for a provider's key.
        self.assertIn("voltip_scan_provider_keys", self.jobs["bundle-linux"])
        self.assertIn("voltip_scan_provider_keys", self.jobs["bundle-macos"])
        for script in ("build-windows-x64.sh", "build-android-rn.sh"):
            self.assertIn("voltip_scan_provider_keys", (ROOT / "scripts" / script).read_text(encoding="utf-8"))

    def test_every_leg_bakes_in_the_build_key_and_auth_url(self) -> None:
        # docs/pairing.md 「设备票据」: an official build proves its version with the build key and
        # renews its ticket at VOLTIP_AUTH_URL. The master secret is in one step of each leg only,
        # which derives this version's key, masks it and requires it; the package's scan checks
        # the key is not whole in the binary and that the build took it.
        for leg in self.LEGS:
            with self.subTest(leg=leg):
                body = self.jobs[leg]
                self.assertIn("VOLTIP_AUTH_URL: ${{ secrets.VOLTIP_AUTH_URL }}", body)
                self.assertEqual(body.count("secrets.VOLTIP_ACCESS_MASTER"), 1, "one step holds the master secret")
                derive = body.index("- name: Derive the build key")
                step = body[derive:].split("\n      - name:", 1)[0]
                self.assertIn("VOLTIP_ACCESS_MASTER: ${{ secrets.VOLTIP_ACCESS_MASTER }}", step)
                self.assertIn("voltip_build_key_ci", step)
                self.assertLess(derive, body.index("- name: Build"), "the key is in the environment before the build")
        lib = (ROOT / "scripts/lib/build-key.sh").read_text(encoding="utf-8")
        self.assertIn("::add-mask::", lib)
        self.assertIn("VOLTIP_REQUIRE_BUILD_KEY=1", lib)
        prepare = self.jobs["prepare"]
        for name in ("VOLTIP_AUTH_URL", "VOLTIP_ACCESS_MASTER"):
            self.assertIn(f"{name}_PRESENT: ${{{{ secrets.{name} != '' }}}}", prepare)
        for script in ("build-linux-x64.sh", "build-windows-x64.sh", "build-server-linux-x64.sh", "build-android-rn.sh"):
            with self.subTest(script=script):
                text = (ROOT / "scripts" / script).read_text(encoding="utf-8")
                self.assertIn("voltip_scan_build_key", text)
                self.assertIn(". scripts/lib/build-key.sh && voltip_build_key", text)
        for leg, binary in (("bundle-linux", "target/release/voltip-desktop"), ("bundle-linux", "target/release/voltip-server"), ("bundle-macos", "target/$MACOS_TARGET/release/voltip-desktop")):
            with self.subTest(leg=leg, binary=binary):
                self.assertRegex(self.jobs[leg], r'voltip_scan_build_key "?' + re.escape(binary))

    def test_regression_the_key_alias_is_no_secret(self) -> None:
        # Candidate 36844362994 (0.0.18, 2026-10-01): the alias was the secret ANDROID_KEY_ALIAS,
        # whose value is the project's name, so GitHub masked "voltip" in every log line of
        # `prepare` and the Android leg ("sunerpy/***", "dev.***.mobile"). The alias names the key
        # inside the keystore and reveals nothing; release-targets.json holds it.
        self.assertNotIn("ANDROID_KEY_ALIAS", "\n".join(code_lines(self.jobs["prepare"])))
        self.assertNotIn("secrets.ANDROID_KEY_ALIAS", self.text)
        body = self.jobs["bundle-android"]
        signed = body.index("- name: Sign with the release key")
        checked = body.index("- name: Check the APK and the AAB")
        self.assertIn(".android_signing.key_alias .release-tooling/.github/release-targets.json", body[signed:checked])
        targets = json.loads((ROOT / ".github/release-targets.json").read_text(encoding="utf-8"))
        self.assertEqual(targets["android_signing"]["key_alias"], "voltip")

    def test_the_gate_status_is_written_only_in_automatic_mode(self) -> None:
        gate = self.jobs["gate"]
        self.assertIn("if: always()", gate)
        self.assertIn('if [ "$MODE" = automatic ]; then', gate)


class ContinuousIntegration(unittest.TestCase):
    def setUp(self) -> None:
        self.path = WORKFLOWS / "ci.yml"
        self.jobs = jobs(self.path)

    def test_no_merge_queue_entry_without_a_candidate_status(self) -> None:
        # The ruleset requires `Release candidate`, which nothing writes for a merge group.
        triggers = top_block(self.path.read_text(encoding="utf-8"), "on")
        self.assertNotRegex(triggers, r"(?m)^  merge_group:")

    def test_pull_requests_that_are_not_releases_get_the_candidate_status(self) -> None:
        body = self.jobs["candidate-status"]
        self.assertIn("github.event_name == 'pull_request'", body)
        self.assertIn("statuses: write", body)
        self.assertIn("context='Release candidate'", body)
        # release-please's PR is recognised without its label: the label arrives after `opened`.
        self.assertIn("github-actions[bot]", body)
        self.assertIn("release-please--branches--main--", body)
        self.assertNotIn("autorelease", body)
        self.assertNotIn("candidate-status", self.jobs["ci-success"])

    def test_regression_ci_success_needs_every_job_but_the_advisory_ones(self) -> None:
        # v0.0.5 (2026-09-28): the candidate's gate commit 06334e6 had `macos-x64` red in main's CI
        # run 36461609860 while `CI Success` was green, because `macos` was not one of its needs, and
        # the source gate reads only `CI Success`. A job outside the aggregate is invisible to the
        # release. The only exceptions: `candidate-status` writes the ruleset's status and must not
        # wait for CI, and `codecov` is an upload to an outside service the file header leaves out.
        match = re.search(r"(?m)^    needs: \[([^\]]*)\]$", self.jobs["ci-success"])
        self.assertIsNotNone(match, "ci-success lists its needs on one line")
        needs = {name.strip() for name in match.group(1).split(",")}
        advisory = {"ci-success", "candidate-status", "codecov"}
        self.assertEqual(sorted(set(self.jobs) - advisory - needs), [], "jobs CI Success does not wait for")
        self.assertEqual(sorted(needs - set(self.jobs)), [], "needs that name no job")

    def test_the_android_job_builds_signs_and_checks_as_the_candidate_does_with_a_key_of_its_own(self) -> None:
        # The React Native app since 0.0.50 (docs/mobile-rn.md §6): one Android job, no Tauri one.
        body = self.jobs["android"]
        self.assertIn("if: needs.changes.outputs.code == 'true'", body)
        self.assertNotIn("secrets.", body)
        built = body.index("- name: Build the unsigned release APK and AAB (scripts/build-android-rn.sh --unsigned)")
        signed = body.index("- name: Sign with a key made for this run")
        checked = body.index("- name: Check the packages")
        self.assertLess(built, signed)
        self.assertLess(signed, checked)
        self.assertIn("scripts/build-android-rn.sh --unsigned", body[built:signed])
        self.assertIn('VOLTIP_ALLOW_NO_BUILTIN_ENGINES: "1"', body[built:signed])
        self.assertIn('.github/scripts/sign-android-package.sh "dist/android-rn/Voltip_${version}_android_arm64-unsigned.apk"', body[signed:checked])
        self.assertIn('.github/scripts/check-android-package.sh "android-bundle/apk/Voltip_${version}_android_arm64.apk"', body[checked:])
        self.assertIn('"$CI_ANDROID_CERT_SHA256"', body[checked:])
        self.assertIn(".github/scripts/install-cargo-ndk.sh", body[:built])
        self.assertIn("make android-clippy", body)
        code = "\n".join(code_lines(body))
        for gone in ("cargo tauri android", "install-cargo-tauri.sh", "--app mobile", "Voltip-RN_"):
            with self.subTest(gone=gone):
                self.assertNotIn(gone, code)
        cache = "\n".join(code_lines(body))
        self.assertIn("shared-key: ci-android", cache)
        self.assertNotIn("android-rn", self.jobs)
        self.assertNotIn("android-rn-device", self.jobs)

    def test_regression_ci_starts_the_android_app_on_a_device(self) -> None:
        # 2026-10-01: the packages passed every check and still closed on start on a phone.
        body = self.jobs["android-device"]
        self.assertIn("needs: [android]", body)
        self.assertIn(".github/scripts/android-device-smoke.sh android-apk device", body)
        self.assertIn("name: voltip-android-apk", self.jobs["android"])

    def test_regression_ci_exercises_paste_in_a_different_android_app(self) -> None:
        # A check mark after recognition did not prove anything was pasted on Xiaomi.
        build, device = self.jobs["android"], self.jobs["android-device"]
        self.assertIn(".github/scripts/paste-probe/build.sh paste-apks", build)
        for job in [build, device]:
            self.assertIn("name: android-paste-probe", job)
        self.assertIn(".github/scripts/paste-probe/run.sh paste-apks", device)
        self.assertNotIn("paste-probe", (ROOT / ".github/workflows/release-candidate.yml").read_text())

    def test_regression_android_17_runs_the_paste_probe_on_a_separate_avd(self) -> None:
        # The Xiaomi 17 Pro Max still could not confirm its input window after the
        # API 35 probe passed. Android 17 SDK packages include the minor version.
        steps = self.jobs["android-device"].split("\n      - name: ")
        runs = [s for s in steps if "uses: reactivecircus/android-emulator-runner@" in s]
        self.assertEqual(len(runs), 2)
        first, second = runs
        self.assertEqual(
            next(line for line in first.splitlines() if "uses: " in line),
            next(line for line in second.splitlines() if "uses: " in line),
        )
        self.assertIn("api-level: 35", first)
        self.assertIn(".github/scripts/android-device-smoke.sh android-apk device", first)
        self.assertIn(".github/scripts/paste-probe/run.sh paste-apks", first)
        self.assertIn("api-level: '37.0'", second)
        self.assertIn("target: default", second)
        self.assertIn("arch: x86_64", second)
        self.assertIn("avd-name: paste-api37", second)
        self.assertNotIn("avd-name: paste-api37", first)
        self.assertIn("force-avd-creation: false", second)
        self.assertIn("emulator-port: 5556", second)
        self.assertRegex(second, r"adb shell getprop ro\.build\.version\.sdk .* = 37\n")
        self.assertIn(".github/scripts/paste-probe/run.sh paste-apks", second)
        self.assertNotIn("android-device-smoke.sh", second)
        self.assertNotIn("continue-on-error", second)
        prepare = steps[steps.index(second) - 1]
        self.assertIn("cmdline-tools;22.0", prepare)
        self.assertIn("system-images;android-37.0;default;x86_64", prepare)
        self.assertIn("target=android-37.0", prepare)

    def test_regression_the_react_native_build_compiles_nothing_for_the_build_host(self) -> None:
        # PR #123's first CI run: the UniFFI bindings came from a debug build of the shell for the
        # build host, and on the Android runner, which has no ALSA headers, alsa-sys stopped it.
        # The bindings now come from the Android library itself, which keeps its symbols out of
        # cargo, and the script strips the packaged copy.
        script = (ROOT / "scripts/build-android-rn.sh").read_text(encoding="utf-8")
        code = "\n".join(line for line in script.splitlines() if not line.lstrip().startswith("#"))
        self.assertNotRegex(code, r"cargo build[^\n]*-p voltip-mobile-rn")
        self.assertIn('generate --library "$lib" --language kotlin', code)
        self.assertLess(code.index('generate --library "$lib"'), code.index('llvm-strip" --strip-all "$lib"'))
        self.assertLess(code.index('llvm-strip" --strip-all "$lib"'), code.index('voltip_scan_provider_keys "$lib"'))
        cargo = (ROOT / "Cargo.toml").read_text(encoding="utf-8")
        self.assertIn('[profile.release.package.voltip-mobile-rn]\nstrip = false', cargo)

    def test_regression_android_8_can_clone_a_shell_handle(self) -> None:
        # Android 8.0 AVD, 2026-12-28: ConnectivityThread failed in reconnectRelay →
        # VoltipShell.uniffiCloneHandle with NoSuchMethodError. Reference.reachabilityFence
        # first exists on API 28. UniFFI has a Java 8 implementation for older devices.
        root = ROOT / "apps/mobile-rn"
        bindings = tomllib.loads((root / "rust/uniffi.toml").read_text(encoding="utf-8"))["bindings"]["kotlin"]
        self.assertTrue(bindings.get("java_8_compatible", False))
        script = (ROOT / "scripts/build-android-rn.sh").read_text(encoding="utf-8")
        self.assertIn("java.lang.ref.Reference.reachabilityFence(", "\n".join(code_lines(script)))

    def test_regression_the_native_module_keeps_its_release_unit_tests(self) -> None:
        # 2026-11-07, Expo SDK 58: Android Gradle Plugin 9 creates unit tests only for the build
        # type a module tests (android.onlyEnableUnitTestForTheTestedBuildType is true from 9.0),
        # debug unless it names another, and Gradle stopped at "task 'testReleaseUnitTest' not
        # found in project ':voltip-native'". The module tests its release build, which
        # assembleRelease compiles anyway.
        script = (ROOT / "scripts/build-android-rn.sh").read_text(encoding="utf-8")
        code = "\n".join(line for line in script.splitlines() if not line.lstrip().startswith("#"))
        self.assertIn(":voltip-native:testReleaseUnitTest", code)
        gradle = (ROOT / "apps/mobile-rn/modules/voltip-native/android/build.gradle").read_text(encoding="utf-8")
        start = gradle.index("\nandroid {\n")
        android = gradle[start : gradle.index("\n}\n", start)]
        self.assertRegex(android, r"\n  testBuildType 'release'\n")

    def test_regression_the_device_smoke_starts_the_app_by_its_release_name(self) -> None:
        # The candidate's Android leg once held Voltip_*.apk and Voltip-RN_*.apk, and `Voltip-RN_`
        # sorts first: the smoke took the first *.apk of the directory. It looks for the app's own
        # release name, and refuses a directory with more than one.
        script = (ROOT / ".github/scripts/android-device-smoke.sh").read_text(encoding="utf-8")
        self.assertNotIn("-name '*.apk'", script)
        self.assertIn("package=dev.voltip.mobile name='Voltip_*.apk'", script)
        self.assertIn('found=$(find "$apk" -name "$name" | sort)', script)

    def test_ci_success_decides_with_the_tested_script_and_the_event(self) -> None:
        # `.github/scripts/ci-success.sh` holds the rule (scripts/release/test_ci_success.py): the
        # `macos` legs may be skipped on a pull request only, since they never run on one.
        body = "\n".join(code_lines(self.jobs["ci-success"]))
        self.assertIn("if: always()", body)
        self.assertIn(".github/scripts/ci-success.sh", body)
        self.assertIn("NEEDS_JSON: ${{ toJSON(needs) }}", body)
        self.assertIn("EVENT: ${{ github.event_name }}", body)
        self.assertIn("github.event_name == 'push' || github.event_name == 'workflow_dispatch'", self.jobs["macos"])

    def test_regression_the_keychain_harness_builds_outside_the_timed_check(self) -> None:
        # 2026-10-01 (main CI 36931331563): a cold release build of the harness took 14 min 32 s of
        # the check's 15 minutes on the Intel Mac, and the release candidate waited on the rerun.
        body = self.jobs["macos"]
        steps = re.split(r"\n      - name: ", body)
        build = next(s for s in steps if s.startswith("Build the keychain pre-install harness"))
        check = next(s for s in steps if s.startswith("Keychain pre-install hand-over"))
        self.assertIn("--bin keychain_preinstall", build)
        self.assertNotIn("cargo build", check)
        self.assertLess(body.index("Build the keychain pre-install harness"), body.index("Keychain pre-install hand-over"))

    def test_regression_the_smoke_models_come_from_the_actions_cache(self) -> None:
        # 2026-10-06 (main CI 37401697547): huggingface.co and hf-mirror.com were both unreachable
        # for a minute and the Intel Mac's headless run failed on the model download. Every job that
        # runs the headless smoke seeds the library from one cross-OS cache entry that main writes.
        key = "key: smoke-models-${{ hashFiles('crates/voltip-asr-local/src/catalogue.rs') }}"
        for name in ("windows-native", "smoke-desktop", "macos"):
            code = "\n".join(code_lines(self.jobs[name]))
            with self.subTest(job=name):
                runs = re.findall(r"smoke-native-cli\.ps1[^\n]*", code)
                self.assertTrue(runs)
                for run in runs:
                    self.assertIn("-ModelCache smoke-models", run)
                self.assertLess(code.index("actions/cache/restore@"), code.index("smoke-native-cli.ps1"))
                self.assertLess(code.rindex("smoke-native-cli.ps1"), code.index("actions/cache/save@"))
                self.assertIn("if: github.ref == 'refs/heads/main' && steps.smoke-models.outputs.cache-hit != 'true'", code)
                self.assertEqual(code.count(key), 2)
                self.assertEqual(code.count("enableCrossOsArchive: true"), 2)

    def test_regression_the_keychain_harness_builds_on_the_app_builds_crates(self) -> None:
        # 2026-10-05 (main CI 37293351063, Intel Mac): as an example the harness brought the
        # dev-dependencies, whose features (tauri's `test`, wiremock's hyper) recompiled some sixty
        # crates of the app build, 11 min 12 s of a 47-minute cold run that ran past the release
        # candidate's 45-minute source gate. A bin behind its own feature, with the feature the
        # Tauri CLI gives tauri, builds on the app's crates.
        steps = re.split(r"\n      - name: ", self.jobs["macos"])
        build = "\n".join(code_lines(next(s for s in steps if s.startswith("Build the keychain pre-install harness"))))
        self.assertIn("--bin keychain_preinstall", build)
        self.assertIn("--features keychain-harness,tauri/custom-protocol", build)
        self.assertNotIn("--example", build)
        check = next(s for s in steps if s.startswith("Keychain pre-install hand-over"))
        self.assertIn('"target/$MACOS_TARGET/release/keychain_preinstall"', check)

    def test_regression_every_macos_build_shares_the_apps_deployment_target(self) -> None:
        # 2026-10-02 (main CI 36982316309, Intel Mac): `cargo tauri build` exports the app's
        # minimumSystemVersion as MACOSX_DEPLOYMENT_TARGET and the harness build had none, so the C
        # crates' build scripts ran again and each build recompiled the tree (9 min 14 s and
        # 8 min 15 s with a warm cache); the cache kept whichever build ran last.
        body = self.jobs["macos"]
        steps = re.split(r"\n      - name: ", body)
        export = next(s for s in steps if "MACOSX_DEPLOYMENT_TARGET" in s and "GITHUB_ENV" in s)
        self.assertIn("apps/desktop/src-tauri/tauri.macos.conf.json", export)
        self.assertIn(".bundle.macOS.minimumSystemVersion", export)
        first_build = next(i for i, s in enumerate(steps) if re.search(r"\bcargo (test|build|tauri build)\b", "\n".join(code_lines(s))))
        self.assertLess(steps.index(export), first_build)

    def test_pull_requests_check_the_what_s_new_lists_against_their_base(self) -> None:
        # A shipped list stays as it is and release-please's pull request carries its version in the
        # list being prepared (docs/dictation.md §40): verify-web runs on every pull request, the
        # release PR's included.
        steps = re.split(r"\n      - name: ", "\n".join(code_lines(self.jobs["verify-web"])))
        names = [step.splitlines()[0] for step in steps]
        check = steps[names.index("What's new against the base")]
        self.assertIn("if: github.event_name == 'pull_request'", check)
        self.assertIn("BASE_SHA: ${{ github.event.pull_request.base.sha }}", check)
        self.assertIn('git fetch --no-tags --depth=1 origin "$BASE_SHA"', check)
        self.assertIn('node .github/scripts/check-whats-new.mjs --base "$BASE_SHA"', check)

    def test_the_web_gates_run_the_appimage_check_tests_with_squashfs_tools(self) -> None:
        # scripts/release/test_appimage.py builds squashfs images: on CI it runs instead of skipping.
        code = "\n".join(code_lines(self.jobs["verify-web"]))
        self.assertLess(code.index(".github/scripts/apt-install.sh squashfs-tools"), code.index("./scripts/verify-all.sh verify-web.log"))
        test = (ROOT / "scripts/release/test_appimage.py").read_text(encoding="utf-8")
        self.assertIn('@unittest.skipUnless(os.environ.get("CI") or squashfs_tools(),', test)

    def test_regression_a_runner_lost_in_the_update_check_ends_early_and_leaves_the_machines_state(self) -> None:
        # 2026-11-26/27 (PR runs 45843453853, 45853410576 and 46061322237, attempt 1 each): the hosted
        # windows-2025 runner froze inside "NSIS installer — an in-app update shows no window and
        # opens Voltip again". The step's own 15 minutes never fired, the job log answered 404, and
        # the job ended 39 to 45 minutes later, the last one as "The hosted runner lost communication
        # with the server". Of every job of ci.yml since 2026-10-01 only four lost their runner, all
        # in windows-native's NSIS update steps (the fourth: the upgrade probe, run 42471046202).
        # actions/runner-images#14938 has the same signature and ends such a job at its cap plus a
        # five-minute grace. So the job's cap sits close to its longest run (395 s in November), each
        # update run is a step of its own (the steps API then names the run that froze), and the
        # machine's state before the runs is uploaded before the first one starts.
        body = self.jobs["windows-native"]
        self.assertIn("timeout-minutes: ${{ github.event_name == 'workflow_dispatch' && inputs.upgrade_probe && 120 || 20 }}", body)
        steps = re.split(r"\n      - name: ", body)

        def step(script_args: str) -> int:
            found = [i for i, s in enumerate(steps) if f"smoke-windows-update.ps1 -Setup $setup.FullName -OutDir smoke-windows-update {script_args}" in s]
            self.assertEqual(len(found), 1, script_args)
            return found[0]

        before, passive, silent = step("-Snapshot before"), step("-Run passive"), step("-Run silent")
        upload = next(i for i, s in enumerate(steps) if "uses: actions/upload-artifact@" in s and "smoke-windows-update/machine-before.txt" in s)
        self.assertLess(before, upload)
        self.assertLess(upload, passive)
        self.assertLess(passive, silent)
        # The silent run still gets its verdict after a failed passive one, as in one step before.
        self.assertIn("id: update-passive", steps[passive])
        self.assertIn("if: ${{ !cancelled() && steps.update-passive.outcome != 'skipped' }}", steps[silent])
        # A rerun's attempt uploads its own copy (artifact names are unique within a run).
        self.assertIn("name: windows-update-before-${{ github.run_attempt }}", steps[upload])
        for index in (before, passive, silent):
            limit = re.search(r"(?m)^        timeout-minutes: (\d+)$", steps[index])
            self.assertIsNotNone(limit, steps[index].splitlines()[0])
            self.assertLessEqual(int(limit.group(1)), 8, steps[index].splitlines()[0])
        script = (ROOT / "scripts/smoke-windows-update.ps1").read_text(encoding="utf-8")
        # docs/acceptance.md names the two runs; every wait in a run ends well inside its step's limit.
        self.assertIn("'passive update run (0.1.6 and earlier)'", script)
        self.assertIn("'silent update run (after 0.1.6)'", script)
        self.assertIn("[int] $InstallTimeoutSec = 120", script)
        self.assertIn("[int] $RelaunchTimeoutSec = 45", script)
        # It asks the Restart Manager who holds the exe, as the installer does first, and never
        # shuts anything down itself.
        self.assertIn("RmGetList(uint session", script)
        self.assertNotRegex(script, r"extern \w+ RmShutdown")
        # PowerShell names are case-insensitive: a loop over `$run` assigned the -Run parameter,
        # whose ValidateSet refused the hashtable, and the passive step failed at once (PR #274's
        # first CI run, 46077300426). No variable the script assigns may be a validated parameter.
        block = script[script.index("param(") : script.index("\n)\n")]
        validated = {name.lower() for name in re.findall(r"\[Validate\w+\([^)]*\)\] \[\w+\] \$(\w+)", block)}
        self.assertIn("run", validated)
        assigned = re.findall(r"foreach \(\$(\w+) in|^\s*\$(\w+) = ", script, re.M)
        clashes = sorted({(a or b) for a, b in assigned if (a or b).lower() in validated})
        self.assertEqual(clashes, [], "variables the script assigns that are its validated parameters")

    def test_macos_exercises_the_preinstall_keychain_boundary(self) -> None:
        body = self.jobs["macos"]
        self.assertIn("--bin keychain_preinstall", body)
        self.assertIn(".github/scripts/check-keychain-preinstall.sh", body)
        self.assertNotIn("check-keychain-handoff.sh", body)
        script = (ROOT / ".github/scripts/check-keychain-preinstall.sh").read_text(encoding="utf-8")
        self.assertIn("USER=\"$user\" \"$work/harness\" \"$work/B.app.tar.gz\"", script)
        self.assertIn('make_tar "$work/good/Voltip.app" "$work/B.app.tar.gz"', script)
        self.assertIn('make_tar "$work/bad/Voltip.app" "$work/bad.app.tar.gz"', script)
        self.assertIn("wrong-signature staged app was stopped", script)
        self.assertIn("$user.signed.$b", script)
        self.assertIn("$bad_user.signed.$old", script)


class LinuxPackageScript(unittest.TestCase):
    """scripts/build-linux-x64.sh (`make linux-x64`) bundles the AppImage as the candidate's Linux
    leg does."""

    def test_regression_the_appimage_carries_an_apprun_every_user_can_run(self) -> None:
        # The same fault as CandidateBuild's (0.2.1 under firejail): the pinned AppRun, 0755, is in
        # place before `cargo tauri build`, and the AppImage is checked before anything is copied
        # to the output directory; the script stops at once when unsquashfs is missing.
        code = "\n".join(code_lines((ROOT / "scripts/build-linux-x64.sh").read_text(encoding="utf-8")))
        sourced = code.index(". scripts/lib/appimage.sh")
        placed = code.index("voltip_appimage_apprun")
        built = code.index("cargo tauri build --ci --bundles deb,rpm,appimage")
        checked = code.index('voltip_check_appimage_permissions "$appimage" build-linux-x64')
        copied = code.index('cp "$deb" "$rpm" "$appimage" "$out"/')
        self.assertLess(sourced, placed)
        self.assertLess(placed, built)
        self.assertLess(built, checked)
        self.assertLess(checked, copied)
        # A statement of its own: as the first command of an `&&` list a failure would not stop
        # the script under `set -e`, and the build would go on with the bundles of an earlier run.
        self.assertRegex(code, r"(?m)^\s*voltip_appimage_apprun \|\| exit 1$")
        self.assertRegex(code, r"(?m)^for tool in [^\n]*\bunsquashfs\b")


class ServerPackageBuild(unittest.TestCase):
    """The release build of voltip-server (scripts/build-server-linux-x64.sh, the candidate's Linux
    leg)."""

    def test_regression_voltip_server_builds_in_more_than_one_codegen_unit(self) -> None:
        # Regression (0.3.1 candidate 42733161564, 2026-11-10): the Linux leg spent 19.3 minutes in
        # "Build and package voltip-server", 27.7–34.3 in earlier candidates. As one codegen unit
        # the crate is one LLVM module: `-Z time-passes` measured LLVM_passes 862.717 s for the
        # library (every other pass under a second) and the ThinLTO link took 302.7 s. With 16
        # units, at -j4 as on the runner: 2.0 s and 25.6 s. Every other package keeps one unit.
        profile = tomllib.loads((ROOT / "Cargo.toml").read_text(encoding="utf-8"))["profile"]["release"]
        self.assertEqual(profile["codegen-units"], 1)
        self.assertEqual(profile.get("package", {}).get("voltip-server", {}).get("codegen-units"), 16)


class WindowsPackageScript(unittest.TestCase):
    """scripts/build-windows-x64.sh (`make windows-x64`), which ci.yml's windows-cross job and the
    candidate's Windows leg run, bundles NSIS with the bundler's tools already in place."""

    def test_regression_xwin_can_find_the_sdk_headers_in_a_cold_cache(self) -> None:
        # Run 48922322622: cargo-xwin 0.20.2 cannot find x86_64 headers in the 26100
        # manifest (forward slashes). A clean fetch of 22621 and the protocol check pass.
        for name, job in (("ci.yml", "windows-cross"), ("release-candidate.yml", "bundle-windows")):
            with self.subTest(workflow=name):
                leg = jobs(WORKFLOWS / name)[job]
                self.assertIn('XWIN_SDK_VERSION: "10.0.22621"', leg.split("    steps:")[0])
                self.assertRegex(leg, r"key: xwin-crt-sdk-.*\$\{\{ env\.XWIN_SDK_VERSION \}\}")

    def test_regression_the_nsis_bundle_finds_its_tools_in_place(self) -> None:
        # Run 42567630080 (main, 2026-11-09, job 128997576493): the bundler downloaded
        # nsis_tauri_utils.dll itself, once, and the cross-build stopped on a 504. The pinned
        # files are in its tools directory before `cargo tauri build`, through fetch-pinned.sh
        # (scripts/lib/tauri-tools.sh); the candidate's second bundle (`cargo tauri bundle`, the
        # updater signature) runs in the same job and finds them there too.
        code = "\n".join(code_lines((ROOT / "scripts/build-windows-x64.sh").read_text(encoding="utf-8")))
        checked = code.index("for tool in ")
        sourced = code.index(". scripts/lib/tauri-tools.sh")
        placed = code.index("voltip_tauri_nsis_tools")
        built = code.index("cargo tauri build --ci --runner cargo-xwin")
        self.assertLess(checked, sourced, "unzip is checked before the tools are placed")
        self.assertLess(sourced, placed)
        self.assertLess(placed, built)
        # A statement of its own, as in build-linux-x64.sh: a failure stops the script.
        self.assertRegex(code, r"(?m)^\s*voltip_tauri_nsis_tools \|\| exit 1$")
        self.assertRegex(code, r"(?m)^for tool in [^\n]*\bunzip\b")
        leg = jobs(WORKFLOWS / "release-candidate.yml")["bundle-windows"]
        self.assertLess(leg.index("run: make windows-x64"), leg.index("cargo tauri bundle --ci --target"), "the second bundle comes after the script")


class GradleDownloads(unittest.TestCase):
    """Both Android builds get the pinned Gradle distribution and ten tries per repository
    (.github/scripts/prepare-gradle.sh) before scripts/build-android-rn.sh runs."""

    def test_regression_the_candidate_s_android_leg_retries_gradle_downloads_as_ci_does(self) -> None:
        # Run 42733161564 (the 0.3.1 candidate, 2026-11-10, job 129556020370): reading
        # androidx.window's POM from dl.google.com timed out, Gradle disabled the repository after
        # its three default tries and the leg failed. ci.yml's android job has had the pinned
        # distribution and eight tries since #241; the candidate's leg had neither.
        for name, job, script in (
            ("ci.yml", "android", "run: .github/scripts/prepare-gradle.sh apps/mobile-rn"),
            ("release-candidate.yml", "bundle-android", "run: .release-tooling/.github/scripts/prepare-gradle.sh apps/mobile-rn"),
        ):
            with self.subTest(workflow=name):
                body = "\n".join(code_lines(jobs(WORKFLOWS / name)[job]))
                self.assertIn(script, body)
                # After pnpm install (it reads Expo's template from node_modules), before the build.
                self.assertLess(body.index("run: pnpm install --frozen-lockfile"), body.index(script))
                self.assertLess(body.index(script), body.index("scripts/build-android-rn.sh --unsigned"))

    def test_regression_gradle_waits_out_a_repository_that_answers_429_for_minutes(self) -> None:
        # ci.yml runs 46085037772, 46357911258 and 46362311581, release-candidate.yml runs
        # 45853362138 and 45863119416 (2026-11-26..30, each on an AWS-hosted runner): every one of
        # the eight tries of the build's first request, the foojay settings plugin's marker, got a
        # transient answer, and Gradle gave up 268 s after it started with "Plugin [id: …] was not
        # found". Another runner resolved the same plugin in the same minutes.
        script = (ROOT / ".github/scripts/prepare-gradle.sh").read_text(encoding="utf-8")
        tries = int(re.search(r"^MAX_TENTATIVES=(\d+)$", script, re.M).group(1))
        first_ms = int(re.search(r"^INITIAL_BACKOFF_MS=(\d+)$", script, re.M).group(1))
        # Gradle sleeps after every try but the last, doubling each time.
        waited_s = first_ms * (2 ** (tries - 1) - 1) / 1000
        self.assertGreaterEqual(waited_s, 15 * 60)
        # The android job stops at 60 minutes and takes up to 21 when it passes.
        self.assertLess(waited_s, 25 * 60)

    def test_regression_maven_central_requests_go_to_googles_mirror(self) -> None:
        # ci.yml run 46392269076 (PR #283, 2026-11-30): Maven Central answered the foojay settings
        # plugin's marker with HTTP 429 for all ten tries, seventeen minutes, and the build failed;
        # the probe after it read "repo.maven.apache.org/maven2: HTTP 429" and "plugins.gradle.org/m2:
        # HTTP 200". Gradle moves on to the next repository after a 404 only, so waiting longer
        # does not help. Every Maven Central request of every build (settings, the included
        # @react-native/gradle-plugin build, projects) goes to Google's mirror of it instead.
        script = (ROOT / ".github/scripts/prepare-gradle.sh").read_text(encoding="utf-8")
        init = ROOT / ".github/scripts/gradle/maven-central-mirror.init.gradle.kts"
        self.assertTrue(init.is_file(), init)
        body = init.read_text(encoding="utf-8")
        # Both hooks, each with its own copy of the two addresses (Gradle isolates beforeProject).
        for hook in ("beforeSettings {", "gradle.lifecycle.beforeProject {"):
            self.assertEqual(body.count(hook), 1, hook)
        self.assertEqual(body.count('val central = "https://repo.maven.apache.org/maven2"'), 2)
        self.assertEqual(body.count('val mirror = "https://maven-central.storage-download.googleapis.com/maven2/"'), 2)
        for handlers in (
            "listOf(pluginManagement.repositories, dependencyResolutionManagement.repositories)",
            "listOf(buildscript.repositories, repositories)",
        ):
            self.assertIn(handlers, body)
        # Installed where Gradle reads init scripts by itself, for the wrapper's build and every
        # build it includes; the probe asks the mirror too.
        self.assertIn('cp "$here/gradle/maven-central-mirror.init.gradle.kts" "$home/init.d/"', script)
        self.assertIn("https://maven-central.storage-download.googleapis.com/maven2", script.split('if [[ "${1:-}" == "--probe" ]]; then', 1)[1])

    def test_regression_the_settings_classpath_never_goes_through_the_plugin_portal_to_maven_central(self) -> None:
        # ci.yml run 46606375791 (main, 2026-12-01, the merge of #272): "Could not resolve
        # com.google.code.gson:gson:2.8.9. Required by: settings file 'settings.gradle' > project
        # :gradle-plugin:settings-plugin … Could not get resource 'https://plugins.gradle.org/m2/…'
        # > Could not HEAD 'https://repo.maven.apache.org/maven2/…'. Received status code 429".
        # Expo's android/settings.gradle has a pluginManagement block without repositories, so the
        # jars its settings plugins need are resolved from Gradle's default, the plugin portal,
        # which redirects Maven Central's artifacts to repo.maven.apache.org: no repository named
        # Maven Central for the init script to point at the mirror. Every build's plugin
        # repositories now start with the mirror, then Google's Maven, then the portal (for the
        # markers that live only there, the foojay one).
        body = (ROOT / ".github/scripts/gradle/maven-central-mirror.init.gradle.kts").read_text(encoding="utf-8")
        settings = body.split("beforeSettings {", 1)[1].split("gradle.lifecycle.beforeProject {", 1)[0]
        for line in ("pluginManagement.repositories.maven {", "pluginManagement.repositories.google()", "pluginManagement.repositories.gradlePluginPortal()"):
            self.assertIn(line, settings)
        mirror = settings.index("pluginManagement.repositories.maven {")
        self.assertIn("setUrl(mirror)", settings[mirror:].split("}", 1)[0])
        google = settings.index("pluginManagement.repositories.google()")
        portal = settings.index("pluginManagement.repositories.gradlePluginPortal()")
        self.assertLess(mirror, google)
        self.assertLess(google, portal)

    def test_a_failed_android_build_asks_each_repository_once_for_the_plugin_marker(self) -> None:
        # Gradle's report names no host and no status (its plugin lookup reads a lenient view), so
        # a failed build asks the three repositories itself, and the log says which one refused.
        script = (ROOT / ".github/scripts/prepare-gradle.sh").read_text(encoding="utf-8")
        self.assertIn('if [[ "${1:-}" == "--probe" ]]; then', script)
        for repository in ("https://repo.maven.apache.org/maven2", "https://dl.google.com/dl/android/maven2", "https://plugins.gradle.org/m2"):
            self.assertIn(repository, script)
        for name, job, probe in (
            ("ci.yml", "android", ".github/scripts/prepare-gradle.sh --probe"),
            ("release-candidate.yml", "bundle-android", ".release-tooling/.github/scripts/prepare-gradle.sh --probe"),
        ):
            with self.subTest(workflow=name):
                body = "\n".join(code_lines(jobs(WORKFLOWS / name)[job]))
                # Only when the build fails, and the build's own exit code is what the step returns.
                self.assertIn(f'scripts/build-android-rn.sh --unsigned || {{ rc=$?; {probe}; exit "$rc"; }}', body)


class AptInstalls(unittest.TestCase):
    """2026-10-01: a slow apt mirror held the desktop smoke in its package step for 48 and 35
    minutes, twice in one day, and stalled the release candidates waiting for CI Success."""

    def test_regression_ci_and_the_candidate_install_packages_through_the_mirror_safe_script(self) -> None:
        # release.yml and install-scripts.yml too: the promotion of 0.0.45 and its installer check
        # sat on the Azure mirror until they timed out (2026-10-07).
        for name, script in (
            ("ci.yml", ".github/scripts/apt-install.sh"),
            ("release-candidate.yml", ".release-tooling/.github/scripts/apt-install.sh"),
            ("release.yml", ".release-tooling/.github/scripts/apt-install.sh"),
            ("install-scripts.yml", ".github/scripts/apt-install.sh"),
        ):
            with self.subTest(workflow=name):
                code = "\n".join(code_lines((WORKFLOWS / name).read_text(encoding="utf-8")))
                # A command, not the text install.sh prints and a step reads back.
                self.assertNotRegex(code, r"(?m)^\s*(sudo\s+)?apt-get\s+(update|install)")
                self.assertIn(script, code)
        body = (ROOT / ".github/scripts/apt-install.sh").read_text(encoding="utf-8")
        # Each download has a deadline and a later attempt leaves the Azure mirror; the install
        # from the downloaded files is never cut short.
        self.assertIn('sudo timeout "$deadline" apt-get "${opts[@]}" update', body)
        self.assertIn("--download-only", body)
        self.assertIn('sudo apt-get "${opts[@]}" install --yes --no-install-recommends "$@"', body)

    def test_regression_a_later_attempt_leaves_any_regional_mirror(self) -> None:
        # 2026-11-18: the desktop smoke of PR #260 fetched from us-east-2.ec2.archive.ubuntu.com,
        # which the rewrite (Azure's mirror only) left in place. All three attempts used the same
        # slow mirror and the job failed after 30 minutes: "apt-get could not download the
        # packages in three attempts" (run 44296737949).
        body = (ROOT / ".github/scripts/apt-install.sh").read_text(encoding="utf-8")
        programs = re.findall(r"sudo sed (-E )?-i '([^']+)' \"\$file\"", body)
        self.assertEqual(len(programs), 1, "one sed program rewrites the mirrors")
        extended, program = programs[0]
        sources = [
            "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1",
            "URIs: http://us-east-2.ec2.archive.ubuntu.com/ubuntu/",
            "deb http://eu-west-1.ec2.archive.ubuntu.com/ubuntu noble main",
            "https://archive.ubuntu.com/ubuntu/\tpriority:2",
            "URIs: http://security.ubuntu.com/ubuntu/",
            "URIs: http://ports.ubuntu.com/ubuntu-ports/",
        ]
        flags = ["-E"] if extended else []
        rewritten = subprocess.run(
            ["sed", *flags, program], input="\n".join(sources) + "\n", capture_output=True, text=True, check=True
        ).stdout.splitlines()
        self.assertEqual(
            rewritten,
            [
                "http://archive.ubuntu.com/ubuntu/\tpriority:1",
                "URIs: http://archive.ubuntu.com/ubuntu/",
                "deb http://archive.ubuntu.com/ubuntu noble main",
                # The main archive and the security and ports archives stay as they are.
                "https://archive.ubuntu.com/ubuntu/\tpriority:2",
                "URIs: http://security.ubuntu.com/ubuntu/",
                "URIs: http://ports.ubuntu.com/ubuntu-ports/",
            ],
        )


if __name__ == "__main__":
    unittest.main()
