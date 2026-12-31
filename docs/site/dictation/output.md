---
description: How Voltip inserts the text, the clipboard after a paste, what happens when you switch windows while it processes, the three output modes, what happens when pasting is not possible, how Voltip checks that the text arrived, the result cards, and how to copy or paste a result again.
---

# Where the text goes

When a dictation finishes, Voltip inserts the text into the app that had the focus when you started. Two settings decide how.

## Paste or copy

Under **Settings → Speaking → Inserting text**, **Insert method** has two choices:

- **Paste at cursor** (default): Voltip puts the text on the clipboard, presses the paste keys for you (<kbd>Ctrl</kbd> <kbd>V</kbd>, or <kbd>⌘</kbd> <kbd>V</kbd> on a Mac) and then restores what was on the clipboard before.
- **Copy to clipboard only**: the text is left on the clipboard and you paste it yourself.

## The clipboard after a paste

To paste, Voltip borrows the clipboard for a moment. Whatever you had copied before, whether text, an image, files or formatted content, is put back once the paste is done; with **Type as you speak**, which pastes sentence by sentence, it is put back once, at the end. If you copy something else in the meantime, Voltip keeps what you copied.

Under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**, **Clipboard after inserting** decides what the clipboard holds after a paste:

- **Restore original** (default): what you had copied comes back.
- **Keep result**: the recognised text stays on the clipboard, so you can paste it again.

The text Voltip puts on the clipboard for a paste is kept out of the Windows clipboard history (<kbd>Win</kbd> <kbd>V</kbd>) and the cloud clipboard. On a Mac and on Linux, Voltip marks it with the transient-content flag that clipboard managers use; managers that honour the flag, such as KDE's Klipper, do not record it.

A few kinds of content cannot be put back in full: on Windows, formats such as metafiles that are provided as handles; on Linux, Voltip can read only files, images, formatted text and plain text, and when several are there it puts back one of them; and anything larger than 64 MiB at once.

## Switching windows while it processes

