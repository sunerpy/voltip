---
description: The personal dictionary corrects words the recogniser gets wrong; replacement rules rewrite the final text; both run on your computer.
---

# Dictionary and rules

Two lists on the sidebar change the recognised text before it is inserted. Both run on your computer, and if either fails for any reason the dictation continues with the text as it was.

## Dictionary

The **Dictionary** page lists words the recogniser tends to get wrong. Each entry has:

- the **right spelling**, for example `kubectl` or a colleague's name;
- up to 10 spellings it is **heard as**, for example `cube control`.

Right after recognition, every heard-as spelling in the text is replaced with the right one, before AI polish and the rules. The right spellings of enabled entries also go as a glossary to AI polish, and to recognition services that take one, which keep them as written:

| Recognition service | Glossary |
| --- | --- |
| The built-in service | Sent with the recording |
| OpenAI, Groq, SiliconFlow and custom endpoints | Sent with the recording |
| Alibaba Cloud Model Studio's qwen-audio models | Sent as hot words |
| Model Studio's fun-asr-realtime and fun-asr-flash | Sent as context |
| Model Studio's other speech models, such as qwen3-asr-flash and paraformer-realtime-v2 | Not sent |
| Volcengine Doubao Speech, Tencent Cloud Speech Recognition, Zhipu GLM's glm-asr-2512, StepFun stepaudio-2.5-asr | Sent as hot words |
| StepFun stepaudio-2.5-asr-stream | Sent as a prompt |
| xAI Grok's grok-voice-transcribe-2.0 | Sent as key terms |
| Mistral AI's Voxtral models | Sent as context |
| iFlytek Dictation, iFlytek Realtime Transcription, Baidu AI Cloud Speech, Xiaomi MiMo's mimo-v2.5-asr | Not sent; iFlytek's hot words can be uploaded for the app in the iFlytek console |
| Local models | Not sent |

With a recognition service that takes no glossary, the dictionary works through the corrections alone. An enabled built-in scene also adds its terms to the glossary in its apps, so a dictation there can send a glossary even when no dictionary entry is enabled. While a fallback model recognises in place of the selected one (its quota ran out, or it failed with **Also switch when a service fails** on), what happens to the glossary depends on the fallback model. Clear the search and filters on the **Dictionary** page to see whether your recognition service receives the glossary. The note appears below the entries and also under the recognition services on the **Speech models** page. To check a particular dictation, see **Glossary** in its **History** details.

Matching works like this:

- Letters are matched regardless of case.
- In languages written with spaces, only whole words match: `cat` is not replaced inside `concatenate`.
- Chinese, Japanese and Korean text is matched anywhere in the text.
- The longest match wins, and a replaced word is not matched again.

Select **Add an entry** or press Ctrl N. Enter the right spelling and any spellings it may be heard as, separated by commas or `·`. Select **Save**. Press Ctrl F to search for either spelling. The switch on the right lets you turn an entry off and keep it for later.

