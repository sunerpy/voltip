"""scripts/lib/build-env.sh and require-builtin-engines.sh: what a local build bakes in, run through
bash with `set -euo pipefail` the way the packaging scripts and `make desktop-dev` source them."""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOAD = ". scripts/lib/build-env.sh && voltip_load_build_env"
REQUIRE = ". scripts/lib/require-builtin-engines.sh && voltip_require_builtin_engines"
RECOGNITION = {
    "VOLTIP_ASR_URL": "https://asr.example.test",
    "VOLTIP_ASR_TOKEN": "asr-token-value",
    "VOLTIP_ASR_MODEL": "asr-model",
    "VOLTIP_RELAY_URL": "wss://relay.example.test/ws",
}
REFINE = {
    "VOLTIP_REFINE_URL": "https://refine.example.test/v1",
    "VOLTIP_REFINE_MODEL": "refine-model",
    "VOLTIP_REFINE_API_KEY": "refine-token-value",
}
PRINT = "env | grep '^VOLTIP_' | grep -v '^VOLTIP_BUILD_ENV=' | cut -d= -f1 | sort | sed 's/^/baked: /'"


class BuildEnvironment(unittest.TestCase):
    def run_with(self, script: str, file: dict[str, str] | None, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
        """`script` from the repository root, with `file` as the .env.build and `env` exported."""
        clean = {k: v for k, v in os.environ.items() if not k.startswith("VOLTIP_")}
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "env.build"
            if file is not None:
                path.write_text("".join(f"{k}={v}\n" for k, v in file.items()), encoding="utf-8")
            return subprocess.run(
                ["bash", "-c", f"set -euo pipefail; {script}"], cwd=ROOT, capture_output=True, text=True, check=False,
                env={**clean, "VOLTIP_BUILD_ENV": str(path), **(env or {})},
            )

    def baked(self, result: subprocess.CompletedProcess) -> list[str]:
        self.assertEqual(result.returncode, 0, result.stderr)
        for value in REFINE.values():
            self.assertNotIn(value, result.stdout + result.stderr, "no value is printed")
        return [line.removeprefix("baked: ") for line in result.stdout.splitlines() if line.startswith("baked: ")]

    def test_the_built_in_clean_up_reaches_the_build_wherever_its_settings_come_from(self) -> None:
        # docs/dictation.md §3.19: the apps carry the built-in clean-up until it closes, so nothing
        # between the settings and the build leaves it out.
        for name, file, env in (
            ("file", {**RECOGNITION, **REFINE}, None),
            ("environment", RECOGNITION, REFINE),
            ("no file", None, {**RECOGNITION, **REFINE}),
        ):
            with self.subTest(source=name):
                result = self.run_with(f"{LOAD}; {PRINT}", file, env)
                self.assertEqual(self.baked(result), sorted({**RECOGNITION, **REFINE}))

    def test_a_value_of_the_environment_wins_over_the_file(self) -> None:
        own = {"VOLTIP_REFINE_MODEL": "another-model"}
        result = self.run_with(f'{LOAD}; echo "model: $VOLTIP_REFINE_MODEL"', {**RECOGNITION, **REFINE}, own)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("model: another-model", result.stdout)

    def test_a_package_needs_the_recognition_the_clean_up_and_the_relay(self) -> None:
        complete = {**RECOGNITION, **REFINE}
        packaged = self.run_with(f"{LOAD}; {REQUIRE}", complete)
        self.assertEqual(packaged.returncode, 0, packaged.stderr)
        for name in complete:
            with self.subTest(missing=name):
                result = self.run_with(f"{LOAD}; {REQUIRE}", {k: v for k, v in complete.items() if k != name})
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"{name} is empty", result.stderr)

    def test_an_app_without_the_built_in_engines_is_built_on_purpose_only(self) -> None:
        # A build of one's own may do without the clean-up, the way it does without every other one.
        result = self.run_with(f"{LOAD}; {REQUIRE}", RECOGNITION, {"VOLTIP_ALLOW_NO_BUILTIN_ENGINES": "1"})
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_every_local_build_loads_its_settings_through_the_script(self) -> None:
        # The rule holds for whatever sources the file: the packages, the smoke's app, the dev one.
        scripts = ("build-windows-x64.sh", "build-linux-x64.sh", "build-server-linux-x64.sh", "build-android-rn.sh", "build-android-debug.sh",
                   "smoke-desktop-linux.sh", "smoke-wayland-linux.sh")
        for script in scripts:
            with self.subTest(script=script):
                self.assertIn(LOAD, (ROOT / "scripts" / script).read_text(encoding="utf-8"))
        self.assertRegex((ROOT / "Makefile").read_text(encoding="utf-8"), r"(?m)^desktop-dev:.*\n\t" + re.escape(LOAD))
        # The Windows host gets two settings of its own, no file.
        remote = (ROOT / "scripts/windows-remote.sh").read_text(encoding="utf-8")
        self.assertEqual(set(re.findall(r"voltip_build_env_value (\w+)", remote)), {"VOLTIP_WINDOWS_SSH", "VOLTIP_WINDOWS_DIR"})


if __name__ == "__main__":
    unittest.main()
