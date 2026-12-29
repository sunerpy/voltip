---
description: The voltip-desktop command-line options, for controlling the running app and for recognising audio or video files and exporting subtitles without a window, and the options of voltip-server, the local service for computers without a desktop.
---

# Command line

The Voltip program, `voltip-desktop` (`voltip-desktop.exe` on Windows), accepts options for two purposes: controlling the Voltip that is already running, and recognising audio or video files without opening a window.

## Controlling the running app

These options are passed to the Voltip that is already running. Without a running Voltip, `--quit`, `--copy-last` and `--learn-selection` exit at once and the others start the program normally.

| Option | Effect |
| --- | --- |
| `--toggle` | Starts dictation, or stops it and inserts the text |
| `--translate-toggle` | Starts a dictation that is [translated](/dictation/shortcuts#three-ways-to-speak), or finishes it |
| `--translate-selection` | [Translates the selected text](/dictation/shortcuts#translate-selected-text) and shows the translation; run again while it is shown, it replaces the text |
| `--ask-toggle` | Starts the [assistant](/dictation/voice-edit) to ask a question or change the selected text, or ends the recording |
| `--edit-toggle` | Starts or finishes a [voice edit](/dictation/voice-edit#a-separate-voice-edit-shortcut), which only changes the selected text |
| `--cancel` | Cancels the current recording or result |
| `--start-hidden` | Hides the main window for this launch. Open Voltip again to restore it. For sign-in, see [Startup and closing](/guide/updates#startup-and-closing) |
| `--quit` | Quits the running Voltip, as **Quit Voltip** in the tray menu does |
| `--copy-last` | Puts the latest result on the clipboard, as **Copy Last Result** in the tray menu does |
| `--learn-selection` | [Learns from the text selected](/recognition/dictionary#learn-from-selection) in the app in front |
| `--home-toggle` | Starts a [smart home command](/dictation/smart-home), or ends it and sends it to Home Assistant <StatusTag status="building" /> |

On Linux with Wayland, bind system shortcuts to `--toggle`, `--translate-toggle`, `--translate-selection`, `--ask-toggle`, `--edit-toggle`, `--cancel`, `--copy-last`, `--learn-selection` and `--home-toggle`; see [Shortcuts and recording modes](/dictation/shortcuts#linux-with-wayland).

## Installing a signed update on a Mac <StatusTag status="building" />

Open the installed copy of Voltip. Finish any recording or file import. Download the update for your Mac and its matching `.sig` file into the same folder. Choose `_aarch64.app.tar.gz` for Apple silicon or `_x64.app.tar.gz` for Intel. Keep the original filenames.

Run the command from the installed app, replacing the sample path with the file you downloaded.

```bash
/Applications/Voltip.app/Contents/MacOS/voltip-desktop --install-update "$HOME/Downloads/Voltip_<version>_aarch64.app.tar.gz"
```

- `--install-update` requires a newer version.
- To test a different signed build of the current version, use `--install-candidate` instead. Both options refuse downgrades.

Voltip uses the same signature checks and keychain handover as an in-app update. The command prints `installed` once the app confirms installation. Voltip then restarts. If the command cannot confirm the result, check the app before retrying. If the installed version's `--help` does not list these options, use **Check for updates** in Voltip first. Copying over the app can trigger keychain prompts again.

## Without a window

These options print their result and exit. They open no window, tray icon, shortcut or microphone, so they work in scripts and on servers.

| Option | Output |
| --- | --- |
| `--list-devices` | The input devices, one per line: identifier, tab, name; the default one first |
| `--list-models` | The local models and whether each is installed |
| `--list-compute` | The processor threads, and each graphics card this build can use |
| `--download-model <id>` | Downloads a model, resuming an earlier attempt, and checks its hash. Progress goes to standard error. `medasr` downloads only after you agreed to its terms in the app (Speech models › This computer, see [Medical dictation](/recognition/local#medical-dictation)) |
| `--transcribe-file <file>` | Recognises an audio or video file with a local model and prints the text |

`--transcribe-file` accepts these further options:

| Option | Effect |
| --- | --- |
| `--model <id>` | The model to use. Default: the one selected in the app, or Qwen3-ASR 0.6B |
| `--json` | Prints `{ "text", "model", "latency_ms", "backend" }` instead of the text alone |
| `--srt <file.srt>` | Also writes the subtitles (SRT) to this file |
| `--device auto\|cpu\|gpu` | Where the model runs. Default: the app's setting |
| `--gpu <name>` | Which graphics card, as listed by `--list-compute` |
| `--threads <n>` | How many processor threads to use |

It reads the same formats as [Import audio or video](/dictation/history#import-audio-or-video): WAV, MP3, AAC, M4A, FLAC, Ogg (Vorbis, Opus), MP4, MOV, MKV and WebM; of a video file, its sound. A WAV file is recognised whole and should be 16 kHz mono; other sample rates are converted. Files in the other formats, and a WAV file with `--srt`, are recognised in segments of 3 to 15 seconds cut at pauses, and the text is joined in order; in the subtitles each segment keeps its time in the file, a long one split over several lines. The model identifiers are `qwen3-asr-0.6b`, `qwen3-asr-1.7b`, `sense-voice-small`, `paraformer-zh` and `medasr` ([Medical dictation](/recognition/local#medical-dictation), English only).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The model is not installed, the file could not be decoded, recognition failed, or the subtitles could not be written; the reason is on standard error |
| 2 | The input file could not be read |

## Example

```bash
voltip-desktop --download-model sense-voice-small
voltip-desktop --transcribe-file meeting-note.wav --model sense-voice-small --json
voltip-desktop --transcribe-file talk.mp4 --srt talk.srt
```

On Windows the program is built as a desktop app, so PowerShell does not show its output directly. Redirect it to a file instead: `voltip-desktop.exe --transcribe-file a.wav --json > out.json`.

## voltip-server

`voltip-server` runs the [local service](/recognition/service) on a computer without a desktop. It is built for Linux x64 and installed with `install.sh --server`. Without options it listens on `127.0.0.1:47840` until it receives Ctrl+C or `SIGTERM`.

| Option | Effect |
| --- | --- |
| `--listen <address:port>` | Where to listen. Default: `127.0.0.1:47840`. An address other computers can reach also needs `--allow-remote` |
| `--allow-remote` | Allows such an address. The connection is not encrypted |
| `--token-file <path>` | The access token's file, created the first time. Default: `~/.local/share/voltip/serve/token` |
| `--scene <scene>` | The scene of every `voltip` request: a built-in one (`coding`, `office`, `chat`, `legal`, `medical`, `finance`, `academic`) or a scene's name |
| `--app <app id>` | Instead of `--scene`: the scene that lists this app, as if it were the app in front |
| `--preset <preset>` | The preset for AI polish: a built-in one (`proofread`, `prompt`, `notes`, `formal`; `chat`, `translate` and `punctuation` work too, and `intent` means `notes`) or a preset's name |
| `--refine on\|off` | AI polish for every `voltip` request. Default: the settings, or the scene's |
| `--language <code>` | The recognition language of every request (`zh`, `en`, …; `auto` leaves it to the model) |
| `--script simplified\|traditional\|as_is` | The Chinese script |
| `--asr <provider>`, `--llm <provider>` | Another recognition or AI polish provider, for example `groq` or `aliyun`. `local` is for recognition only; `builtin` polishes until [January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027) |
| `--local-model <id>`, `--device`, `--gpu`, `--threads` | Recognition with a local model, as with `--transcribe-file`, except `medasr`: its terms do not allow serving it to other programs |
| `--max-minutes <1–120>` | The longest audio of one request. Default: 120 |
| `--concurrency <1–8>` | Requests processed at a time. Default: 2 |
| `--no-preload` | Does not load the local model at start; the first request waits for it |

These options print their result and exit:

| Option | Output |
| --- | --- |
| `--check` | The services, the network proxy, the default processing, the limits and any warnings |
| `--print-token` | The access token, created the first time |
| `--list-models`, `--download-model <id>`, `--list-compute` | The same as for `voltip-desktop`, without MedASR: its terms do not allow serving it to other programs |

| Code | Meaning |
| --- | --- |
| 0 | The service stopped normally, or `--check` found that recognition can run |
| 1 | The service could not start, or recognition is not available |
| 2 | Options that do not go together, or an unknown option |

Without a system keychain, provider keys can come from the environment, which wins over the keychain: `VOLTIP_KEY_OPENAI`, `VOLTIP_KEY_GROQ`, `VOLTIP_KEY_SILICONFLOW`, `VOLTIP_KEY_ALIYUN`, `VOLTIP_KEY_DEEPSEEK`, `VOLTIP_KEY_CUSTOM_ASR`, `VOLTIP_KEY_CUSTOM_LLM`. See [Local service](/recognition/service#on-a-server-without-a-desktop).

`voltip-server` connects through the [network proxy](/recognition/cloud#network-proxy) set in the app, and applies a change when the settings change; the proxy's password is read from the keychain once, at start. Following the system, it reads the `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` environment variables, which on a server without a keychain can also carry the user name and password: `HTTPS_PROXY=http://<user>:<password>@<host>:<port>`. `--download-model` uses the same proxy.
