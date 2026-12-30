<div align="center">

<img src="./apps/desktop/src-tauri/icons/128x128.png" alt="Voltip" width="96" />

# Voltip

### Press a key, speak, press it again: the text lands at your cursor.

[![CI](https://github.com/sunerpy/voltip/actions/workflows/ci.yml/badge.svg)](https://github.com/sunerpy/voltip/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sunerpy/voltip)](https://github.com/sunerpy/voltip/releases)
[![codecov](https://codecov.io/gh/sunerpy/voltip/branch/main/graph/badge.svg)](https://codecov.io/gh/sunerpy/voltip)
[![License](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](./LICENSE)

[Website](https://voltip.firlab.app) · [Try it online](https://voltip.firlab.app/guide/try) · [Video](#video) · [Features](#features) · [Install](#install) · [Quick start](#quick-start) · [Privacy](#privacy) · [Build from source](#build-from-source) · [Documentation](#documentation) · [Community](#community)

[**English**](./README.md) · [简体中文](./docs/readme/README.zh-CN.md)

</div>

---

Voltip is a dictation app for Windows, Linux, macOS and Android. On the computer, press a key to
start and again to stop: Voltip recognises the speech in the cloud or on your own machine,
optionally cleans the text up with an LLM, and pastes it into whatever app has the focus. It also
translates what you say, and its assistant answers questions or edits selected text for you.
The Android app works on its own, or as the computer's microphone and keyboard; an iOS app is
planned for a later release.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/site/public/screens/home-en-dark.webp">
  <img src="./docs/site/public/screens/home-en-light.webp" alt="Voltip Home shows Right Alt for dictation. Press once to start and again to finish. The selected microphone and dictionary appear above recent results, usage statistics and active services.">
</picture>

## Video

In this demo of Voltip 0.4.0, the speaker says “two” and then “three.” Voltip removes
filler words and keeps “three.”
This 80-second film also shows how to ask about selected text, edit by voice, translate,
dictate prompts in Claude Code and Codex, and preview all ten themes.
[Watch in Chinese](./docs/readme/README.zh-CN.md#视频)

The built-in Qwen3-ASR-1.7B model transcribed the speech. We configured GPT-OSS 120B on
Amazon Bedrock separately for polish, Q&A, edits and translation. Charges may apply.
Some scenes use custom prompts. We re-recorded the Voltip overlay for the coding demo
and kept earlier footage of both terminals in action. Shortcuts are illustrative.
Some waits have been shortened.

https://github.com/user-attachments/assets/6c26df8a-e136-42ab-bf9d-44e15b6a777f

## Features

- One key in any app: Right Alt on a new install, Right Option on a Mac (`Ctrl+Alt+Space` works
  too). Press to start and again to stop, or hold to talk; another key, a mouse side button or a
  shortcut of your own does as well. A floating pill shows the input strength, the live transcript
  and the result. See [Shortcuts and recording modes](https://voltip.firlab.app/dictation/shortcuts).
- Translation and assistant: with the dictation key held, Right Shift has what you say translated
  and inserts only the translation, and `/` (the space bar if that key is Right Ctrl) starts the
  assistant, whose answer shows in the pill (on Linux, `Ctrl+Alt+Y` and `Ctrl+Alt+Q`). Select text
  first and tell the assistant "make it more formal", and the rewrite replaces the selection; you can
  also ask about the text. Selected text is translated without speaking: the dictation key and the
  period (`Ctrl+Alt+U` on Linux) show the translation, and pressing them again puts it in. See
  [Three ways to speak](https://voltip.firlab.app/dictation/shortcuts#three-ways-to-speak).
- Recognition from a cloud provider or on-device. Cloud: OpenAI, Groq, xAI Grok, Mistral AI,
  SiliconFlow, Alibaba Cloud Model Studio, Volcengine Doubao Speech, Tencent Cloud, iFlytek, Baidu
  AI Cloud, StepFun, Zhipu GLM, Xiaomi MiMo, or any OpenAI-compatible endpoint; Model Studio, Doubao
  Speech, Tencent Cloud, iFlytek, Baidu and StepFun can also recognise while you speak. On-device:
  Qwen3-ASR 0.6B / 1.7B and Google's MedASR for English medical dictation through transcribe.cpp,
  SenseVoice and Paraformer through sherpa-onnx. Qwen3-ASR runs on the GPU when there is one (Vulkan
  on Windows and Linux, measured on NVIDIA cards; Metal on macOS) and on the CPU otherwise. MedASR
  downloads after you agree to Google's HAI-DEF terms of use, and is used for your own dictation
  only.
- Live preview while you speak (a streaming Zipformer model), and output as one block, sentence by
  sentence, or from the stream directly.
- Optional clean-up by an LLM (the built-in service until January 15, 2027, or one of your own:
  OpenAI, Groq, Google AI Studio, xAI Grok, Mistral AI, SiliconFlow, Alibaba Cloud Model Studio,
  DeepSeek, Kimi, Zhipu GLM, Volcengine Ark, Tencent Hunyuan, Xiaomi MiMo, OpenRouter, a local
  Ollama or any OpenAI-compatible endpoint), literal and regex replacement rules, and Simplified
  and Traditional Chinese normalisation.
- On desktop, enable one or more [dictionaries](https://voltip.firlab.app/recognition/dictionary)
  and put them in priority order. Choose where to save each suggestion.
- [Scenes](https://voltip.firlab.app/recognition/scenes) can switch dictionaries, polish style,
  output mode, language and extra instructions based on the app in focus when you start speaking.
- Long recordings: record the microphone, the sound your computer plays, or both mixed, for up to
  two hours in one take. A take is transcribed in segments while you speak, so the text is ready
  soon after you stop. In the history, an AI preset processes a long text in parts (Key
  points gives a summary, for example), and a take exports as SRT subtitles or as plain text.
- Phone as microphone and keyboard: pair an Android phone by QR code or a 6-digit code. Hold to
  talk on the phone (the audio goes end-to-end encrypted, compressed with Opus), or type or send
  the clipboard, and the text appears at the computer's cursor. The computer can keep pairing open
  for the next phone.
- The phone on its own: with no computer online, the phone recognises the speech itself, cleans
  the text up with the AI service chosen on the phone, and copies it. It has its own speech and AI
  providers, presets, dictionary, rules, scenes and history: every feature but the local models. A
  paired computer's history and settings sync to the phone to read, and what the phone recognised
  on its own goes to the computer as a copy.

## Install

### One line

Windows 10/11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.ps1 | iex
```

Linux (x86_64) and macOS (Apple silicon or Intel), in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh
```

The scripts pick the package for the computer, download it with the release's `SHA256SUMS`, and
install nothing unless the checksum matches:

- Windows: the per-user installer, run silently (no administrator prompt); Voltip starts when it
  is done.
- Linux: the `.deb` through `apt` where apt is (it asks for your password), otherwise the AppImage
  in `~/.local/bin` with an entry in the applications menu.
- macOS: the dmg for the Mac's processor, detected automatically (also from a Rosetta terminal);
  the app goes to `/Applications`, or `~/Applications` when that is not writable. Installed this
  way it opens without the Gatekeeper prompt.

Options go to `sh`, after the pipe: `curl -fsSL … | VOLTIP_VERSION=0.0.4 sh` installs a given
release instead of the latest, `VOLTIP_PACKAGE=appimage` takes the AppImage on a Debian-based
system, and `VOLTIP_INSTALL_DIR` moves the AppImage or the Mac app. In PowerShell, run
`$env:VOLTIP_VERSION = "0.0.4"` first. The commands read the scripts from `main`; to run the copy
a release shipped with, put its tag (for example `v0.0.4`) in place of `main`.

### Packages

Every [release](https://github.com/sunerpy/voltip/releases) carries the packages, `SHA256SUMS` and
build attestations:

| Platform | Package | Notes |
|---|---|---|
| Windows 10/11 x64 | `*_x64-setup.exe` (per-user installer), `*_x64-portable.zip` (unpack and run `voltip-desktop.exe`; keep the DLLs beside it) | Not code-signed yet: SmartScreen warns on the first start. |
| Linux x64 | `.deb`, `.AppImage` | Built on Ubuntu 22.04, needs glibc 2.34 or newer; the `.deb` depends on `libwebkit2gtk-4.1-0`, `libvulkan1` and a BLAS (`libblas3`, from 0.0.5), the AppImage needs FUSE 2 (`libfuse2`). X11 and Wayland. |
| Linux x64 server | `voltip-server-*-linux-x64.tar.gz` | The local speech service for a server without a desktop (below); `install.sh --server` installs it without root. |
| macOS 11+ (Apple silicon) | .dmg | M1 or newer |
| macOS 11+ (Intel) | .dmg | Intel Macs |
| Android 8.0+ (64-bit Arm) | `Voltip_*_android_arm64.apk` | Open it on the phone to install. The `.aab` is the package for Google Play. From 0.0.50 the app's screens use Android's own controls; it installs over 0.0.49 and earlier and keeps the pairing, settings and history. |

The Mac packages are `*_aarch64.dmg` (Apple silicon) and `*_x64.dmg` (Intel), signed with the
project's own self-signed certificate and not notarized. On a Mac, open the dmg and drag Voltip onto
Applications. The first start is blocked because the app is not notarized: on macOS 15 and later
open System Settings → Privacy & Security and click Open Anyway; on macOS 11 to 14 Control-click
Voltip in Applications and choose Open. From a terminal,
`xattr -dr com.apple.quarantine /Applications/Voltip.app` does the same. Updates install from inside
the app and keep the microphone and Accessibility permissions. The post-install keychain hand-over
in 0.0.15 and 0.0.16 did not work; 0.0.16 therefore asks once per keychain item when it installs the
first release with the pre-install fix. In-app updates between two fixed releases do not ask. Turn
Voltip off and on again under Accessibility and Microphone if dictation does not work.

Release packages come with a default recognition and clean-up service, so dictation works before
you configure anything. You can switch to another provider or to an on-device model at any time. The
built-in AI polish [closes on January 15, 2027](https://voltip.firlab.app/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027):
more people use Voltip than its shared quota can serve. Speech recognition is not affected and
stays free, with nothing to set up.

To check a download yourself, compare it with its line in `SHA256SUMS` (`sha256sum`, or
`shasum -a 256` on a Mac) and verify where it was built:

```bash
gh attestation verify Voltip_0.0.4_amd64.deb --repo sunerpy/voltip \
  --signer-workflow sunerpy/voltip/.github/workflows/release-candidate.yml
```

## Quick start

1. Start Voltip. The first start of a new install opens the setup guide: the permissions, the key,
   the speech model with an optional AI polish, and a test take. “Set up later” skips it, and the
   default recognition works as it is.
   Settings → General and appearance → Setup guide opens it again. A permission that is missing later
   (the microphone, and Accessibility on macOS) shows on the home page with a button to grant it.
2. Put the cursor in any text field, press Right Alt (Right Option on a Mac), speak, press it again.
   The home page shows the key. After an update, your shortcuts stay as they were, keys that were
   missing are added once, and holding the key to talk becomes a press to start and a press to
   stop; Settings → Speaking changes it back.
3. On a pure Wayland session there is no global hotkey. Bind compositor shortcuts to
   `voltip-desktop --toggle`, to `--translate-toggle` and `--ask-toggle` for translations and the
   assistant, and to `--translate-selection` to translate selected text.

<p align="center">
  <img src="./docs/readme/media/voltip-dictation-en.webp" width="720" alt="The speaker corrects “two issues” to “three.” Voltip removes “um” and “uh” and inserts “Testing still has three issues” in the message." />
</p>

From January 15, 2027 on, AI polish, translation and the assistant need an AI service of your own;
your text goes only to the service you choose. Groq is recommended: sign up with your GitHub
account and enter a free API key under Groq on the Polish and answer models page, in AI and models.
It takes about 3 minutes; see [Free AI polish with Groq](https://voltip.firlab.app/recognition/groq)
for the steps with screenshots.

For on-device recognition, open AI and models in the sidebar, choose This computer on the
Speech models page and download a model: Qwen3-ASR 0.6B (690 MB) is the recommended one,
SenseVoice-small (240 MB) the lightest. After that no audio leaves the machine.

The binary also has a headless command line, handy for scripts and servers:

```bash
voltip-desktop --list-models                      # the model library and what is installed
voltip-desktop --download-model qwen3-asr-0.6b    # resumable, sha256-verified
voltip-desktop --transcribe-file sample.wav --json
voltip-desktop --list-compute                     # CPU threads and the GPUs this build can use
```

Other programs on the computer, such as Paseo's dictation from a phone, can use Voltip's
recognition, dictionary and presets through an OpenAI-compatible `/v1/audio/transcriptions`:
switch on Settings → Connections → Local service in the app, or run `voltip-server` on a Linux
server without a desktop (`curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh -s -- --server`).
It listens on this computer only and every request carries a token; see
[Local service](https://voltip.firlab.app/recognition/service).

Recognition can also run on a Linux server of your own with an NVIDIA GPU: one command deploys vLLM
with Qwen3-ASR behind a gateway that checks access tokens and limits requests, with HTTPS for a
domain name, and Voltip uses it as the custom endpoint
(`curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/deploy/selfhost/install.sh | sudo sh -s -- --domain asr.example.com --install-deps`);
see [Self-hosted recognition](https://voltip.firlab.app/recognition/self-host).

## Privacy

Audio goes only to the recognition service you chose, or nowhere when you use an on-device model;
the engine pane and the home screen say which. Provider keys live in the operating system's
keychain (Windows Credential Manager, macOS Keychain, Secret Service on Linux) and are never shown
again after you save them. History stays on the computer and can be limited or turned off.

The phone and the computer pair with a Noise XX handshake and a safety code you compare on both
screens. They connect through a relay, which forwards their traffic end-to-end encrypted, so the
relay never sees audio or text; after a network drop they reconnect on their own.
[docs/threat-model.md](./docs/threat-model.md) lists what this protects against.

## Build from source

You need Rust (the version pinned in `rust-toolchain.toml`), Node 22 with pnpm 9, `cmake`, and on
Linux the Tauri system packages (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libasound2-dev`, the
full list is in `.github/workflows/ci.yml`).

```bash
pnpm install --frozen-lockfile
make desktop-dev      # run the desktop app with hot reload
make verify           # every check CI runs: formatting, lint, tests, coverage, licences
make help             # everything else

# Packages. Without a default service baked in (see below) the scripts stop unless told so:
VOLTIP_ALLOW_NO_BUILTIN_ENGINES=1 make linux-x64     # .deb, .rpm and .AppImage in dist/linux-x64
VOLTIP_ALLOW_NO_BUILTIN_ENGINES=1 make windows-x64   # installer and portable zip, cross-built from Linux
```

Both package scripts build the Vulkan backend. They download the pinned Vulkan SDK (and, for
Windows, the Khronos loader `vulkan-1.dll`) into `~/.cache/voltip-vulkan` and check their SHA-256.

A build from source has no default service: pick a provider or an on-device model in the app. To
bake your own defaults in, copy `.env.build.example` to `.env.build` and fill it in; the build
scripts read it, and `.github/README-secrets.md` explains each value.

Every package carries `THIRD-PARTY-NOTICES.txt`: the licences of the Rust crates, the web frontend
packages, the fonts and the native libraries (sherpa-onnx, ONNX Runtime, transcribe.cpp with the
ggml, miniz and Silero VAD code it carries, the Vulkan loader) it includes.
`scripts/release/third-party-notices.py` writes it; the package scripts need `cargo-about` for that
(`cargo install cargo-about --locked --features cli`).

## Documentation

The user guide is at [voltip.firlab.app](https://voltip.firlab.app), in English and
[Chinese](https://voltip.firlab.app/zh/); its pages live in [docs/site](./docs/site/README.md).

The design documents are in Chinese:

- [docs/architecture.md](./docs/architecture.md): the Rust core, the two Tauri shells and how they talk.
- [docs/dictation.md](./docs/dictation.md): the dictation pipeline, engines, models, hotkeys and injection.
- [docs/pairing.md](./docs/pairing.md), [docs/protocol.md](./docs/protocol.md) and [docs/threat-model.md](./docs/threat-model.md): pairing and the encrypted channel.
- [docs/frontend.md](./docs/frontend.md): the UI and its IPC contract.
- [docs/runbook.md](./docs/runbook.md): building, packaging, the relay and releases.
- [docs/feedback.md](./docs/feedback.md): what the in-app feedback sends, and the endpoint behind it.
- [docs/acceptance.md](./docs/acceptance.md): every feature mapped to its code and tests.

## Community

- Telegram: [the Voltip group](https://t.me/+gUetkPz35KgwNDg1)
- WeChat: the Voltip group and the Official Account FirLab. The group's code is valid for seven
  days and is replaced every week; if WeChat reports that it has expired, follow the Official
  Account or join the Telegram group.

| Telegram group | WeChat group | Official Account FirLab |
| :---: | :---: | :---: |
| <img src="./docs/site/public/community/telegram-group.png" width="180" alt="QR code of the Voltip Telegram group" /> | <img src="./docs/site/public/community/wechat-group.png" width="180" alt="QR code of the Voltip WeChat group" /> | <img src="./docs/site/public/community/wechat-official-account.jpg" width="180" alt="QR code of the WeChat Official Account FirLab" /> |

Report a problem or suggest a feature in [GitHub issues](https://github.com/sunerpy/voltip/issues),
or with Feedback at the bottom of the app's sidebar.

## Contributing

Issues and pull requests are welcome. [AGENTS.md](./AGENTS.md) has the layout and the rules the
code follows, [CONTRIBUTING.md](./CONTRIBUTING.md) the workflow; report security problems as
described in [SECURITY.md](./SECURITY.md).

## License

[GNU Affero General Public License v3.0 or later](./LICENSE) (AGPL-3.0-or-later). Versions 0.0.20
and earlier were released under the Apache License 2.0 and stay under it.
