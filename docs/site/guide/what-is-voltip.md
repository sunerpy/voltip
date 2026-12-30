---
description: What Voltip is, how a dictation works from the shortcut to the cursor, and what it deliberately does not do.
---

# What is Voltip

Voltip is a dictation app for Windows, macOS, Linux and [Android](/phone/). On a computer, tap a key and speak. When you finish, the text appears at your cursor in the app you are using. It can also translate what you say, and its assistant answers your questions or changes selected text the way you ask.

<div id="watch-the-tutorial" aria-hidden="true"></div>

## Watch the film

<VideoFigure src="/media/voltip-film-en.mp4" poster="/media/voltip-film-en-poster.webp" width="1920" height="1080" title="Voltip in 80 seconds" caption="1 min 20 s. Some waits have been shortened. The Chinese version is on the Chinese page." />

| Time | What it shows |
| --- | --- |
| 0:05 | Watch the words appear as you speak |
| 0:17 | AI polish removes filler words and keeps your corrections |
| 0:28 | A question about the selected text |
| 0:35 | A spoken change to the selected text |
| 0:42 | English spoken, Spanish written |
| 0:51 | Prompts for Codex and Claude Code |
| 1:05 | Ten themes |

The film uses the built-in Qwen3-ASR-1.7B for recognition. We set up GPT-OSS 120B on Amazon Bedrock separately for AI polish, translation and the assistant. Charges may apply. Some scenes use custom prompts. See [Cloud services](/recognition/cloud) for setup. [Quick start](/guide/quick-start) covers installing Voltip and the first dictation.

## How a dictation works

1. **Tap and release the dictation key.** By default this is Right Alt, or Right Option on a Mac. Wait for the overlay before you speak. With these keys and the default recording mode, the microphone stays off until you release the key.
2. **Speak.** With the built-in service, a realtime model or the downloaded live transcription model, the words appear in the overlay as you say them, and the overlay names where they come from.
3. **End the recording.** Press the key again or release it, depending on your [recording mode](/dictation/shortcuts#recording-modes). The recording is recognised, either on your computer with a downloaded model or by a cloud service. Voltip then applies your enabled dictionaries in order, AI polish if it is on, and your replacement rules.
4. **The text is pasted at your cursor** in the app you were using, and a copy is saved in the history on your computer.

Press Esc at any point during a dictation to cancel it.

## What you can adjust

- **How recording starts and stops**: press to start and again to stop, hold to talk, or lock a long recording with a short press; with a single key, a key combination or a mouse button. See [Shortcuts and recording modes](/dictation/shortcuts).
- **What happens to what you say**: insert it, translate it or hand it to the assistant. See [Three ways to speak](/dictation/shortcuts#three-ways-to-speak).
- **Where recognition happens**: on this computer with a local model, with the built-in service, or with a cloud provider you choose. See [Local recognition](/recognition/local) and [Cloud services](/recognition/cloud).
- **How the text is written**: AI polish, one or more dictionaries, replacement rules and scenes for particular apps. See [AI polish](/recognition/polish), [Dictionary and rules](/recognition/dictionary) and [Scenes](/recognition/scenes).
- **How the text is inserted**: pasted at the cursor or only copied to the clipboard, all at once or while you speak. See [Where the text goes](/dictation/output).

## What Voltip does not do

Dictation writes text. It has no wake word and does not open apps or run commands. The separate [smart home shortcut](/dictation/smart-home) sends commands to your own Home Assistant if you set it up. It answers a question, or rewrites selected text, only when you start the [assistant](/dictation/voice-edit) or voice edit. The microphone is open only while you record, or while you test it.

Your keyboard and input method keep working as before, because Voltip inserts text by pasting it, as any app can. A few places refuse pasted text; [Where the text goes](/dictation/output#when-the-text-cannot-be-pasted) explains them.

## Next steps

- [Install Voltip](/guide/install)
- [Quick start](/guide/quick-start)
- [Compare Voltip with other voice typing apps](/guide/compare)
