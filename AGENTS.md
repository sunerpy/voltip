# AGENTS.md

How to work in this repository, for coding agents and people alike. `CONTRIBUTING.md` points here.

## Layout

- `crates/` — the Rust workspace. `voltip-core` is the platform-free application core (commands in,
  events out, ports for everything native); the other crates are its adapters: audio, cloud and
  on-device recognition, clean-up, injection, the insert check's focus readers (`voltip-focus`),
  the pill window's stacking and transparency (`voltip-overlay`), the icon and the name the system
  knows an application by (`voltip-apps`), platform tables, protocol, crypto, identity, pairing,
  transport, relay, the device tickets official builds show the hosted relay and the built-in service
  (`voltip-access`), the network proxy every connection follows (`voltip-net`), what a service said
  when it refused a request (`voltip-reply`), the log kept on the user's device and sent along with
  feedback (`voltip-logs`), the local speech service's HTTP layer (`voltip-serve`),
  the Home Assistant client of the home take (`voltip-home`), the requests and digests of the AI
  polish prompt evaluation (`voltip-refine-eval`), and the Tauri bridge.
- `apps/desktop`, `apps/mobile` — the Tauri 2 shells (`src-tauri/`) and their React front ends.
- `apps/mobile-rn` — the phone app on React Native (Expo, `docs/mobile-rn.md`): its own Rust shell
  (`rust/`, UniFFI), shipped beside the Tauri phone app as `Voltip-RN_<version>_android_arm64.apk`.
- `apps/server` — `voltip-server`, the headless local speech service (`docs/dictation.md` §23.5): no
  webview and no audio stack, shipped as a Linux x64 tar.gz (`scripts/build-server-linux-x64.sh`).
- `packages/shared` (IPC contract, i18n, labels, mock backend), `packages/ui` (design system).
- `docs/` — `architecture.md` first. `dictation.md` is the pipeline's contract; the `§N` references
  in code comments point into it.
- `docs/site/` — the pages of voltip.firlab.app, English with Chinese under `zh/`; the site itself
  lives in `sunerpy/firlab` (`voltip/`). `docs/site/README.md` has the writing rules.

## Commands

```bash
pnpm install --frozen-lockfile   # once
make verify                      # every gate; writes verify-all.log bound to HEAD. Run before pushing.
make fmt | make lint | make test # the narrower loops
make desktop-dev                 # the desktop app with hot reload
make smoke-desktop               # the real app under Xvfb (Linux); make smoke-wayland for Wayland
make windows-x64 | make linux-x64 | make server-linux-x64 | make android-apk   # packages
make help                        # everything else
```

- The Rust gates build an explicit feature list (`scripts/lib/rust-features.sh`), never
  `--all-features`: the Vulkan backend needs the Vulkan SDK. `scripts/check-rust-features.sh` fails
  when a new feature is not in one of the lists. The Windows and Linux package scripts do build
  Vulkan; `scripts/lib/vulkan-sdk.sh` downloads the pinned SDK and loader for them.
- On Linux the desktop shell leaves through `_exit` (`src/exit.rs`, an NVIDIA driver teardown
  bug): flush anything you write to stdout or stderr yourself, and never rely on an exit handler.
- After changing a type that crosses the IPC bridge, regenerate the fixtures and commit them:
  `UPDATE_IPC_FIXTURES=1 cargo test -p voltip-tauri-bridge --test contract`.
- Coverage floors: Rust 90 % of lines (`make coverage-gate`), each web package and the React Native
  app 90 % (`make web-coverage-gate`; the RN app runs jest, the others vitest). Codecov receives the
  reports but does not gate.

## Architecture rules

- Native capability lives in Rust: hotkeys, audio, recognition, injection, windows, clipboard,
  secrets. The webview renders `UiState` and sends commands; it never touches the OS.
- Streams (level meters, progress) use `tauri::ipc::Channel`; discrete state changes are UI events
  on `voltip://event`.
- Logic goes into `voltip-core` behind a port and is tested there with the fakes
  (`voltip_core::dictation::fakes`); the shells only wire real implementations in.
- One wire contract: the Rust types and the zod schemas in `packages/shared/src/schema.ts` are
  checked against each other through `packages/shared/src/fixtures/ipc/`.
- Every user-visible string goes through the typed dictionaries in `packages/shared/src/i18n/`
  (`zh-CN.ts` defines the keys, and Traditional Chinese is translated from Simplified Chinese).
  For another language, add one dictionary with its metadata and run `pnpm locales:sync`
  (`docs/frontend.md` §7.1). Commit the generated files too. The UI never shows a feature as "coming soon":
  it works, or it is not there.
- A change a user can see updates the matching `docs/site` pages, in both languages, in the same
  pull request; a change to the interface's text or layout retakes the screenshots that show it
  (`docs/site/README.md`).