Type a sentence in **Test run** below the table, or select **Use the last dictation** to fill in the recognised text. The corrected text and number of corrections appear on the right as you type. If a rule changes the text again, its result appears underneath. You can also [correct a misheard word from the history](#correct-from-the-history).

<ScreenFigure src="/screens/dictionary-en-light.webp" width="1440" height="900"
  alt="The dictionaries for dictation appear above the entries. Each entry shows the right spelling, heard-as forms, source, hits and a switch. Test run compares the input and corrected text below."
  caption="Type a sentence below the entries to see which words the dictionary corrects." />

Each dictionary holds up to 500 entries. Their order is their priority when the glossary has to be shortened. Clear the search and select **All** to change the order.

## Dictionary profiles <StatusTag status="building" />

Suppose one client spells her name “Clare” and another “Klair”. Save each name in a separate dictionary with “Claire” as a mishearing. You can then choose which spelling takes priority for each project.

1. Open **Dictionary**. Your existing words are in **Personal dictionary**. Choose **New dictionary**, enter a name and select **Create and use**. Each device can hold up to 32 dictionaries.
2. On the computer, open **Enabled dictionaries**. Check one or more dictionaries to use by default and use the arrows to change their order. The first is the primary dictionary. The table shows its entries. When several are enabled, the button shows the count, for example **Using 2 dictionaries**.
3. Enter “Claire will join the meeting” in **Test run**. With both dictionaries enabled, the first one decides how to spell “Claire”. Swap their order to see the other result for the same sentence. Corrections from one dictionary are never corrected again by another.
4. Select a name at the top to change the primary dictionary. Selecting a checked dictionary moves it to the front. Selecting an unchecked one replaces the primary dictionary. Other checked dictionaries stay selected. You can also switch on **Home** or beside **After the dictionary** on **Rules**.

Use **Manage dictionaries** to rename, duplicate or delete a dictionary. The copy keeps the order and enabled entries. You can edit the two lists independently. Choose a replacement before deleting the primary dictionary. You always keep at least one.

Changes during a recording take effect on the next dictation. For automatic switching, open **Manage dictionaries → Choose by app**, then [choose dictionaries for that app](/recognition/scenes#choose-dictionaries-for-an-app). You can also open **Choose by app** from **Choose dictionaries for dictation**. Save any changes to your selection or order first.

The **Test scene** menu appears next to **Test run** once you enable a scene with its own dictionaries. It starts on **Default dictionaries**. Keep the same sentence and choose a scene to see how its dictionaries correct the text in their saved order. The test runs on your computer without using AI or changing your dictation settings.

### Edit and test entries <StatusTag status="building" />

When editing an entry on the computer, press Enter to confirm each heard-as form. Click a form to edit it, or the cross beside it to remove it. When adding an entry, **Save to** lets you choose another dictionary.

Drag the handle on the left to move an entry. Click a heard-as form to try it, or open **How matching works** and select **Try this example**. When deleting an entry, check the dictionary and spellings beside the row. Press Esc to cancel. If you delete an entry by mistake, **Undo** restores it to its original position.

When the phone recognises speech on its own, it uses its own dictionary. The computer's dictionary on the phone is read-only. [Backups](/dictation/history#backing-up-dictionaries-and-edits) can carry all your dictionaries.

## Replacement rules

The **Rules** page rewrites the final text, after AI polish, in the order of the list. Each rule has:

- a name;
- its type, **Plain text** or **Regular expression**;
- the replacement, which may be empty to delete the match;
- whether letter case must match.

Regular expressions use Rust syntax: groups can be referred to as `$1`, but look-around and back-references are not available. A rule that fails to compile is rejected when you save it.

Select **New rule** or press Ctrl N. Enter a name, the text to match and its replacement. Press Ctrl S to save or Esc to cancel. Ctrl F searches the names, patterns and replacements. Clear the search and select **All** to change the order with the arrows on the left.

Open **More rule actions** at the top right of the table to import or export rules. The files use TOML. The first rule below matches plain text and the second captures a number.

```toml
version = 1

[[rule]]
name = "git push"
kind = "literal"
pattern = "give it push"
replacement = "git push"

[[rule]]
name = "PR number"
kind = "regex"
pattern = '\bpr (\d+)'
replacement = "PR #$1"
case_sensitive = false
```

Importing either replaces the list or merges into it, matching rules by name. The rules list holds up to 200 rules.

Enter the recognised text in **Test run** below the table and select **Run** or press Ctrl Enter. Compare **After the dictionary** in the middle with **After the rules** on the right. To see what an unsaved change does, switch **Include the rule being edited** off and run the same text again. Run again whenever you change the text, dictionary or rules. The microphone stays off and nothing is inserted into another window.

The rules list points out three problems under the rule concerned: another rule finds the same text, so only the one higher in the list gets hits; two rules make opposite replacements, so text can be changed back; a rule turns the right spelling of a dictionary entry back into one of its heard-as forms, undoing the correction.

## Correct from the history

Open an entry in **History** and switch to the **Original** view: it shows the text as the recogniser wrote it, which is where misheard words are.

- Words AI polish already corrected have a dotted underline in the theme's colour; hovering shows the polished spelling, for example "Polished as “Voltip”". Selecting one opens a prefilled dictionary card. Changes the dictionary and the rules made are not included; if an entry or rule used on the record was deleted or changed later, Voltip can no longer tell which words AI polish changed, and the record shows no such underline.
- Words that are already the heard-as form of an entry have a solid green underline.
- Select any other misheard word and a toolbar appears above it: **Add to dictionary** (D) or **New rule** (R). Double-click selects a word. When the selection is longer than 64 characters or spans lines, **Add to dictionary** is unavailable and says why.

<ScreenFigure src="/screens/history-fix-en-light.webp" width="1440" height="900"
  alt="The Original view in History: a card is open under 维他命, a word with a dotted blue underline, and has it as Heard as and Voltip prefilled as Right spelling."
  caption="Selecting a word AI polish corrected: the right spelling comes from the polished text." />

The card opens under the selection, without leaving the page:

- **Heard as** is the selected text; **Right spelling** is prefilled from the polished text where possible, marked **From the polished text**, so Enter saves it.
- The card tells you what the change would affect, for example "Besides this one, 3 of the last 499 entries contain “维他命”"; **Show** lists a few of them. When some entries kept the word in their final text, the card warns that it may be correct there; it also warns about one-character forms.
- When the right spelling is already an entry, the card merges the heard-as form into it and the button reads **Add to “Voltip”**. When the form belongs to another entry, the card says so and cannot save.
- The top of the card switches to **Rule**: find and replace side by side, with a preview of the rule on this entry's final text.

In the **Compare** view, selecting a pair of changes AI polish made first asks which spelling is right: the polished one adds the original form to the dictionary; the original one (AI polish changed it wrongly) adds it as the right spelling, so AI polish keeps it from then on.

After saving, the bottom of the window shows "Added to the dictionary · Voltip"; **Undo** or Ctrl Z within 5 seconds takes it back. Saved history entries do not change; the dictionary and the rules apply to later dictations.

On the phone, choose **Fix recognition** in an entry: the original text shows word by word; tap a word to select it, tap another to extend the selection, then choose **Add to dictionary** or **New rule** at the bottom.

To let AI tools such as Claude Code or Codex analyse the history with your projects in mind and suggest entries, see [AI tools](/recognition/mcp).

## Suggestions

**Suggestions**, at the top of the Dictionary page, lists the spellings that were corrected in your recent history: what was recognised, the right spelling, how many times and when last, the most frequent first. The corrections come from three sources, and each row names its source:

- **Polish**: spellings AI polish corrected.
- **Your correction**: spellings you corrected in another app and gave to Voltip with [Learn from selection](#learn-from-selection). Errors that neither recognition nor polish got right can be learned this way.
- **Tracked**: with the experiment [Track your edits in the input field](#track-your-edits-in-the-input-field) on, spellings you corrected right in the input field.

Spellings the dictionary already corrects and pairs you ignored are left out. Voltip compares the recognised text, the polished text and your corrected text character by character; no AI is used and nothing is sent anywhere.

<ScreenFigure src="/screens/dictionary-suggestions-en-light.webp" width="1440" height="900"
  alt="Suggestions lists recognised and correct spellings, sources and counts. Select a suggestion to see its original sentence and choose which dictionary to save it in."
  caption="Compare the original sentence with the preview, then check the dictionary under Add to." />

Use **Search suggestions** to find a recognised or corrected spelling within the current filter. Changing the search or filter clears the selection for rows that disappear. **Select all** and **Ignore all** apply only to pairs still awaiting a decision in the current list.

- By default the list shows the **Suggested** pairs: those seen twice or more, and those you corrected (from **Your correction** or **Tracked**, even once). Choose **All** above the list to include the other pairs seen once. The number after **Suggestions** counts the pairs left to decide in the current view, and the line under the list says how many pairs are shown, how many entries carry your corrections, and how many pairs seen once are hidden.
- **Add to dictionary** adds the recognised spelling as a heard-as form: to the entry that already has the right spelling, or to a new entry. When a replacement rule would change the right spelling, or the spelling belongs to another entry, Voltip says why and saves nothing.
- **Ignore** keeps the pair off the list and moves it to **Ignored** below.
- Check several rows or **Select all** in the header to add or ignore several pairs at once. Pairs with the same right spelling go into one entry. Voltip explains why a pair cannot be added and lets you add the others.
- Select **Ignore all**, check the count and confirm to ignore the remaining pairs in the current list.
- After adding or ignoring, the row stays in place. Choose **Undo** to reverse the action. For a batch, **Undo** above the list reverses the whole batch. To undo an addition, do so before switching the primary dictionary or leaving the page. You can restore ignored pairs at any time from **Ignored**.
- Select a suggestion to see where the spelling occurred. Before you add it to the current dictionary, you can also check how many recent entries it would affect. Voltip warns when a single character could change other words by mistake.
- **Ignored (n)** lists the pairs you ignored, the most recent first, with when you ignored each. **Stop ignoring** puts a pair back among the suggestions. The list stays after you leave the page or restart Voltip.

Suggestions come from the history: while history is off, the view only says that history needs to be on; imported audio or video files are not compared, and a dictation with neither AI polish nor a correction of yours has nothing to compare. Chinese is compared character by character; when only one character changed, the pair listed takes the character next to it as well: when 非书 was corrected to 飞书, the pair listed is 非书 → 飞书. Suggestions are available on the computer only.

### Choose where to save suggestions <StatusTag status="building" />

**Suggestions** groups dictations by the primary dictionary in use when recording started. Select a suggestion or check several, then choose one dictionary under **Add to**. You can also select **New destination dictionary**. This only changes where you save these spellings. Your dictation settings and past entries stay the same.

Check the original sentence and the preview for that dictionary. For a batch, conflicts appear first and the button shows how many pairs can be added. For example, if one of four pairs conflicts, **Add 3 selected** saves the other three. You can choose another dictionary for the remaining pair. When viewing an entry in another dictionary, choose **Back to suggestions** to continue with the current list.

Saving to another dictionary leaves the original dictionary and its ignored pairs unchanged. The suggestion may appear again when you reopen the original dictionary. Choose **Ignore** there to stop seeing it.

## Learn from selection

After you correct a dictation in another app, you can give Voltip the corrected text: it notes the change and adds it to the suggestions.

1. Under **Settings → Speaking → Keys → More shortcuts and timing**, set a shortcut for **Learn from selection**. It is not set by default, and it must differ from the shortcuts for dictation, translation, the assistant, voice edit, copying the last result and [smart home commands](/dictation/smart-home).
2. When the inserted text has an error, correct it where it is, for example “I'm testing Quinn for max” to “I'm testing Qwen 4 max”.
3. Leave the cursor in the change, or select the corrected text, and press the shortcut. Selecting only the corrected words, the whole sentence, or several dictations in a row all work.
4. The overlay shows “Noted 1 change: Quinn for → Qwen 4”. **Add to dictionary** adds it at once, and you can undo it; **View** opens the suggestions. You can also leave it: the change stays among the suggestions, marked **Your correction**.

- Voltip reads the selection by copying it, and puts the clipboard back afterwards. Through the system's accessibility interface it also reads the field and keeps up to 200 characters before and after the cursor, within its paragraph, to find the dictation (how it reads: [Privacy](/privacy#learn-from-selection)). In a terminal it reads nothing and presses no key; password fields, remote desktops and virtual machines are not read through the accessibility interface, only the selection is copied.
- Voltip looks for the dictation at the cursor among your last 50 dictations; other dictations in the same paragraph are left alone. When the field cannot be read (some apps cannot be, or the read takes too long), only the selection is compared: then select the unchanged words around your change too.
- When none matches, the selection is the same as what was dictated, or nothing is selected and nothing near the cursor can be read, the overlay says so.
- The corrected text is kept with that history entry: its details gain a **Later corrected to** line, and **Remove** deletes it. Learn from selection needs the history to be on.
- When a change has a spelling of one character or one or two letters, the overlay offers **View** only: check what it would change on the dictionary page before adding it.
- The overlay stays for 8 seconds, counted again after each button, and goes when the next dictation starts. While a dictation's result card is on screen, it appears after the card is closed.
- In a pure Wayland session, bind a shortcut to the command `voltip-desktop --learn-selection` in the system settings.
- Learn from selection is available on the computer only.

### Learn in the current app <StatusTag status="building" />

Press the shortcut in the window where you corrected the text. Voltip matches the app and window title to a [scene](/recognition/scenes#choose-dictionaries-for-an-app) as it does for dictation. If that scene specifies several dictionaries, Voltip uses the first one still available. If the scene has no dictionary selection or no scene matches, Voltip uses the default primary dictionary.

Voltip looks for the original sentence in the last 50 dictations for that dictionary and checks its entries and ignored pairs. **Add to dictionary** in the overlay and **Undo** both apply to that dictionary. To choose another destination, use **Suggestions**.

If all linked dictionaries have been deleted, Voltip stops before reading the selection and reports that it cannot find the dictation. Choose dictionaries for the scene again. If you change a dictionary or scene while Voltip is checking the correction, return to the original window and press the shortcut again.

## Track your edits in the input field

This is an experiment, off by default. With it on, no shortcut is needed: after a dictation is written into an input field, the words you correct in that field are noted and added to the suggestions.

1. Under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**, turn on **Track your edits in the input field**. It needs both **Check that the text was written** and the history to be on; while either is off, the line below the switch says why, and the switch cannot be turned on.
2. Dictate as usual, into the input field of Notepad, a web page or another app.
3. Before you send or leave, correct the misrecognised words right in the field, for example 千问四 to Qwen 4.
4. Pause for about a second, or send. Voltip shows nothing; the suggestions gain 千问四 → Qwen 4, marked **Tracked**, and it goes into the dictionary only when you choose **Add to dictionary**.

- Voltip reads only the field the dictation was written into, keeps up to 200 characters before and after the cursor within its paragraph each time (and the selected text, when you have selected some), and keeps only the changes within the dictation; text you type before or after it is not a change. How it reads: [Privacy](/privacy#track-your-edits-in-the-input-field).
- Tracking stops when the next dictation starts (a home command does not count), the focus leaves the field, the field is emptied after sending or the dictation's text is deleted, nothing changes for 2 minutes, 10 minutes after the text was written, text from the phone or from the history is pasted, or when you turn off this switch, **Check that the text was written** or the history.
- A half-typed word or pinyin still in the input method is not noted: a change counts once it has stayed for a second. When you correct the dictation's first or last word, pause before you type on: if you type on at once with no punctuation in between, Voltip may not tell where your correction ends and may not note it. If you send within half a second of the change, it may not be noted. A change of more than half of the dictation counts as a rewrite and is not noted. When the cursor moves to another paragraph, what is there is not taken for a change of the dictation.
- Changes the app makes by itself (some apps capitalise the first letter of a sentence, for example) are not taken for yours.
- The corrected text is kept with that history entry: its details show **Later corrected to · Edited in the input field**, and **Remove** deletes it and stops tracking that entry. A correction you made with Learn from selection is never replaced.
- Fields that cannot be read are not tracked, such as WeCom, remote desktops, terminals and password fields, and neither are fields where Voltip cannot confirm that the text arrived, such as Word. On Linux, apps built on Chromium can usually not be read, and a pure Wayland session cannot use it. Dictations with a line break or close to 200 characters long (more than 192) are not tracked.
- Tracking your edits is available on the computer only.

## Simplified and Traditional Chinese

Under **Settings → Speaking → Language and text**, set **Chinese script** to **Simplified** (default), **Traditional** or **As recognised**. The script is converted right after recognition, so the dictionary matches the characters you chose.
