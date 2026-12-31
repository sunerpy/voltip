---
description: The dictation keys, the three ways to speak (talk, translate, assistant), translating selected text, the recording modes, the overlay and its style, cancelling with Esc, the shortcuts that copy the last result and learn from a selection, and what and how long a dictation records.
---

# Shortcuts and recording modes

Dictation starts with a key that works in any app. By default this is a single key: <kbd>Right Alt</kbd> on Windows and Linux (X11), <kbd>Right Option</kbd> on a Mac. Press it once to start and once more to stop. Where the keyboard layout uses Right Alt as AltGr, the key is <kbd>Right Ctrl</kbd>. The shortcut <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Space</kbd> works as well. On a Mac, the same keys (<kbd>Control</kbd> <kbd>Option</kbd> <kbd>Space</kbd>) are also the system's shortcut for the next input source; if it is turned on, use the single key or choose another shortcut.

After an update from an earlier version, Voltip adds the keys that are missing, the same ones as on a new installation: the single key if you had none, and the keys for Translate, **Translate selection** and the assistant (except in a pure Wayland session). If you already dictate with <kbd>Right Shift</kbd>, the second key for Translate is <kbd>Left Shift</kbd>. Your existing shortcuts stay as they were. Earlier versions recorded while you held the key; after the update you press once to start and once more to stop. To hold the key again, change the [recording mode](#recording-modes); if you had chosen **Hold or press**, it stays. The **New keys** notice on the home page lists the keys, and its **Change keys** button opens the settings. All this happens only once: keys and a recording mode you change later are left alone.

To change the keys, open **Settings → Speaking → Keys**. The page shows whether the key you chose works, and why not if another app holds it. On a pure Wayland session, [bind system shortcuts](#linux-with-wayland) instead.

## Three ways to speak

| | What you get | Keys on a new installation |
| --- | --- | --- |
| **Talk** | What you said is inserted where the cursor is. | The dictation key |
| **Translate** | What you said is translated, and only the translation is inserted. | Hold the dictation key and press <kbd>Right Shift</kbd> |
| **Assistant** | Your question is answered, or the text you selected is changed. | Hold the dictation key and press <kbd>/</kbd> |

In the default recording mode, holding <kbd>Right Alt</kbd> (<kbd>Right Option</kbd> on Mac) leaves the microphone, recognition and overlay off while you choose an action. Release the key on its own to dictate, or press the second key for a spoken translation or the assistant. **Start speaking after you release the key or press the second key.** Voltip won't record anything said earlier. Press the dictation key again to finish.

With other dictation keys or either of the hold modes, recording begins on key down. The recording includes anything you say before the second key. The overlay appears when you release the key, press the second key or keep holding for a moment. Once a recording is longer than 2 minutes, or **Type as you speak** has already typed a sentence, it can no longer be changed, and the overlay says so. On Linux (X11) a second key is not available: <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Y</kbd> translates and <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Q</kbd> starts the assistant.

If the dictation key is Right Ctrl or Right Shift, the second key for the assistant is <kbd>Space</kbd> by default. Switching from one dictation key to another changes it as well, unless you have chosen a second key of your own. <kbd>/</kbd> is the key to the left of Right Shift on a US keyboard. On another layout, a Mac uses the key in that place, and Windows the key that the layout gives this function, for example <kbd>#</kbd> on a German keyboard; if it is out of reach, choose another second key.

Open **Settings → Speaking** and choose **Jump to section → Translate** to see both sets of keys and whether they work. **See example** shows what each action does without recording audio or sending text.

- **By voice** translates what you say. When you stop recording, the translation goes to the cursor or to the clipboard if you chose **Copy to clipboard only**.
- **Selected text** uses the words you selected. Press once to preview the translation in the overlay. The original stays in place. Keep the same text selected and press again while the preview is visible to replace it.

<ScreenFigure src="/screens/translation-keys-en-light.webp" width="1440" height="900"
  alt="By voice and Selected text in Speaking settings, each with its own keys and Change button, above the shared target language."
  caption="Each row shows the full combination. Both actions can have keys at the same time." />

Choose **Change** beside the action to set its **Second key** or **Record** a separate shortcut. Recording the dictation key with an available second key, such as Right Alt + <kbd>.</kbd>, sets the second key. Both ways can stay active. **Clear** removes only the separate shortcut. To remove the second key, choose **Off** in its list.

- **Translate** uses the language you choose under **Translate** on the home page. During recording, you can also click the language in the overlay. **Manage languages…** opens the list, which holds up to eight. If the translation fails, Voltip leaves the input field untouched. You can still read the recognised text on a [result card](/dictation/output#result-cards) and in the history.
- **The assistant** has two uses. Ask a question, on its own or about text you selected first ("What does this error mean?"): the answer stays in the overlay with **Paste** and **Copy** until you close it. Voice edit: select text, then say how to change it ("Make this shorter"), and the new text replaces the selection. See [Assistant](/dictation/voice-edit).
- **Translate and the assistant both need an AI service**, even with **AI polish** off. The built-in one works [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027); you can set up your own at any time, see [Services](/recognition/polish#services). Without one, the microphone stays closed, and the overlay offers **Set up**.

A soft glow around the microphone button on the home page means it is idle. The microphone stays off. Click the button to record and click it again to finish. During recording, the button fills with colour and two fine rings follow the audio level. The recording time and source appear beside it, along with the words as they are recognised when live preview is on. Select **Finish** to end the recording or **Cancel** to discard it.

On the home page, **Talk**, **Translate** and **Assistant** show their current keys below the microphone. Click a shortcut to open its settings. Under **Translate**, you can change the target language and see the separate keys for **By voice** and **Selected text**. **Assistant** lists **Ask** and **Voice edit**. For [a separate voice edit shortcut](/dictation/voice-edit#a-separate-voice-edit-shortcut), expand **Voice edit** under **Settings → Speaking → Assistant**. **Use the recommended keys** sets the keys and recording mode of a new installation.

## Translate selected text

Select some text and press a shortcut to see it translated, without speaking:

1. Select text in any app.
2. Hold the dictation key and press the period key (<kbd>.</kbd>). The translation appears in the overlay, and the text stays as it is.
3. To put the translation in its place, press the same keys again or click **Replace original**. Select **Copy** to copy the translation. The overlay briefly confirms the copy and closes. If copying fails, it stays open so you can try again. Select × to close it without copying.

If the dictation key is Right Ctrl, the second key is <kbd>Left Shift</kbd> by default; if it is Right Shift, <kbd>Right Ctrl</kbd>. On Linux (X11) the shortcut is <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>U</kbd>. You can change all of these keys.

- **The language** is the one chosen under **Translate** on the home page, as for what you say. Text that is in that language already is translated into the next language of your list. With the default settings Chinese becomes English, and English becomes Chinese. Choose **Manage languages** beside **Target language** in **Settings → Speaking** to add, reorder or remove languages.
- In the default recording mode, hold Right Alt or Right Option for as long as you need before pressing the period key. The microphone stays off. With other dictation keys or recording modes, press the second key within 1.5 seconds of the start of recording. After that, dictation continues.
- **It needs an AI service**, like a spoken translation. The built-in service translates up to 2,000 characters at a time; a service of your own has no such limit, only that of its model. A translation that is too long to be shown in full cannot replace the text.
- **If you switch windows** while it works, the translation is only copied to the clipboard and never written into another window.
- **Not in terminals.** Voltip reads the selection by copying it and then restores the clipboard; where it cannot read the selection is the same as for the [assistant](/dictation/voice-edit#where-it-does-not-work).

The translation is kept in the [history](/dictation/history), listed under **Translation** together with the spoken ones.

## Recording modes

**Settings → Speaking → Keys** offers three ways for the keys to control a recording:

| Mode | How it works |
| --- | --- |
| **Press to start, again to stop** (default) | Dictation starts when you release Right Alt or Right Option on its own. Other dictation keys start it on press. Press again to stop. |
| **Hold to talk** | Hold the key while you speak; releasing it ends the recording and starts recognition. |
| **Hold or press** | Hold to talk as above; a short press instead locks the recording so you can speak hands-free, and the next press ends it. |

The dictation key is all you need to stop. However a recording started, with a second key, a shortcut or a button in Voltip, and whether it is for Talk, Translate or the assistant, one press of the dictation key ends it; you never repeat the combination you started it with. Voltip inserts the text once you let go of the key. In Hold to talk, a key you are holding ends its recording when you release it.

Expand **More shortcuts and timing** for two timing controls. For the third mode, **Short-press threshold** sets how long a press may last and still count as short (300 ms by default). In every mode, **Keep recording after stopping** keeps the microphone open for up to five seconds after you stop, so the last word is not cut off. New installs start at 150 ms; 0 stops at once. Measured on a Linux computer with the local Paraformer model (20 Chinese and mixed Chinese-English sentences, three times each): stopping 0.1 seconds before the last word ended cut the last character off about 5% of the sentences, and stopping 0.2 seconds before, about 15%; at 150 ms none lost it. An earlier install keeps its setting, and you can change it to 150 ms here.

When you hold to talk and the release never reaches Voltip (for example because another program caught the key at that moment), Voltip notices within a second that the key is up and ends the recording as usual. This works on Windows, on a Mac and in an X11 session on Linux.

## A single key or mouse button

**Single-key trigger** lets a single key start dictation on its own, in addition to the shortcut: Right Ctrl, Right Alt, Right Shift, the right Windows, Command or Super key, the Fn key on a Mac, or the middle, back or forward mouse button. It follows the same recording mode as the shortcut.

- Pressing another key or clicking while you hold it ends the wait or silently discards the recording that the press started, so shortcuts such as Right Ctrl + C keep working. If you have been speaking for a while, the overlay says that the recording was cancelled. The second keys for Translate, **Translate selection** and the assistant are the exception.
- On Windows, pressing <kbd>Right Alt</kbd> alone to dictate while Voltip is in front leaves the system menu closed and other Alt shortcuts unchanged. With [live preview](#live-text-while-you-speak) on and the overlay set to show text, you see the same live text on the home page and in the overlay as when you click the microphone.
- The single key also works when you control a Windows computer through remote desktop software.
- On many European keyboard layouts Right Alt is AltGr, and Right Shift is used for capital letters; the setting warns when you choose one of these.
- On a Mac, set **When pressing the 🌐 key** to **Do Nothing** under System Settings → Keyboard before using Fn.
- On a Mac the single key needs the Accessibility permission, which Voltip already asks for to paste.
- A pure Wayland session does not allow it.

Windows sometimes stops Voltip from watching the single key, for example when the computer is very busy for a moment. Voltip notices and restores it without a restart, and it starts watching again after the computer wakes from sleep or is unlocked. **Settings → Speaking → Keys** shows when it last recovered. On a Mac, if the Accessibility permission is withdrawn, the setting says so and recovers once the permission is granted again; on Linux, Voltip reconnects when the connection to the X server is lost.

## The overlay

While you dictate, a small overlay shows what is happening. It sits at the bottom centre of the screen by default:

- **Recording**: the waveform follows the loudness of what is recorded, with the **Cancel** and **Stop recording** buttons beside it. The text box next to it shows where the text goes (**Into** the app, or **To the clipboard**), what is being recorded, the service and the elapsed time, and under them the [words recognised while you speak](#live-text-while-you-speak). A padlock appears when a recording is locked. After the first two minutes of a long recording, it also shows how many segments have been recognised.
- **Processing**: the step in progress — recognition, then AI polish or translation — with the time it has taken. For a long recording, recognition shows how many of its segments are done. With the live preview on, the recognised text takes the preview's place in the text box once recognition is done.
- **Done**: once the text is inserted, the overlay closes at once by default. With **Keep notice after inserting** on, under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**, it stays 0.3 to 2 seconds more (1 second when you turn it on) and shows how many characters were inserted; when words showed while you spoke, the text that was inserted stays in the text box until the overlay goes. When the text stayed on the clipboard, the overlay still says why. When the text was not inserted, the window changed or recognition failed, the overlay keeps a [result card](/dictation/output#result-cards) with buttons to paste or copy the text.

If the overlay covers the text you are writing, move it: on Windows and Linux (X11), press anywhere on the overlay except its buttons and drag it to another place on any screen. Voltip remembers the place, also after a restart, and **Position** under **Settings → General and appearance → Overlay** then reads **Custom**. To centre it again, choose **Top** or **Bottom** there; **Off** and **Restore appearance defaults** also forget the place. With **Off**, only the assistant's answers, the translation of selected text and the reason why the assistant or a translation failed still appear. On a Mac and on a pure Wayland session the overlay cannot be dragged; choose **Top** or **Bottom** instead. The overlay closes as soon as the text is inserted. To see it a moment longer, turn on **Keep notice after inserting** under **Settings → Speaking → Inserting text → Clipboard, insert check and notices** and set **Keep for** to 0.3 to 2 seconds. Result cards and failures keep their own time. A dictation that was not polished closes the same way; **Recent** on the home page and the history say why.

The overlay stays above other windows, including windows set to stay on top and programs in full screen. It comes back to the top whenever it appears or changes state, and on Windows and Mac it also stays on top while it shows, when another window comes to the front or is set to stay on top. The overlay never takes the keyboard focus, so the text still goes to the app you were using.

These can still cover the overlay:

- **Windows**: a game running in exclusive full screen, and system screens such as the Start menu or the notification centre.
- **Mac**: an app in full screen; the overlay does not appear in its full-screen space.
- **Linux**: the window manager decides the order of windows. A full-screen window in front stays above the overlay; some desktops, such as GNOME, do not move the overlay back to the top while it shows; on a pure Wayland session, the order is entirely up to the desktop.

### Overlay style

**Settings → General and appearance → Overlay** changes how the overlay looks. The preview at the top of the section shows your choice on a light and a dark background.

- **Style**: **Separate** (the default) keeps the waveform in a capsule and the text in a box next to it; **One panel** shows both together; **Waveform only** leaves out the recognised text.
- **Waveform**: 14 shapes, all of which follow the loudness of the recording. Seven take the colour you choose, among them the default **Voice tint**, whose colour changes with the volume; the other seven, such as **Aurora** and **Prism**, have colours of their own. Point at one to see it move.
- **Colour**: **Same as the mode** gives Talk, Translate and the assistant a colour each, from the theme; voice edit has the assistant's. In the default theme they are blue, purple and green. You can also choose one colour for all three, including a **Custom colour**.
- **Light or dark**: like the theme, always light, always dark, or **Ink**, a near-black surface that looks the same in every theme.
- **Size** and **Text**: three sizes, and the text **In full**, on **One line** or not at all (**None**).

### Live text while you speak

The words the overlay shows while you record come from the provider's real-time recognition or from the local model on this computer, and the overlay says where they come from: a service that both recognises and previews is named once, as in **Mic · Built-in · Preview**; another source of the preview is named beside it, as in **Mic · Built-in · Preview: This computer**. With the **All at once** output mode they are a preview only, shown in grey. The final text follows the [output mode](/dictation/output#output-modes): once the speech is recognised, the overlay shows the recognised text, marked **Recognised text**, and when it is inserted, the inserted text, marked **Final text**.

Two notices can appear above the waveform while you record:

- **Live transcription stopped · the rest is added when the recording ends**: with **While you speak** or **Type as you speak**, recognition while you speak stopped, for example because the connection dropped. When the recording ends, Voltip completes the text by recognising the recording as a whole (with **Type as you speak**, only the part not typed yet); the home page says so too. With **Provider's live text** off, the built-in service or the realtime model still recognises the dictation: when that stops, the overlay shows this notice too, and the local model's words on the overlay stop changing; when only the local model's preview stops, the result is not affected and the overlay shows no notice. With **All at once** (except on a realtime model, where it runs as **While you speak**), a stopped preview does not change the result, and the overlay shows no notice.
- **Window changed · the rest will be copied**: with **Type as you speak**, another window came to the front, so the next sentences are not typed; they are copied when the recording ends. See [Switching windows while it processes](/dictation/output#switching-windows-while-it-processes).

<ScreenFigure src="/screens/overlay-live-en-light.webp" dark="/screens/overlay-live-en-dark.webp" width="1376" height="328"
  alt="The overlay while recording: the first line of the text box shows Mic · Built-in · Preview and the timer, with the words being spoken, Pull this logic out into a helper, under it; the capsule has the waveform and two buttons."
  caption="With the built-in service, the overlay reads Mic · Built-in · Preview." />

Expand **Live preview** under **Settings → Speaking → Language and text** to see two switches. Both are on by default.

- **Provider's live text**: shows the built-in service's preview and a realtime model's words. With it off, the overlay shows none of them, and the text you get stays the same: a realtime model still recognises while you speak, at the same speed; the built-in service sends no preview requests, and with **While you speak** or **Type as you speak** it still recognises each sentence once you finish it.
- **Local model preview**: when the provider gives no live text, or **Provider's live text** is off, the Live preview model on this computer shows the words; download it first (169 MB, see [Local recognition](/recognition/local)).

With both on, the provider's words are shown. The status line of **Live preview** names the source in use.

<ScreenFigure src="/screens/live-preview-en-light.webp" width="1440" height="900"
  alt="Live preview is expanded under Settings → Speaking. The built-in service is in use. Both Provider's live text and Local model preview are on. The model card below has a Download button."
  caption="Live preview under Settings › Speaking › Language and text, with the built-in service." />

## Cancelling

Press <kbd>Esc</kbd> while recording or processing to cancel; the **Cancel** button in the overlay does the same. Nothing is inserted and nothing is saved in the history, except that with **Type as you speak** the sentences already typed stay where they are. Once the paste has begun, Esc no longer cancels: the dictation finishes, and the text is inserted and saved in the history as usual. Voltip listens for Esc only during a dictation, so it does not interfere with other apps the rest of the time.

On a pure Wayland session, bind a system shortcut to `voltip-desktop --cancel` instead.

## Copy the last result

To check the text first, press <kbd>Tab</kbd> on the home page until the text of the entry under **Recent** has focus. Press <kbd>Enter</kbd> or <kbd>Space</kbd> to expand or collapse it in place. Choose **Copy this result** at the bottom of the expanded entry.

Under **Settings → Speaking → Keys → More shortcuts and timing**, **Copy last result** takes a shortcut of its own, none by default. Pressing it puts the latest result on the clipboard without opening Voltip, and the overlay says **Copied the last result**. It must differ from every other shortcut in Voltip. The tray menu on Windows and macOS has the same command, see [Copy or paste a result again](/dictation/output#copy-or-paste-a-result-again).

## Learn from selection

Under **Settings → Speaking → Keys → More shortcuts and timing**, **Learn from selection** takes a shortcut of its own, none by default. After you correct a dictation in another app, leave the cursor in the change or select the corrected text, and press it: Voltip finds the dictation and notes the change for the dictionary's suggestions, and the overlay shows the change it noted. It must differ from every other shortcut in Voltip. See [Learn from selection](/recognition/dictionary#learn-from-selection) for how to use it.

## Recording source

Choose what to record on the home page, in the title bar, or under **Settings → Speaking → Microphone and recording**. The title bar shows the recording source and the speech model on every page; to hide them, turn off **Quick switches in the title bar** under **Settings → General and appearance → Window display**.

| Source | Records |
| --- | --- |
| **Microphone** (default) | The chosen microphone, or the system's default input. Choose it in the **Mic** row of the **In use** card on the home page, in the recording source menu of the title bar, or in Settings. |
| **System audio** | The sound your computer plays, such as a meeting, a call or a video, from the chosen output device or the system's default output. |
| **Microphone + system audio** | Both together, such as your own voice and the other participants in a meeting. |

When recording both, Voltip removes the sound of the speakers from what the microphone records, so the computer's sound is not recorded twice. This is **Cancel speaker echo** under **Microphone and recording**, on by default. At high speaker volume, headphones are still recommended. The assistant and voice edits always record the microphone.

Recording system audio needs macOS 14.6 or later on a Mac, and a PulseAudio or PipeWire sound server on Linux; see [Platform notes](/reference/platforms). Where it is not available, the two options are dimmed in Settings and on the home page, and the reason is shown.

**“Ready to speak” sound**, under **Settings → Speaking → Microphone and recording**, is off by default. When it is on, a short sound of about 0.1 seconds plays when the microphone starts recording, so you know you can speak. The sound is not transcribed: Voltip silences the short stretch of the recording while it plays, which silences anything said during it too, so start speaking after the sound. It plays only when the recording source is **Microphone**, since a recording of the computer's sound would contain it. With Bluetooth headphones, the system may switch to its call mode when the sound plays.

### Silent ready sound <StatusTag status="building" />

Some Bluetooth headsets cut off their microphone after a few seconds when nothing plays on them. For these, **“Ready to speak” sound** has a third choice besides **Off** and **On**: **Silent**. No sound plays and nothing in the recording is silenced, but Voltip plays silence on the system's default output device for as long as you record, so it helps only when the headset is the default output device. On Windows, one Bluetooth headset may appear as two output devices, one with Stereo in its name and one with Hands-Free; the silence goes only to the one set as default. Like **On**, it works only when the recording source is **Microphone**, and with Bluetooth headphones it may switch the system to its call mode.

### Switch the recording source on the home page

Below the dictation key on the home page, open the menu beside **Source** and choose **Mic**, **System audio** or **Mic + system audio**. Voltip saves the choice immediately and uses it for the next dictation. This menu is available even when **Quick switches in the title bar** is off.

While recording, the home page shows the source in use. You can change the source on the home page or in the title bar once Voltip finishes recording and processing the dictation.

Recording only system audio needs no microphone and no microphone permission. To check the microphone, open the **Mic** row in the **In use** card, click **Test microphone** and say a few words; the strength bar should follow your voice. The test stops by itself after 15 seconds.

## Recording length

A recording stops by itself when it reaches **Longest recording** under **Settings → Speaking → Microphone and recording**: 1, 2, 5, 10 (the default) or 30 minutes, 1 hour or 2 hours.

A recording longer than 2 minutes is recognised in segments while you speak. Voltip cuts it where you pause, about every 20 to 30 seconds, and the overlay counts the segments; when you stop, only the last ones are left, so the text is ready soon after. A part that could not be recognised is marked in the text with its time, for example `[未识别 00:12:30–00:13:00]`.

- AI polish sends the full text of a long recording to your own AI service, subject to the model's limits. The built-in service polishes up to 2,000 characters; a longer text is inserted as it was recognised. In the [history](/dictation/history#long-recordings) you can also process a long recording with a polish preset in parts.
- A text longer than 5,000 characters is not pasted. It stays on the clipboard.
- While a long recording runs, its audio is written to a file in Voltip's data folder. The file is deleted when the recording ends.

## Linux with Wayland

A pure Wayland session does not let apps register global shortcuts or watch single keys. Bind shortcuts in your desktop's keyboard settings to these commands instead:

| Command | Effect |
| --- | --- |
| `voltip-desktop --toggle` | Starts dictation, or stops it and inserts the text |
| `voltip-desktop --translate-toggle` | Starts or finishes a [translation](#three-ways-to-speak) |
| `voltip-desktop --translate-selection` | [Translates the selected text](#translate-selected-text) and shows the translation; run it again to replace the text |
| `voltip-desktop --ask-toggle` | Starts the [assistant](/dictation/voice-edit), or ends the recording |
| `voltip-desktop --edit-toggle` | Starts or finishes a [voice edit](/dictation/voice-edit#a-separate-voice-edit-shortcut), which only changes selected text |
| `voltip-desktop --cancel` | Cancels the current dictation |
| `voltip-desktop --copy-last` | Puts the latest result on the clipboard |
| `voltip-desktop --learn-selection` | [Learns from the selected text](/recognition/dictionary#learn-from-selection) |
| `voltip-desktop --home-toggle` | Starts a [smart home command](/dictation/smart-home), or ends it and sends it to Home Assistant |

When Voltip runs as an AppImage, use the AppImage's path instead of `voltip-desktop`; **Settings → Speaking → Keys → More shortcuts and timing** shows the exact commands. In a session that runs X11 apps through XWayland, the single key and the shortcuts may work only while an X11 window has the focus, depending on the desktop, so a system shortcut is the reliable choice there as well.