- A change a user can see in the interface also adds its item to the pending list of what's new
  (the first of `packages/shared/src/whats-new/manifests.ts`, the one marked
  `// x-release-please-version`) in the same pull request, with its title and sentence in every
  dictionary and, for a computer, its screenshots (`docs/dictation.md` §40). After a release, the
  next such change opens a new list above the released one and moves the marker to it
  (`docs/runbook.md` 发布); CI's `What's new against the base` fails a change to a released list.
- The mock backend (`@voltip/shared/mock`) and the dev-only pages load under `import.meta.env.DEV`
  only; `scripts/check-web-bundle.sh` fails a release bundle that contains them.
- Vendor and brand icons follow LobeHub Icons and its designs (user decision 2026-10-25): copy the
  paths of its static SVGs at a pinned commit into `packages/shared/src/provider-marks.ts`, with the
  MIT notice; never fetch them at run time. The brand colour tints the tile softly; no solid brand
  blocks.

## Secrets and hosts

- No real host name, token or key goes into the tree, the UI or a log line. A log line can reach us
  with a user's feedback (docs/feedback.md 「运行日志」): log codes, lengths and durations, never what
  was said or written, what a service answered, or the name of a device, a window or a file. Built-in endpoints are
  compile-time values (`option_env!`) from the git-ignored `.env.build` or from CI secrets
  (`.github/README-secrets.md`); docs and tests use placeholders such as `<asr-host>`.
- `.github/scripts/check-no-production-hosts.sh` scans the tree for the words listed in
  `VOLTIP_PRODUCTION_HOSTS`; `make verify` runs it with your `.env.build`.
- A client never carries a provider API key; the packaging scripts scan the binaries for one.
- Release builds never fall back to an insecure secret store (the in-memory store is debug-only).

## Tests

- A change to a built-in preset, a scene instruction or the shared polish prompt fails
  `voltip-refine-eval`'s record test until the prompt evaluation runs again: `make refine-eval`
  (Amazon Bedrock, by hand only, never in CI; docs/refine-eval.md). Commit its report and record with
  the change.
- Reproduce a bug with a test before you fix it (user decision 2026-11-10): write the test first
  (`regression_…` in Rust, `it("regression: …")` in TypeScript), run it, and see it fail the way
  the report says; only then change the code, and the same test passes. Name the evidence in the
  test's comment (the log line, the history record, the measured time). A bug that lives in the
  OS or the hardware is reproduced through the port's fake, made to answer what the real system
  answered, plus an `#[ignore]`d real test for CI's machines. (0.3.0 stopped every macOS take
  held with Right Option after 504 ms: the key-state check had real tests for F13 and a mouse
  button only, never for a modifier.)
- When a change keeps an existing test from passing, decide whether the test's rule still holds.
  If it does, the change is wrong. If the rule changed on purpose, update the test's inputs so its
  stated purpose is still checked, and say so in the pull request.
- Never weaken, skip or delete a test to get a green run.
- Tests that need a display, a real model or a GPU are `#[ignore]`d; the head of each such file says
  how to run it.
- Code that depends on the host OS must pass on Linux, Windows and macOS: CI runs all three.
- `docs/acceptance.md` maps each feature to its implementation and tests; `make acceptance` checks
  that every reference still exists.

### Tests on CI's machines

Most red runs on `main` came from tests that raced on a slower machine than the author's: the
coverage run on `main` and the Intel Mac. Locally and in PR CI the same tests passed. Three such
runs landed in a row on 2026-09-30, and one of them stalled a release for an hour. So:

- Wait for the state an assertion reads. When two threads or tasks produce events, do not wait for
  one event on the assumption that another has arrived before it. Check the current state before
  waiting for a status: an event may already have been folded by a helper. Under
  `#[tokio::test(start_paused = true)]` the clock stands still while a blocking thread runs (a live
  decode thread, a held fake), so a virtual timeout never ends such a wait.
- To show that something reacts promptly, time it from the event it reacts to and keep the bound
  the test had. A fake's own sleep can run late on a busy machine, and that says nothing about the
  code under test. Give the call a long timeout only so that a late helper thread cannot reach
  it; raising the bound itself weakens the test.
- A test stops what it started before it ends: it unmounts a React root it created itself, clears
  its intervals, and releases what a fake holds. Blocking fakes give up after `HOLD_LIMIT`
  (`voltip_core::dictation::fakes`). Dropping a tokio runtime waits for every blocking thread, so a
  failed assertion behind a held call would otherwise hang the job for its hour instead of failing.
- Before pushing a test that depends on timing or threads, run it a few hundred times with every
  core busy. To confirm a suspected race, delay the step in the fake and watch the test fail.
