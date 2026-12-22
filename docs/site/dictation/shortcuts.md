---
description: The dictation shortcut, the three recording modes, starting with a single key or a mouse button, the overlay, cancelling with Esc, the shortcuts that copy the last result and learn from a selection, and what and how long a dictation records.
---

# Shortcuts and recording modes

Dictation starts with a global shortcut that works in any app: <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Space</kbd> by default. To change it, open **Settings → Shortcuts** and record a new key combination.

Which combinations can be registered depends on the operating system. Settings → Shortcuts shows whether the combination you chose is registered, and why not if another app holds it.

## Recording modes

Settings → Shortcuts offers three ways for the shortcut to control a recording:

| Mode | How it works |
| --- | --- |
| **Hold to talk** (default) | Hold the shortcut while you speak; releasing it ends the recording and starts recognition. |
| **Press to start, again to stop** | Press once to start and once more to stop. Releasing the keys does nothing. |
| **Hold or press** | Hold to talk as above; a short press instead locks the recording so you can speak hands-free, and the next press ends it. |

For the third mode, **Short-press threshold** sets how long a press may last and still count as short (300 ms by default). In every mode, **Keep recording after release** keeps the microphone open for up to five seconds after you stop, so the last word is not cut off. New installs start at 150 ms; 0 stops at once. Measured on a Linux computer with the local Paraformer model (20 Chinese and mixed Chinese-English sentences, three times each): stopping 0.1 seconds before the last word ended cut the last character off about 5% of the sentences, and stopping 0.2 seconds before, about 15%; at 150 ms none lost it. An earlier install keeps its setting, and you can change it to 150 ms here.

When you hold to talk and the release never reaches Voltip (for example because another program caught the key at that moment), Voltip notices within a second that the key is up and ends the recording as usual. This works on Windows, on a Mac and in an X11 session on Linux.

## A single key or mouse button

A single key can start dictation on its own, in addition to the shortcut: Right Ctrl, Right Alt, Right Shift, the right Windows, Command or Super key, the Fn key on a Mac, or the middle, back or forward mouse button. It follows the same recording mode as the shortcut.

- Pressing another key or clicking while you hold it cancels the recording that the press started, so shortcuts such as Right Ctrl + C keep working.
- On many European keyboard layouts Right Alt is AltGr, and Right Shift is used for capital letters; the setting warns when you choose one of these.
- On a Mac, set **When pressing the 🌐 key** to **Do Nothing** under System Settings → Keyboard before using Fn.
- On a Mac the single key needs the Accessibility permission, which Voltip already asks for to paste.
- A pure Wayland session does not allow it.

Windows sometimes stops Voltip from watching the single key, for example when the computer is very busy for a moment. Voltip notices and restores it without a restart, and it starts watching again after the computer wakes from sleep or is unlocked. **Settings → Shortcuts** shows when it last recovered. On a Mac, if the Accessibility permission is withdrawn, the setting says so and recovers once the permission is granted again; on Linux, Voltip reconnects when the connection to the X server is lost.

## The overlay

While you dictate, a small overlay shows what is happening. It sits at the bottom centre of the screen by default:

