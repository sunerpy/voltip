---
description: What Voltip is, how a dictation works from the shortcut to the cursor, and what it deliberately does not do.
---

# What is Voltip

Voltip is a dictation app for Windows, macOS and Linux. You press a key and speak, and when the recording ends the text appears at your cursor in whatever app you are using. It can also translate what you say, or answer a question, including one about text you have selected.

## Watch the tutorial

<VideoFigure src="/media/voltip-tutorial-en.mp4" poster="/media/voltip-tutorial-en.webp" width="1920" height="1080" title="Voltip tutorial" caption="2 min 50 s, recorded with Voltip 0.1.3. The Chinese version is on the Chinese page." />

| Time | Chapter |
| --- | --- |
| 0:00 | Introduction |
| 0:10 | Install |
| 0:27 | The home page and the microphone test |
| 0:45 | The first dictation |
| 1:04 | AI polish |
| 1:27 | Voice edit |
| 1:46 | Recognition on this computer |
| 2:17 | Dictionary and rules |
| 2:28 | History |
| 2:38 | Where to find more |

In the video, AI polish and voice edit run on the built-in AI service, which can be used [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027). The interface has changed since the recording; [Quick start](/guide/quick-start) describes the present one.

## How a dictation works

1. **Press the key**: on a new installation Right Alt, or Right Option on a Mac. Voltip opens the microphone and shows a small overlay, at the bottom of the screen by default, with a waveform that follows your voice.
2. **Speak.** With the built-in service, a realtime model or the downloaded live transcription model, the words appear in the overlay as you say them, and the overlay names where they come from.
3. **End the recording.** Press the key again or release it, depending on your [recording mode](/dictation/shortcuts#recording-modes). The recording is recognised, either on your computer with a downloaded model or by a cloud service. Voltip then applies your dictionary, AI polish if it is on, and your replacement rules.
4. **The text is pasted at your cursor** in the app you were using, and a copy is saved in the history on your computer.

Press Esc at any point during a dictation to cancel it.

## What you can adjust

- **How recording starts and stops**: press to start and again to stop, hold to talk, or lock a long recording with a short press; with a single key, a key combination or a mouse button. See [Shortcuts and recording modes](/dictation/shortcuts).
- **What happens to what you say**: insert it, translate it or ask a question. See [Three ways to speak](/dictation/shortcuts#three-ways-to-speak).
- **Where recognition happens**: on this computer with a local model, with the built-in service, or with a cloud provider you choose. See [Local recognition](/recognition/local) and [Cloud services](/recognition/cloud).
- **How the text is written**: AI polish, a personal dictionary, replacement rules and scenes for particular apps. See [AI polish](/recognition/polish), [Dictionary and rules](/recognition/dictionary) and [Scenes](/recognition/scenes).
- **How the text is inserted**: pasted at the cursor or only copied to the clipboard, all at once or while you speak. See [Where the text goes](/dictation/output).

## What Voltip does not do

Voltip writes text and does not control your computer: there is no wake word, and it opens no apps and carries out no commands. It answers a question, or rewrites selected text, only when you start [Ask](/dictation/shortcuts#three-ways-to-speak) or [Voice edit](/dictation/voice-edit). The microphone is open only while you record, or while you test it.

Your keyboard and input method keep working as before, because Voltip inserts text by pasting it, as any app can. A few places refuse pasted text; [Where the text goes](/dictation/output#when-the-text-cannot-be-pasted) explains them.

## Next steps

- [Install Voltip](/guide/install)
- [Quick start](/guide/quick-start)
- [Compare Voltip with other voice typing apps](/guide/compare)
