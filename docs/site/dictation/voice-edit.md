---
description: "Ask the AI a question by voice, or change selected text by voice: how to use it, what it needs, and where it does not work."
---

# Assistant

The assistant has two uses: **ask a question**, and the answer shows in the overlay; or **voice edit**, which changes the text you have selected. Both use the same key: hold the dictation key and press <kbd>/</kbd> (by default <kbd>Space</kbd> if the dictation key is Right Ctrl or Right Shift), then speak and end the recording as usual. On Linux (X11), press <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Q</kbd>. On a pure Wayland session, [bind a system shortcut](/dictation/shortcuts#linux-with-wayland). To change the keys, see [Three ways to speak](/dictation/shortcuts#three-ways-to-speak).

What the AI service does depends on what you say:

| Before you speak | What you say | What you get |
| --- | --- | --- |
| Nothing is selected | A question or a request | The answer shows in the overlay. |
| Text is selected | A question about it | The answer shows in the overlay, and the selected text stays as it is. |
| Text is selected | How to change it | The new text replaces the selected text. |

## Ask a question

Say your question or request, for example:

- "What is the difference between a list and a tuple in Python?"
- "Write a short message asking for tomorrow morning off to see a doctor."

You can also select text first and ask about it, for example "What does this error mean?" or "Summarise this."

The answer shows on a card in the overlay until you close it: **Paste** inserts it in the current app, **Copy** puts it on the clipboard, and **Close** puts the card away. The answer is in the language you ask in; to get another one, say so ("Answer in Spanish"). The AI service answers without looking anything up on the internet.

## Voice edit

Select a passage in any app, then say how to change it, for example:

- "Make it more polite."
- "Translate it into English."
- "Shorten it by half."
- "Turn it into a bulleted list."

The new text replaces the selected text. Avoid moving the cursor or changing the selection in the same window while Voltip processes it.

To only translate the selected text, you do not have to speak: press the keys that [translate selected text](/dictation/shortcuts#translate-selected-text).

### When the original is not replaced

When you ask a question, or ask for a summary or for new text ("Summarise this", "Write a reply"), the result only shows in the overlay and does not replace the selected text. If the AI service rewrote the text all the same, the overlay says **Rewritten, original unchanged**. To use the new text, make sure the original is still selected and click **Replace original**, or click **Copy**. With another application in front, **Replace original** only copies the new text to the clipboard.

In these cases the new text only goes to the clipboard; check it before you paste it yourself:

- the selection is longer than 2,000 characters;
- processing takes more than 30 seconds after the recording stops;
- you switched to another window in the meantime, see [Switching windows while it processes](/dictation/output#switching-windows-while-it-processes).

### Editing longer text

The built-in service handles up to 2,000 characters at a time. With a longer selection, the recording gives no result and the selected text stays as it is; this applies to questions too. Your own AI service can handle longer text: Voltip sends the entire selection together with what you said, and the model’s context window and [maximum output](/recognition/polish#advanced-model-settings) still apply. An empty or incomplete answer or a failed request leaves the selection untouched.

### How the selection is read

Voltip copies the selection with a copy shortcut, reads it, and puts your clipboard back as it was:

- On Windows and Linux it uses <kbd>Ctrl</kbd> <kbd>Insert</kbd>, because <kbd>Ctrl</kbd> <kbd>C</kbd> interrupts the running program in a terminal.
- On a Mac it uses <kbd>⌘</kbd> <kbd>C</kbd>.

## What it needs

- **An AI service.** The assistant uses the same service as [AI polish](/recognition/polish#services), and works even when the **AI Polish** switch is off. The built-in one can be used [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027); after that, the assistant needs a service of your own, for example [a free Groq key](/recognition/groq). Without an AI service, the microphone stays closed, and the overlay says **The assistant needs an AI service** and offers **Set up**.
- **The microphone.** The assistant always records the microphone, whichever [recording source](/dictation/shortcuts#recording-source) you chose.

## Where it does not work

In these places the selected text cannot be read. The assistant works as if nothing were selected and only shows its answer:

- **Terminals on Windows and Linux.** Voltip cannot recognise the terminal panel inside an editor such as VS Code; do not change selected text there.
- **Controls that ignore the copy shortcut**, such as some custom-drawn fields.

In editors that copy the whole line when nothing is selected, such as VS Code, the line with the cursor counts as the selected text, and when you ask for a change, the result is pasted at the cursor.

## Privacy

The recognised question or request is sent to the AI service, the same destination as AI polish; the selected text is sent only when you use the assistant, voice edit or **Translate selection**. With [history](/dictation/history) on, the question and the answer are saved on your computer; when selected text was replaced, the original is saved too, and you can view or delete it.

For selections over 2,000 characters, phone sync and both manual and automatic backups omit the original selection. They keep the instruction and the new text, which can include passages from the original. If you replace local history with a backup, the omitted selection cannot be recovered from it.

## A separate voice edit shortcut

Voice edit can also have a shortcut of its own. With this shortcut, everything you say is taken as how to change the text, and questions are not answered. The assistant already includes voice edit, so you do not need the shortcut: a new installation has none, and one you already use keeps working.

Set it at **Voice edit shortcut** under **Settings → Speaking → Keys → Translation and assistant**: **Turn on** uses <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>E</kbd>, or record another one. On some European keyboard layouts on Windows, <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>E</kbd> is the same as AltGr+E, which types €; choose a different shortcut there. On Linux with Wayland, bind a system shortcut to `voltip-desktop --edit-toggle`.

Select text, press the shortcut, say what to change, and press it again; with **Hold to talk**, hold it while you speak and then release (see [Recording modes](/dictation/shortcuts#recording-modes)). It differs from the assistant in these ways:

- It needs selected text; without it, Voltip does not request a rewrite. On X11 with **Hold to talk**, the selection can only be read after you release the keys, so a missing selection is reported after you have spoken.
- On Windows and Linux, it does not start when a terminal has the focus.
- The overlay shows **Edit** while you speak; without an AI service, it says **Voice edit needs an AI service**.