- **Recording**: the input level, the elapsed time, what is being recorded (Microphone, Computer audio or Mixed) and the [words recognised while you speak](#live-text-while-you-speak). A padlock appears when a recording is locked. After the first two minutes of a long recording, it also shows how many segments have been recognised.
- **Processing**: the step in progress — recognition, AI polish or insertion — with the time it has taken. For a long recording, recognition shows how many of its segments are done.
- **Done**: how many characters were inserted, or why the text stayed on the clipboard. When the text was not written, the window changed or recognition failed, the overlay keeps a [result card](/dictation/output#result-cards) with buttons to paste or copy the text.

If the overlay covers the text you are writing, move it: on Windows and Linux (X11), press anywhere on the overlay except its buttons and drag it to another place on any screen. Voltip remembers the place, also after a restart, and **Settings → Appearance → Overlay position** then reads **Custom**. To centre it again, choose **Top** or **Bottom** there; **Off** and **Restore defaults** also forget the place. On a Mac and on a pure Wayland session the overlay cannot be dragged; choose **Top** or **Bottom** instead. To have the notice go sooner after the text is inserted, shorten **Notice after inserting** under **Settings → Dictation**.

The overlay stays above other windows, including windows set to stay on top and programs in full screen. It comes back to the top whenever it appears or changes state, and on Windows and Mac it also stays on top while it shows, when another window comes to the front or is set to stay on top. The overlay never takes the keyboard focus, so the text still goes to the app you were using.

These can still cover the overlay:

- **Windows**: a game running in exclusive full screen, and system screens such as the Start menu or the notification centre.
- **Mac**: an app in full screen; the overlay does not appear in its full-screen space.
- **Linux**: the window manager decides the order of windows. A full-screen window in front stays above the overlay; some desktops, such as GNOME, do not move the overlay back to the top while it shows; on a pure Wayland session, the order is entirely up to the desktop.

### Live text while you speak

The words the overlay shows while you record come from the provider's real-time recognition or from the local model on this computer, and a tag names where they come from, such as **Preview · Doubao Speech**, **Preview · Built-in** or **Preview · Local model**. They are a preview only; the final text follows the [output mode](/dictation/output#output-modes).

Two notices can appear above the waveform while you record:

- **Live transcription stopped · the rest is added when you release**: with **While you speak** or **Type as you speak**, recognition while you speak stopped, for example because the connection dropped. When you release, Voltip completes the text by recognising the recording as a whole (with **Type as you speak**, only the part not typed yet); the home page says so too. With **Provider's live text** off, the built-in service or the realtime model still recognises the dictation: when that stops, the overlay shows this notice too, and the local model's words on the overlay stop changing; when only the local model's preview stops, the result is not affected and the overlay shows no notice. With **All at once** (except on a realtime model, where it runs as **While you speak**), a stopped preview does not change the result, and the overlay shows no notice.
- **Window changed · the rest is copied when you release**: with **Type as you speak**, another window came to the front, so the next sentences are not typed; they are copied when you release. See [Switching windows while it processes](/dictation/output#switching-windows-while-it-processes).

<ScreenFigure src="/screens/overlay-live-en-light.webp" dark="/screens/overlay-live-en-dark.webp" width="1376" height="178"
  alt="The overlay while recording: the top line shows the words being spoken, Pull this logic out into a helper, followed by the tag Preview · Built-in; the bottom line shows the waveform, the timer, Microphone, Cloud and Esc Cancel."
  caption="With the built-in service, the overlay's tag reads Preview · Built-in." />

**Live preview** on the Recognition tab of the **Speech models** page has two switches, both on by default:

- **Provider's live text**: shows the built-in service's preview and a realtime model's words. With it off, the overlay shows none of them, and the text you get stays the same: a realtime model still recognises while you speak, at the same speed; the built-in service sends no preview requests, and with **While you speak** or **Type as you speak** it still recognises each sentence once you finish it.
- **Local model preview**: when the provider gives no live text, or **Provider's live text** is off, the Live preview model on this computer shows the words; download it first (169 MB, see [Local recognition](/recognition/local)).

With both on, the provider's words are shown. The status line of **Live preview** names the source in use.

<ScreenFigure src="/screens/live-preview-en-light.webp" width="1440" height="900"
  alt="Live preview on the Recognition tab of the Speech models page: the status line reads In use · Built-in service, with the Provider's live text and Local model preview switches and the Live preview model's card below."
  caption="Live preview under Speech models → Recognition, with the built-in service." />

## Cancelling

Press <kbd>Esc</kbd> while recording or processing to cancel; the overlay shows the key in red for as long as it works. Nothing is inserted and nothing is saved in the history, except that with **Type as you speak** the sentences already typed stay where they are. Once the paste has begun, Esc no longer cancels: the dictation finishes, and the text is inserted and saved in the history as usual. Voltip listens for Esc only during a dictation, so it does not interfere with other apps the rest of the time.

On a pure Wayland session, bind a system shortcut to `voltip-desktop --cancel` instead.

## Copy the last result

Under **Settings → Shortcuts**, **Copy last result** takes a shortcut of its own, none by default. Pressing it puts the latest result on the clipboard without opening Voltip, and the overlay says **Copied the last result**. It must differ from the dictation, voice edit, Learn from selection and [smart home](/dictation/smart-home) shortcuts. The tray menu on Windows and macOS has the same command, see [Copy or paste a result again](/dictation/output#copy-or-paste-a-result-again).

## Learn from selection

Under **Settings → Shortcuts**, **Learn from selection** takes a shortcut of its own, none by default. After you correct a dictation in another app, leave the cursor in the change or select the corrected text, and press it: Voltip finds the dictation and notes the change for the dictionary's suggestions, and the overlay shows the change it noted. It must differ from the dictation, voice edit, Copy last result and [smart home](/dictation/smart-home) shortcuts. See [Learn from selection](/recognition/dictionary#learn-from-selection) for how to use it.

## Recording source

Choose what to record under **Settings → Recording source**. On pages other than the home page, you can also change the source from the microphone menu under the page title.

| Source | Records |
| --- | --- |
| **Microphone** (default) | The chosen microphone, or the system's default input. Choose the microphone from its name in the **Recognition and polish** card on the home page or under the page title, or under Settings → Recording source. |
| **Computer audio** | The sound your computer plays, such as a meeting, a call or a video, from the chosen output device or the system's default output. |
| **Mixed** | Both together. |

When mixing, Voltip removes the sound of the speakers from what the microphone records, so the computer's sound is not recorded twice. This is **Cancel speaker echo** under Settings → Recording source, on by default. At high speaker volume, headphones are still recommended. A voice edit always records the microphone.

Recording computer audio needs macOS 14.6 or later on a Mac, and a PulseAudio or PipeWire sound server on Linux; see [Platform notes](/reference/platforms). Where it is not available, the two options are dimmed and the reason is shown.

**“Ready to speak” sound**, on the same page, is **Off** by default and offers three options: **Off**, **On**, and **On (silent)**. When set to **On**, a short sound of about 0.1 seconds plays when the microphone starts recording, so you know you can speak. The sound is not transcribed: Voltip silences the short stretch of the recording while it plays, which silences anything said during it too, so start speaking after the sound. When set to **On (silent)**, Voltip keeps a silent output stream open for the duration of the recording without playing a tone or silencing any captured speech — useful for Bluetooth headsets whose firmware drops a receive-only microphone link after a few seconds. Both active modes apply only when the recording source is **Microphone**, since a recording of the computer's sound would contain the output stream. With Bluetooth headphones, either active mode may switch the system to its call mode.

### Switch the recording source on the home page

<StatusTag status="building" />

On the desktop home page, the **Recognition and polish** card will offer three options above the device name. Voltip saves your choice immediately and uses it for your next dictation. The options are disabled while Voltip records, processes a dictation or tests the microphone.

| Home page | Name in Settings | When to use it |
| --- | --- | --- |
| **Mic** | Microphone | Dictate an email |
| **System audio** | Computer audio | Record only the meeting or video playing on your computer |
| **Mic + system audio** | Mixed | Record your voice and the other participants in a meeting |

Recording only system audio requires no microphone or microphone permission. Click the output device name to open **Recording source** settings. When you use a microphone, click its name to switch devices or click **Test microphone** to check the input.

## Recording length

A recording stops by itself when it reaches **Longest recording** under Settings → Dictation: 1, 2, 5, 10 (the default) or 30 minutes, 1 hour or 2 hours.

A recording longer than 2 minutes is recognised in segments while you speak. Voltip cuts it where you pause, about every 20 to 30 seconds, and the overlay counts the segments; when you stop, only the last ones are left, so the text is ready soon after. A part that could not be recognised is marked in the text with its time, for example `[未识别 00:12:30–00:13:00]`.

- The built-in service polishes up to 2,000 characters of a long recording. Your own AI service can receive longer texts in full, subject to its limits. In the [history](/dictation/history#long-recordings) you can process it with an AI preset in parts.
- A text longer than 5,000 characters is not pasted. It stays on the clipboard.
- While a long recording runs, its audio is written to a file in Voltip's data folder. The file is deleted when the recording ends.

## Linux with Wayland

A pure Wayland session does not let apps register global shortcuts or watch single keys. Bind shortcuts in your desktop's keyboard settings to these commands instead:

| Command | Effect |
| --- | --- |
| `voltip-desktop --toggle` | Starts dictation, or stops it and inserts the text |
| `voltip-desktop --edit-toggle` | Starts or finishes a [voice edit](/dictation/voice-edit) |
| `voltip-desktop --cancel` | Cancels the current dictation |
| `voltip-desktop --copy-last` | Puts the latest result on the clipboard |
| `voltip-desktop --learn-selection` | [Learns from the selected text](/recognition/dictionary#learn-from-selection) |
| `voltip-desktop --home-toggle` | Starts a [smart home command](/dictation/smart-home), or ends it and sends it to Home Assistant <StatusTag status="building" /> |

When Voltip runs as an AppImage, use the AppImage's path instead of `voltip-desktop`; Settings → Shortcuts shows the exact command. In a session that runs X11 apps through XWayland, the shortcut works only while an X11 window has the focus, so a system shortcut is the reliable choice there as well.
