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

    def test_the_built_in_clean_up_is_left_out_wherever_its_settings_come_from(self) -> None:
        # docs/dictation.md §3.19: an .env.build filled in before still names it, and so may the
        # environment, with a file or without one.
        for name, file, env in (
            ("file", {**RECOGNITION, **REFINE}, None),
            ("environment", RECOGNITION, REFINE),
            ("no file", None, {**RECOGNITION, **REFINE}),
        ):
            with self.subTest(source=name):
                result = self.run_with(f"{LOAD}; {PRINT}", file, env)
                self.assertEqual(self.baked(result), sorted(RECOGNITION))
                self.assertIn("build-env: left out the built-in AI polish (VOLTIP_REFINE_*)", result.stdout)

    def test_nothing_is_said_when_there_is_nothing_to_leave_out(self) -> None:
        result = self.run_with(f"{LOAD}; {PRINT}", RECOGNITION)
        self.assertEqual(self.baked(result), sorted(RECOGNITION))
        self.assertNotIn("VOLTIP_REFINE", result.stdout)

    def test_a_self_built_app_may_keep_it(self) -> None:
        keep = {"VOLTIP_WITH_BUILTIN_REFINE": "1"}
        for name, file, env in (("environment", {**RECOGNITION, **REFINE}, keep), ("file", {**RECOGNITION, **REFINE, **keep}, None)):
            with self.subTest(source=name):
                result = self.run_with(f"{LOAD}; {PRINT}", file, env)
                self.assertEqual(self.baked(result), sorted({**RECOGNITION, **REFINE, **keep}))
                self.assertIn("build-env: kept the built-in AI polish", result.stdout)

    def test_a_package_needs_the_recognition_and_the_relay_and_no_clean_up(self) -> None:
        packaged = self.run_with(f"{LOAD}; {REQUIRE}", {**RECOGNITION, **REFINE})
        self.assertEqual(packaged.returncode, 0, packaged.stderr)
        for name in RECOGNITION:
            with self.subTest(missing=name):
                result = self.run_with(f"{LOAD}; {REQUIRE}", {k: v for k, v in RECOGNITION.items() if k != name})
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"{name} is empty", result.stderr)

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