Voltip inserts the text into the window you started in. If you switch to another window while it recognises or polishes, Voltip does not paste by default: it only copies the text, so that it does not land in the wrong place. The overlay shows **Window changed · text copied** as a [result card](#result-cards): click into the field you want and press **Paste**, or paste with <kbd>Ctrl</kbd> <kbd>V</kbd> (<kbd>⌘</kbd> <kbd>V</kbd> on a Mac). With **Type as you speak**, the sentences already typed stay where they are, and the next ones are no longer typed: while you speak, the overlay says **Window changed · the rest will be copied**, and when it ends, the rest is copied in one piece. The card then says **Window changed · remaining N chars copied**, and **Paste** and **Copy** use only the text that was not typed. If the window changed before the first sentence, the whole text is copied, as in the other modes.

To paste into the window that is in front instead, set **If the window changes while processing**, under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**, to **Paste into current window**. Changes the assistant or voice edit makes to selected text do not follow this setting: after a switch, the rewrite is always copied only. Where Voltip cannot tell which window is in front when you start (on a pure Wayland session on Linux, for example), it pastes as usual. With **Copy to clipboard only**, the text is only copied anyway: switching windows changes nothing, and the overlay does not show this notice.

## Output modes

**Settings → Speaking → Inserting text** has three output modes for dictation; [translations and the assistant](/dictation/shortcuts#three-ways-to-speak) are always recognised as a whole.

| Mode | What happens |
| --- | --- |
| **All at once** (default) | When the recording ends, all of it is recognised, polished and inserted in one go. |
| **While you speak** | Sentences are settled while you speak; when the recording ends, only the last one remains. AI polish still runs once, on the whole text. |
| **Type as you speak** | Each sentence is typed into the app as soon as it is settled, and you see it appear, so Voltip does not [check that the text arrived](#checking-that-the-text-arrived). This mode does not use AI polish, and cancelling does not remove sentences already typed. On an X11 desktop on Linux, while you hold the shortcut, the sentences are typed once you release it: X11 hands every key to the program that owns the shortcut while it is down, so a paste would not reach the field. |

The last two modes need text while you speak: with a [realtime model](/recognition/providers#aliyun) or the built-in service they work as they are; with another provider or a local model, turn on **Local model preview** and download the **Live preview** model (169 MB) first. Otherwise they run as **All at once**, and the setting says why. With the built-in service, the text of these two modes always comes from the built-in service, which recognises each sentence once you finish it; with **Provider's live text** off under **Live preview**, the text stays the same, and the overlay only stops showing the built-in service's words. With a realtime model, **All at once** runs as **While you speak**, since the words are recognised as you speak; this also holds with **Provider's live text** off, and the overlay then stops showing its words. While a [fallback model](/recognition/cloud#when-a-model-s-quota-runs-out) that only recognises whole recordings stands in for the realtime model, because its quota is used up, all three modes run as **All at once** through the fallback models; so they do while a fallback model stands in for the built-in service after its quota is used up, and nothing is recognised sentence by sentence while you speak (if the quota runs out during a recording, that recording is still recognised sentence by sentence to its end). With **Local model preview** on and its model downloaded, the overlay then only shows that model's words while you speak. On a realtime model, the provider decides where each sentence ends. iFlytek dictation settles one sentence at a time, after a 10-second pause or 55 seconds of speech, so with it **Type as you speak** types the text when the recording ends. With **Provider's live text** off, the overlay shows the local model's words when **Local model preview** is on and the model is downloaded, and no words otherwise.

**Silence trimming** cuts the silence before and after your speech when recognising on your computer. It is in the **This computer** settings on the **Speech models** page. The small model it needs is downloaded with the first local model.

## When the text cannot be pasted

If Voltip cannot paste, the text stays on the clipboard so that nothing is lost. The overlay and the history say why, in plain words, and you can paste it with <kbd>Ctrl</kbd> <kbd>V</kbd> (<kbd>⌘</kbd> <kbd>V</kbd> on a Mac). The usual reasons:

| Reason | What to do |
| --- | --- |
| On a Mac, Voltip does not have the Accessibility permission | Grant it in System Settings → Privacy & Security → Accessibility. The home page has a button that opens the setting. |
| The target window runs as administrator (Windows) | Windows does not let an ordinary app type into it. Run the target app normally, or paste by hand. |
| A password field or the Windows secure desktop has the focus | These refuse typed input from apps by design. |
| No paste tool on Linux with Wayland | Install a tool for your desktop; see [Platform notes](/reference/platforms#linux). |
| Remote interaction was not allowed on GNOME (**Cancel** in the **Remote Desktop** window) | The next paste asks again. See [Remote interaction on GNOME](/reference/platforms#remote-interaction-on-gnome). |
| GNOME's remote interaction is not available right now (GNOME did not answer, or failed) | The next paste tries again. If it keeps happening, log out and back in, or use **Copy to clipboard only**. See [Remote interaction on GNOME](/reference/platforms#remote-interaction-on-gnome). |
| No connection to the display (Linux) | Voltip was started outside a graphical session. |
| The text of a long recording is longer than 5,000 characters | A text this long is not pasted; paste it where you want it. See [Recording length](/dictation/shortcuts#recording-length). |
| You switched to another window while it recognised or polished | Paste it where you want it. See [Switching windows while it processes](#switching-windows-while-it-processes). |

The details of the original error are available under **Technical details** in the history entry.

## Checking that the text arrived

After a paste, Voltip reads the input field that has the focus again, on this computer, and compares it with what it read right before the paste. When it is certain that the text did not arrive, because the same field still shows exactly what it showed before, the overlay says **Not inserted** and keeps the result on screen as a [result card](#result-cards), so that you can paste it into the right field. Voltip never pastes a second time by itself, so the text cannot end up there twice.

With **Type as you speak**, Voltip does not check: you see each sentence appear.

When Voltip cannot tell, it treats the text as inserted and shows nothing more. That is the case when the field cannot be read, another field has taken the focus, the field changed in another way (an app completed a word, for example), or the app is a terminal, a remote desktop or a virtual machine. When Voltip cannot tell which app the text went to (on a pure Wayland session on Linux, for example), it does not read the field at all. Password fields are never read. Open the entry in **History** and expand **Entry information** to see **Not confirmed as written** under **Result**.

- **Windows**: Voltip reads the field through UI Automation. The first reading makes apps built on Chromium (browsers such as Chrome, and many Electron apps) turn on their accessibility support until they are closed, which can slow down very large pages.
- **Mac**: through the Accessibility permission that pasting already needs.
- **Linux**: through the desktop's accessibility service (AT-SPI), only while accessibility is turned on in your session; Voltip does not turn it on. Apps built on Chromium can usually not be read.

To turn the check off, switch off **Check that the text was written** under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**. What Voltip reads stays in memory for the moment of the paste; it is not saved or uploaded.

Below it, **Track your edits in the input field** is an experiment and off by default: with it on, Voltip keeps reading the field after the text arrived, and the spellings you correct there go to the dictionary's suggestions; see [Track your edits in the input field](/recognition/dictionary#track-your-edits-in-the-input-field). It needs both **Check that the text was written** and the history to be on.

## Result cards

When the text was not inserted, the window changed while it processed, remote interaction was not allowed or not available on GNOME, or recognition failed, the overlay keeps the result as a card instead of letting it disappear:

<ScreenFigure src="/screens/overlay-card-en-light.webp" dark="/screens/overlay-card-en-dark.webp" width="1376" height="352" alt="The overlay's result card: the text box holds the result, the reason and the Paste and Copy buttons; the capsule below says Not inserted, with Close on the right" />

| Situation | The card says | Buttons |
| --- | --- | --- |
| The text did not arrive | **Not inserted** | **Paste**, **Copy** |
| You switched windows while it processed | **Window changed · text copied** | **Paste**, **Copy** |
| You switched windows after **Type as you speak** had typed some sentences | **Window changed · remaining N chars copied** | **Paste**, **Copy**, with only the text that was not typed |
| Remote interaction was not allowed on GNOME | **Remote interaction not allowed · text copied** | **Paste**, **Copy** |
| GNOME's remote interaction is not available right now | **Remote interaction unavailable · text copied** | **Paste**, **Copy** |
| A failure after the text was recognised, or no translation came back | The reason | **Paste**, **Copy** |
| A failure before any text, with the recording kept | The reason · **Recording kept to try again** | **Recognise again**, **Open history** |
| The assistant rewrote the selected text although you asked a question, or for a summary or new text, see [When the original is not replaced](/dictation/voice-edit#when-the-original-is-not-replaced) | **Rewritten, original unchanged** | **Replace original**, **Copy** |
| A translation, the assistant or a voice edit without an AI service | **No AI service is set up yet** | **Set up** |

- **Paste** pastes the text into the window in front. Click into the right field first: the overlay never takes the keyboard focus, so the window you were using stays in front.
- **Copy** puts the text on the clipboard, and the card says **Copied**.
- **Recognise again** recognises the kept recording again with the current speech model, and copies the result. **Open history** opens the History page.
- **×** closes the card. Starting a new dictation replaces it.

A card stays until you close it or start the next dictation, and so does an answer from the assistant; only the card about a missing AI service goes away after 6 seconds. To let cards disappear after their usual time instead (6 seconds, or 2.5 seconds for a failure without text), switch off **Keep result cards on screen** under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**; the buttons stay the same, and answers still stay. Other results disappear after 2.5 seconds: text left on the clipboard because pasting was not possible for another reason, no speech, and a cancelled dictation. For text that was pasted, or copied on purpose (with **Copy to clipboard only**, or by **Recognise again**), the overlay closes at once by default. To keep the notice a moment, turn on **Keep notice after inserting** under **Settings → Speaking → Inserting text → Clipboard, insert check and notices** and set **Keep for** to 0.3 to 2 seconds (1 second when you turn it on). Type the time, or change it by 0.1 second with − and +.

## Copy or paste a result again

Under **Recent** on the home page, click the app icon or text to expand the entry. Choose **Copy this result** or **Paste into the last window** at the bottom of the entry. If the text did not reach the field, the paste button reads **Paste again**. Scroll down within **Recent** if you need more room to see the buttons.

Click the entry again to collapse it. You can still copy or paste from **More actions**. To use the original or processed text, click **Open in the history**.

In **History**, the copy and paste buttons in the list use the result of that entry. To use the original transcript or a later version, choose **Original** or **Processed** in the details first. Then click **Copy** or **Paste again** below the text. **Compare** uses the final result. For a voice edit, both buttons use the rewritten text. For the assistant, they use the answer or the rewritten text.

Copying puts the text on the clipboard. When you paste again, Voltip hides its main window, waits for the previous window to return to the front and pastes the text there. If a different window comes to the front, Voltip only copies the text.

**Copy last result** puts the latest result on the clipboard without opening Voltip, and the overlay says **Copied the last result**. It is in the tray menu on Windows and macOS (greyed until there is a result), on a shortcut you can set under **Settings → Speaking → Keys → More shortcuts and timing** (none by default), and on the command `voltip-desktop --copy-last`. Voltip keeps the latest result in memory until it quits, also when the history is turned off.
