---
description: Rewrite selected text by voice in any app with Ctrl+Alt+E, what it needs, and where it does not work.
---

# Voice edit

Voice edit rewrites text you have selected. Select a passage in any app, press <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>E</kbd>, say what to change, and press it again; with **Hold to talk**, hold it while you speak and then release (see [Recording modes](/dictation/shortcuts#recording-modes)). Short edits normally replace the selection. Longer edits go to the clipboard.

Voice edit is a part of [Ask](/dictation/shortcuts#three-ways-to-speak): it needs selected text, and it only edits and never answers. Ask can edit selected text as well, and also answers questions about it.

Instructions can be anything you would ask an editor, for example:

- "Make it more formal."
- "Translate it into English."
- "Shorten it by half."
- "Turn it into a bulleted list."

The overlay shows **Edit** while you speak, and if history is on, your computer saves the instruction, the original selection and the result.

## What it needs

- **An AI service.** Voice edit uses the same service as [AI polish](/recognition/polish#services), and works even when the AI polish switch is off. The built-in one can be used [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027); after that, voice edit needs a service of your own, for example [a free Groq key](/recognition/groq). Without an AI service, voice edit does not start: the overlay says **Voice edit needs an AI service** and offers **Set up**, the microphone stays closed and the selection stays as it is.
- **Selected text.** Without a selection, Voltip does not request a rewrite. For long selections, see [Editing longer text](#editing-longer-text).

To change the shortcut, or turn it off, click it on the **Ask** card of the home page, or open **Settings → Speaking → Keys → Translate, ask and edit**. On Linux with Wayland, bind a system shortcut to `voltip-desktop --edit-toggle`.

## Editing longer text

The built-in service edits up to 2,000 characters; a longer selection is left as it is. Your own AI service can edit longer ones: Voltip sends the entire selection and instruction together, and the model’s context window and [maximum output](/recognition/polish#advanced-model-settings) still apply. An empty or incomplete answer or a failed request leaves the selection untouched.

If the selection exceeds 2,000 characters or the rewrite takes more than 30 seconds after recording stops, Voltip copies the result to the clipboard. Check the selection before pasting it yourself. Avoid moving the cursor or changing the selection in the same window while you wait.

## How the selection is read

Voltip copies the selection with a copy shortcut, reads it, and puts your clipboard back as it was:

- On Windows and Linux it uses <kbd>Ctrl</kbd> <kbd>Insert</kbd>, because <kbd>Ctrl</kbd> <kbd>C</kbd> interrupts the running program in a terminal.
- On a Mac it uses <kbd>⌘</kbd> <kbd>C</kbd>.

Voltip normally pastes the result over the highlighted selection. If you switch to another window while it processes, the rewrite is only copied to the clipboard and the selection stays as it was (see [Switching windows while it processes](/dictation/output#switching-windows-while-it-processes)).

## Where it does not work

- **Terminals on Windows and Linux.** Text in a terminal cannot be replaced, so voice edit refuses to start when a terminal has the focus. It cannot recognise the terminal panel inside an editor such as VS Code; there, avoid starting a voice edit.
- **Controls that ignore the copy shortcut**, such as some custom-drawn fields: Voltip finds no selection and leaves everything unchanged.
- **Editors that copy the whole line when nothing is selected**, such as VS Code: the result is pasted at the cursor instead of replacing a selection.
- On some European keyboard layouts on Windows, <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>E</kbd> is the same as AltGr+E, which types €. Choose a different shortcut there.

On X11 with **Hold to talk**, the selection can only be read after you release the keys, so a missing selection is reported after you have spoken. The **Press to start, again to stop** mode reports it straight away.

## Privacy

The selection and your instruction are sent to the AI service, the same destination as AI polish, and only when you start a voice edit with a selection. With history on, you can view or delete the original selection in local history.

For selections over 2,000 characters, phone sync and both manual and automatic backups omit the original selection. They keep the instruction and rewrite, which can include passages from the original. If you replace local history with a backup, the omitted selection cannot be recovered from it.
