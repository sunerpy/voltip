---
description: Install Voltip on Windows, macOS or Linux with one command or from a package, install the Android app, and check what you downloaded.
---

# Install

Release packages include a built-in speech recognition service, so dictation works as soon as Voltip is installed. You can switch to another provider or to a local model at any time. The built-in AI polish needs no key either and works [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027); after that, AI polish needs an AI service of your own, for example with [a free Groq key](/recognition/groq). The [setup guide](/guide/quick-start) at the first start leads you through the choices.

## One command

Windows 10 or 11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.ps1 | iex
```

Linux (x86_64) and macOS (Apple silicon or Intel), in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh
```

The script picks the package for the computer and downloads it together with the release's `SHA256SUMS`. Nothing is installed unless the checksum matches.

If a download fails, the script shows the address and the error it received. Check that this computer, or its proxy, can open the [releases page](https://github.com/sunerpy/voltip/releases).

- **Windows**: the per-user installer runs silently, without an administrator prompt, and starts Voltip when it is done.
- **Linux**: the `.deb` is installed through apt where apt is available, which asks for your password; otherwise the AppImage goes to `~/.local/bin` with an entry in the applications menu.
- **macOS**: the dmg for the Mac's processor is chosen automatically, also from a Rosetta terminal. The app goes to `/Applications`, or to `~/Applications` when that folder is not writable. Installed this way, it opens without the Gatekeeper prompt.

### Running the install command again on a Mac <StatusTag status="building" />

If the destination already contains Voltip, open it first. The script downloads a signed update and passes it to the running app. If that version lacks the update command, the script leaves it in place. Use **Check for updates** in Voltip first. For a test build with the same version number, see [Mac update commands](/reference/cli#installing-a-signed-update-on-a-mac).

### Options

Options are environment variables for `sh`, written after the pipe:

| Variable | Effect |
| --- | --- |
| `VOLTIP_VERSION=0.0.7` | Installs this release instead of the latest one |
| `VOLTIP_PACKAGE=appimage` | Installs the AppImage on a system that has apt |
| `VOLTIP_INSTALL_DIR=<folder>` | Puts the AppImage, the Mac app or `voltip-server` in another folder |

For example `curl -fsSL … | VOLTIP_VERSION=0.0.7 sh`. In PowerShell, run `$env:VOLTIP_VERSION = "0.0.7"` before the install command.

The commands read the install scripts from the `main` branch. To use the copy that shipped with a release, replace `main` with its tag, for example `v0.0.7`.

### The local service on a server

To install `voltip-server`, the [local service](/recognition/service) for a Linux x64 computer without a desktop, add `--server`:

```bash
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh -s -- --server
```

It is installed to `~/.local/share/voltip-server` without administrator rights, and the command is `~/.local/bin/voltip-server`. `--systemd-user` also writes a systemd user service, and `--enable` starts it.

## Packages

Every [release](https://github.com/sunerpy/voltip/releases) carries the packages, `SHA256SUMS` and build attestations.

| Platform | Package | Notes |
| --- | --- | --- |
| Windows 10 and 11, x64 | `*_x64-setup.exe`, a per-user installer; `*_x64-portable.zip`, which you unpack and run as `voltip-desktop.exe` with its DLLs beside it | Not code-signed yet, so SmartScreen warns on the first start |
| Linux, x64 | `.deb`, `.AppImage` | Built on Ubuntu 22.04 and needs glibc 2.34 or newer. The `.deb` depends on `libwebkit2gtk-4.1-0`, `libvulkan1` and `libblas3`; the AppImage needs FUSE 2 (`libfuse2`). Works on X11 and Wayland |
| Linux server, x64 | `voltip-server-*-linux-x64.tar.gz` | The [local service](/recognition/service) for a computer without a desktop. Built on Ubuntu 22.04, like the Linux packages; it carries its own runtime libraries, and `install.sh --server` names any system library that is missing |
| macOS 11 or later, Apple silicon | `*_aarch64.dmg` | M1 or newer |
| macOS 11 or later, Intel | `*_x64.dmg` | Intel Macs |
| Android 8.0 or later, 64-bit Arm | `Voltip_*_android_arm64.apk` | See [Android](#android) below and [the phone page](/phone/) |

### Windows

The installer is not code-signed yet. On the first start, SmartScreen may show "Windows protected your PC": choose **More info**, then **Run anyway**.

### macOS

The dmg packages are signed with the project's own certificate but are not notarized by Apple. Open the dmg and drag Voltip onto Applications. Because the app is not notarized, macOS blocks the first start:

- On macOS 15 and later, open System Settings → Privacy & Security and choose **Open Anyway**.
- On macOS 11 to 14, Control-click Voltip in Applications and choose **Open**.
- In a terminal, `xattr -dr com.apple.quarantine /Applications/Voltip.app` has the same effect.

Updates install from inside the app. Updating from version 0.0.6 or earlier asks for the permissions once more. Versions 0.0.15 and 0.0.16 attempted to hand over keychain entries after installation, but the updater had already removed the old app bundle, so that path did not work. The first release containing the fix can therefore still ask once when it is installed by 0.0.16. From the following in-app update—when both versions contain the fix—the new version saves and verifies its own keychain entries before installation, so no keychain prompt appears. Installing by hand from the dmg still asks once for each entry; **Allow** and **Always Allow** both work. If dictation does not work afterwards, turn Voltip off and on again under Accessibility and under Microphone in System Settings.

### Linux

- `.deb`: `sudo apt install ./Voltip_0.0.7_amd64.deb` installs it together with its dependencies.
- AppImage: make it executable with `chmod +x`, then run it. It needs `libfuse2`.
- On Wayland, pasting needs a helper tool, and the global shortcut is set up in the system settings. See [Platform notes](/reference/platforms#linux).

### Android

Download `Voltip_<version>_android_arm64.apk` on the phone and open it. Android asks whether the browser or the file manager may install apps; allow it for this installation. The app needs Android 8.0 or later and a 64-bit Arm processor.

A new version installs over the old one and keeps the pairing, because every release is signed with the same key. The `.aab` file in the release is the package for Google Play; phones install the `.apk`.

From 0.0.50 the Android app is the new version whose screens use Android's own controls (released on its own as Voltip RN from 0.0.46 to 0.0.49). Install it over Voltip 0.0.49 or earlier to update; the pairing, settings and history stay. A Voltip RN installed before is another app: its pairing, settings and history do not move to the new version, and once the new version works you can uninstall it.

#### Android 8.0 and 8.1 <StatusTag status="building" />

Some builds can close immediately after launch on these versions of Android. The upcoming update fixes the startup issue. Install it over your current version to keep your history and pairing.

## Check a download

Compare the file with its line in `SHA256SUMS` (`sha256sum`, or `shasum -a 256` on a Mac), and confirm that it was built by this repository's release workflow:

```bash
gh attestation verify Voltip_0.0.7_amd64.deb --repo sunerpy/voltip \
  --signer-workflow sunerpy/voltip/.github/workflows/release-candidate.yml
```

## Build from source

See [Developers](/developers#build-from-source). A build from source has no default service; choose a provider or a local model in the app.