- The `macos` jobs do not run on pull requests. After a merge, check that `main`'s run is green on
  both Macs; a red `macos` job is fixed like any other, and until it is, `CI Success` on `main` is
  red and no release candidate passes its source gate.
- A CI job that runs twice its usual time is a hung test. The coverage gate runs the tests with
  cargo-nextest (`.config/nextest.toml`), which names a test as `SLOW` after 60 seconds and stops
  it as `TIMEOUT` after ten minutes; the Rust gates step stops at 35 minutes by itself (8–14
  minutes with a warm cache, up to 26 when everything compiles again). Cancel the run to learn
  sooner. Either way the gate logs still upload and name the hung test.
- Ubuntu packages in `ci.yml`, `release-candidate.yml` and `release.yml` go through
  `.github/scripts/apt-install.sh`, never a bare `apt-get`: each download attempt has a deadline,
  and a later attempt fetches from archive.ubuntu.com instead of the Azure mirror (2026-10-01: that
  mirror kept the desktop smoke in its package step for 48 and 35 minutes, twice in one day, and
  stalled two release candidates; 2026-10-07: it held the promotion of 0.0.45 until the job timed
  out).
- Keychain checks on macOS use the runner's login keychain. A keychain made with `security
  create-keychain` skips the partition check, so a test there cannot see the dialog a user gets
  when one build reads an item another build created (2026-09-30: every such check passed, and
  every update still asked). docs/runbook.md 发布 has the details.
- `scripts/windows-remote.sh gate` runs whatever was synced last. Run `sync` first, and check that
  the commit at the head of the gate's log is yours.

## Commits and releases

- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`). The type
  decides the release-please bump; `feat!:` or a `BREAKING CHANGE:` footer marks a breaking change.
- release-please owns the version (root `package.json`, read by `tauri.conf.json`; the Cargo crates
  stay at `0.0.0`), `CHANGELOG.md` and the tags. Do not bump versions by hand.
- Every change reaches `main` through a pull request, never a direct push: work on a branch, push
  it, open the pull request, and merge it with squash (`gh pr merge --squash`), release PRs
  included. One commit per pull request keeps the history of `main` short; the branch's
  intermediate commits (fixes for CI, formatting) stay out of it. The exception is a very large
  change or a refactor whose step-by-step history is worth keeping. The repository allows squash
  merges only, so for that merge the owner turns on rebase merging (Settings → General → Pull
  Requests) and merges with `--rebase`. (User decision 2026-09-29: sixteen commits pushed straight
  to `main` sat between 0.0.5 and 0.0.6.)
- Merging needs an up-to-date branch and two checks on its head (the `release-candidate` ruleset):
  `CI Success`, CI's verdict, and the `Release candidate` status, which `ci.yml`'s
  `candidate-status` writes for an ordinary pull request and `release-candidate.yml` for
  release-please's once the packages are built. The ruleset lets the owner bypass them, for an
  emergency push or a fork's pull request that cannot write the status, not as the way changes
  land. The `macos` jobs of `ci.yml` (Apple silicon and Intel) run on pushes to `main` and on
  demand (`gh workflow run ci.yml --ref <branch>` before merging a macOS change), not on pull
  requests. On `main`, `CI Success` waits for them, and the release candidate's source gate reads
  `CI Success` alone: every job of `ci.yml` but the Codecov upload is one of its needs
  (`scripts/release/test_release_workflows.py`), so a red Mac stops the next release. (v0.0.5
  shipped from a commit whose Intel leg had failed while `CI Success`, which did not wait for the
  Macs then, was green.)
- Releases build once: `release-candidate.yml` builds, signs and seals every package for the
  release PR head, and `release.yml` promotes those exact bytes after the squash merge, without
  compiling. `docs/runbook.md` (发布) has the recovery steps.
- Release notes are bilingual and complete (user decision 2026-10-29): Chinese first, then
  English, each language under its own heading and split by kind into subheadings (新功能 /
  Features, 问题修复 / Fixes, 外观 / Appearance, 改进 / Improvements, and 文档 / Documentation or
  其他 / Other when the release has them). Every change the release contains gets its own line,
  not only the headline ones: each user-visible change of every merged pull request, naming the
  platform it affects (电脑 / 手机, Desktop / Phone), in the reader's words and without internals.
  They go into the release PR's body right before it merges, because release-please builds the
  GitHub release, and with it the update dialog's notes in `latest.json`, from that body: keep
  its first `## [x.y.z](…)` line, put nothing but the notes between its `---` lines, and use no
  `<details>`. A push to `main` after the edit makes release-please rewrite the body, so write it
  again then. `CHANGELOG.md` stays release-please's list of commits. The owner reviews the notes
  before the release PR merges. Google Play's release notes keep Play's 500-character limit per
  language and cover the phone's changes.
