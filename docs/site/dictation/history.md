---
description: The dictation history on your computer, what each entry shows, importing audio or video files and exporting their subtitles, recognising or polishing again, how much is kept, the statistics on the home page, and backing up and moving to another computer.
---

# History

Every dictation, translation, exchange with the assistant, voice edit and text sent from a paired phone, every copy a phone uploads of what it transcribed on its own, and every [audio or video file imported](#import-audio-or-video) on the computer, is listed on the **History** page. The history is stored on your computer; paired phones can read it, see [The computer's history and settings](/phone/#the-computer-s-history-and-settings).

On the home page, **Recent** groups the latest entries by date. The available space in the window determines how many entries appear, up to 30. After expanding a long entry, scroll within the list to read the full text. Each entry shows the app icon and name when Voltip can identify the app. Check the status beside the time for **Inserted**, **Copied to clipboard** or **Not inserted**.

- Click the app icon, name, text or arrow at the end of the row to expand the entry on the home page. Click again to collapse it. Expanding another entry closes the previous one.
- At the bottom of an expanded entry, you can copy, paste, star or delete the result. For dictations and spoken translations, you can also polish the result again with the current preset. When the entry is collapsed, use **More actions**.
- To compare the original text with the result or check processing details, click the **Open in the history** icon at the end of the row. If the entry is expanded, the same button appears at the bottom of the entry. Choose **All history** to find earlier entries.
- If the text did not reach the field, choose **Paste again** to send it to the previous window. Above **Recent**, you can [retry or clear](#recognise-or-polish-again) the three most recent recordings that could not be recognised.

Press <kbd>Ctrl</kbd> <kbd>H</kbd> in the main Voltip window to open History. On a Mac, use <kbd>Control</kbd> <kbd>H</kbd> too. macOS uses <kbd>⌘</kbd> <kbd>H</kbd> to hide the current app. In the list, press <kbd>↑</kbd> or <kbd>↓</kbd> to change entries and <kbd>Enter</kbd> to move to the text. From there, press <kbd>Esc</kbd> to return to the selected row.

## What an entry shows

Select an entry to see the app's [icon](/privacy#application-icons), name and insertion status at the top of the details. If the text was only copied to the clipboard, the reason appears below it. A paste that Voltip knows did not reach the field is marked **Not inserted**. If Voltip cannot tell, expand **Entry information** and look under **Result** for **Not confirmed as written**. See [Checking that the text arrived](/dictation/output#checking-that-the-text-arrived).

For a dictation, select **Original** for the recognised text or **Polished** for the version that AI polish produced. If polish did not run, the second tab is **Result**. Select **Compare** to read both versions together. Removed text is crossed out and additions are highlighted. Click a selectable pair of changes to choose the correct spelling and add it to your dictionary. Very long entries may show both texts without marking individual changes.

A spoken translation shows the recognised text, the translation and its target language. A translation of selected text shows the selection and its translation together. Assistant entries show the question and answer and say when the answer replaced a selection. Voice edits show the instruction and the rewritten text.

On your computer, you can also check these details.

- **Processing details** shows how much time went to speech recognition and to AI polish, translation, answering or voice editing. Each segment of the bar has a row with its model, time and percentage. The total stays visible when you collapse the section. It counts only recognition and AI processing. When a full timeline is available, it lists other steps such as recording and insertion separately.
- Expand **Entry information** to check the models, providers, [polish preset](/recognition/polish#presets), [scene](/recognition/scenes) and insertion result. If a local model switched to the processor after a graphics card error, **Recognised on** explains why. If a [fallback model](/recognition/cloud#when-a-model-s-quota-runs-out) took over, the entry says whether the selected model failed or ran out of quota.
- The dictionary corrections and replacement rules applied to the entry appear below the text.

From an entry you can:

- copy it, or paste it into the window you used before (see [Where the text goes](/dictation/output#copy-or-paste-a-result-again));
- star it, so that it is easy to find;
- select a misheard word in the original text and add it to the [dictionary](/recognition/dictionary) or create a rule, see [Correct from the history](/recognition/dictionary#correct-from-the-history);
- recognise it again while its recording is still kept, or polish it again when AI polish failed, see [Recognise or polish again](#recognise-or-polish-again);
- delete it.

The search box finds text, apps, scenes, models and the names of imported files, and works together with the filters. There are two of them, and they work at the same time: on the left the time range (all time, today, this week, this month, the last 7 or 30 days), on the right what is shown of it: everything, starred entries, entries whose text was not inserted (pastes that Voltip found did not arrive included), translations or the assistant's entries. After a search or a filter the list starts again at its first page, and the foot of the list shows how many entries were found.

On the computer the list is shown in pages. Choose 10, 20, 50, 100 or 200 entries per page at the foot of the list (10 at first; the page remembers your choice) and move between pages with the buttons beside it. A new dictation does not change the page you are on. The list and the details of the selected entry fill the window's height side by side, and each scrolls on its own when it holds more; another page starts at the top of the list. On a phone the list shows 100 entries at a time; scroll to the end, or tap **Load more**, to see the next ones.

## Long recordings

An entry recorded for longer than 2 minutes or with more than 2,000 characters, and an [imported audio or video file](#import-audio-or-video), has two more tools in its detail:

- **Process with a polish preset**: choose a preset and select **Process**. The text is processed in parts of up to 1,500 characters, cut at sentence ends; the progress is shown and you can cancel. The result is saved as a processed text beside the original, which stays as it is, and appears under **Processed**. With **Key points**, the points of all parts are summarised once more when they fit one request. It uses your AI service, one request per part, so a long text takes a while and uses several requests of the service's quota.
- **Export subtitles (SRT)** and **Export text (TXT)**: choose where to save the file. Subtitles follow the segments of the recording, with at most 20 Chinese or 42 Latin characters per line. The text export uses the processed text when there is one.

## Editing on a phone <StatusTag status="building" />

After you [edit a transcript](/phone/#edit-a-transcript) on Android, you can search your saved edits in history. Drafts stay out of search results. Copy and share use the version on screen. For a long recording with a saved edit, text export also uses the selected version. Subtitle export keeps the original segments and timing. Deleting the entry also deletes its edit and any unfinished draft.

## Import audio or video

On the computer you can import audio and video files into the history, such as a meeting recording, a lecture video or an interview. Voltip recognises the sound in the file (of a video, its audio track only) and saves each file as one entry, which you can export as subtitles (SRT) and text (TXT). The original files are only read, never changed or deleted.

1. On the **History** page, select **Import audio or video** and choose one or more files, or drop the files on the **History** page.
2. In the dialog, choose the speech model and the language. For AI polish, turn on **AI polish** and choose the polish model.
3. Select **Import**.

<ScreenFigure src="/screens/history-import-en-light.webp" width="1440" height="900"
  alt="The Import audio or video dialog on the History page: two files, team-sync.mp4 and interview.m4a; the speech model Groq · whisper-large-v3-turbo, the language Auto-detect, AI polish on with the polish model Groq · qwen3.8-27b, and the note that imports use only local models and services you set up yourself."
  caption="The lists hold the local models you have downloaded, the cloud providers you entered your own key for, and Ollama or a custom endpoint you set up." />

- **Formats**: WAV, MP3, AAC, M4A, FLAC, Ogg (Vorbis, Opus), MP4, MOV, MKV and WebM. Of a file with several audio tracks, the default track is recognised. AC-3, DTS and some other codecs are not supported; Voltip names the codec the file uses.
- **Models**: an import uses only a local model you have downloaded, a cloud provider with your own API key, or a service you set up yourself, with or without a key: Ollama, or a custom endpoint such as a vLLM server on your network. It never uses the built-in service, so it does not count toward the built-in service's usage. The models you choose are used for that import only; the settings stay as they are. When there is no model to use, the dialog offers **Manage speech models** or **Manage polish and answer models**.
- **Recognition and polish**: the file is recognised in segments of 3 to 15 seconds cut at pauses, and a segment that fails is tried once more. With AI polish on, each segment is polished once the file is recognised; a segment whose polish fails keeps its recognised text.
- **The import list**: files are imported one after another, and the top of the **History** page lists each one with where it is and its progress. A file waiting or being imported can be cancelled with **Cancel**, and then nothing is saved; a file that failed can be retried with **Retry**, which goes on from the first unfinished segment when recognition stopped half-way; a finished file has **View entry**. Closing Voltip clears the import list; the original files are not affected.
- **Dictation comes first**: you can dictate while files are imported. The import pauses during the dictation and goes on after it.
- An imported entry carries an **Imported** mark and the file's name, and does not count in the [statistics](#statistics). Importing needs the history turned on.

When you export an imported entry, the file name offered is the original file's. When its segments were polished, **Subtitle text** chooses **Polished** (the default) or **Recognised** for the subtitles. Both have exactly the same times, in step with the original file.

## Recognise or polish again

When recognition or AI polish fails, there is no need to record again. By default Voltip keeps the recordings of your latest 20 dictations and translations on this computer, including those recorded on a phone used as a microphone; recordings made for the assistant or a voice edit are not kept. A recording longer than 2 minutes, such as a meeting, is saved compressed while you record, and kept when you cancel it as well. If Voltip closes unexpectedly during a recording, the next start recovers what was recorded, missing at most the last few seconds.

- **Recordings not recognised**: recordings whose recognition failed or that were cancelled, and those Voltip closed on while recording or processing them, are listed under **Recordings not recognised** on the **History** page, with when and for how long they were recorded, the app they were recorded in and the reason; the newest three are also listed on the home page, with **View all** and their number when there are more. Select **Recognise again** and Voltip recognises the recording again with the [scene](/recognition/scenes) of the app it was recorded in, a recording longer than 2 minutes in segments as well; a translation is translated again. The text is saved as a new entry and copied to the clipboard, and it is not inserted into the current window. Select **Delete recording** for a recording you no longer need; **Clear** deletes all the recordings not recognised, after asking.
- **Other models**: **Recognise again with**, above the list, chooses the speech model (a model of a provider that is set up, or a local model you have downloaded) and the AI polish model the recordings are recognised again with, or **No polish**. The models you choose are used only for recognising again; the settings stay as they are, and with nothing chosen the current settings are used.
- **Recognise again from an entry's details**: while an entry's recording is still kept, its details show **This dictation's recording is still kept on this computer** and **Recognise again**, with the same choice of models. For example, when the result was not what you said, choose another speech model and recognise it again.
- **Polish again**: when the AI polish request fails, the dictation inserts the recognised text and the details say why. With an AI service set up, **Polish again** appears next to the reason: it polishes the text again with the preset of the entry's scene (the current preset when there is no scene) and saves the result as a processed text, under **Processed**; the original stays as it is.

The overlay says so as well: when no text was recognised and the recording was kept, it shows **Recording kept to try again**; when the recording is kept after you cancel, it shows **Cancelled · recording kept**.

### Dictionaries for saved recordings <StatusTag status="building" />

If the [scene](/recognition/scenes#choose-dictionaries-for-an-app) specified dictionaries when you recorded, **Recognise again** and [Test with the newest recording](/recognition/cloud#test-recognition) use their latest entries in the original order. Voltip skips any dictionaries you have deleted or unlinked. Dictionaries added to the scene later stay out of that recording.

For example, say the Coding scene used “Developer terms” and “Team names”. If you unlink “Team names”, recognising that recording again uses only “Developer terms”. If you turn off or delete the original scene, or none of its original dictionaries remain available, recognition uses no personal terms.

For recordings kept by an earlier version, Voltip checks the related history entry for the original scene and uses the dictionaries still linked to it. Without that information, it matches the app you recorded in to a scene.

**Process with a polish preset** also looks at the recording and scene linked to the entry when choosing dictionaries. It uses the preset you select to process the text.

## How much is kept

Under **Settings → Privacy and data**:

- **Keep the latest** sets how many entries are kept: 500, 2,000, 5,000, 10,000 or 20,000. A new installation keeps 20,000, which is also the maximum. Older entries are removed.
- Updating does not change this setting: if it was 500, it stays 500 until you choose a larger number.
- History can be turned off. Nothing new is recorded; what is already there stays until you clear it.
- **Clear history** deletes all entries and the kept recordings, after a confirmation.

**Recordings**, on the same page, sets how many recordings are kept for [recognising again](#recognise-or-polish-again):

- **Keep recordings on this computer** is on by default and needs **Keep dictation history** on as well. Turning it off deletes the kept recordings.
- **Keep at most**: 5, 10, 20, 50, 100 or 200 recordings, 20 by default. **Use at most**: 50 MB to 10 GB, 200 MB by default. Past either limit, the oldest recordings are deleted. A recording of up to 2 minutes takes about 1.9 MB a minute; a longer one is compressed to about 10 MB an hour.
- **Delete recordings** deletes every kept recording after a confirmation; the text in the history stays.
- Deleting an entry deletes its recording too. Recordings are not synced to phones and not included in backups.

## Statistics

**On this device** on the home page counts the dictations and spoken translations saved in your history. Choose **Today**, **7 days**, **30 days** or **All**. Voltip starts with **All** and remembers your choice.

When there's enough vertical space, each of the five figures has its own row, with the label on the left and the value on the right. In shorter windows, the four figures below **Time saved** appear in two columns.

- **Time saved** shows the total for the selected period. The chart shows hourly totals for **Today**, daily totals for **7 days** and **30 days**, and up to 12 months for **All**. The total for **All** includes older entries too. Point to a bar to see the period and the amount saved.
- **Time spoken** and **Text entered**: how long you spoke, and how many characters were recognised.
- **Average speed**: characters per minute; it appears once the period has 30 seconds of speech.
- **Dictations**: how many there were. Click the number to see those entries on the **History** page.

Time saved is the time spoken × 1.9. The factor comes from Ruan et al., 2016 (arXiv:1608.07323): in their experiments, speaking was about 2.9 times as fast as typing on a phone, in English (153 against 52 words per minute) and in Chinese (123 against 43 characters per minute). Typing the same text takes about 2.9 times as long as saying it, which saves 1.9 times the time spoken. **How it is calculated**, next to **Time saved**, shows the same explanation.

Only what is kept in the history counts. The assistant's entries, voice edits, text or clipboard content sent from the phone, and imported audio or video files do not; a recording made on the phone and recognised on this computer does, and so does a copy a phone uploads of what it transcribed on its own.

## Backup and moving to another computer

Under **Settings → Privacy and data**, **Backup** exports what is on this computer into one backup file, to keep as a backup or to move to another computer.

A backup contains:

- the whole history. The statistics on the home page, such as the time saved, are worked out from it, so they come back with it;
- the dictionary, the rules, the scenes (with the settings of the built-in scenes) and your own polish presets.

For [voice edits](/dictation/voice-edit#voice-edit) of more than 2,000 characters, the backup keeps the instruction and rewrite only. Save the original selection separately if you need it before replacing local history from a backup.

A backup does not contain settings, API keys, paired devices or local models. On the new computer, choose the speech model and the polish model again, enter your keys and pair your phone.

### Export a backup

1. Open **Settings → Privacy and data** and select **Export…** under **Backup**.
2. Choose where to save the file. Its name is **Voltip backup** and the date, with the extension `.voltip-backup`.

The backup file is not encrypted and its dictations can be read as they are: keep it as safe as the history itself.

### Import a backup

1. On the other computer, install Voltip, open **Settings → Privacy and data**, select **Import…** under **Backup** and choose the backup file.
2. Voltip shows the device the backup comes from, when it was made and how many items each part holds; nothing has changed yet. Choose the parts to import and how:
   - **Merge** keeps what is on this computer and adds what is new in the backup. Entries already here, dictionary entries with the same spelling, and rules, scenes and presets with a name already in use are skipped, as is anything past a limit (500 dictionary entries, 200 rules, 50 scenes, 30 presets of your own). Built-in scenes keep this computer's settings.
   - **Replace** deletes what this computer has in the chosen parts and puts the backup's content in its place. Before replacing, Voltip makes an automatic backup of what is here; see [Automatic backups](#automatic-backups).
3. Select **Import** (**Replace** when replacing). Voltip then lists, part by part, how many items it imported, and how many it skipped and why.

The history keeps as many entries as **Keep the latest** allows; the older ones beyond that are not kept. To import the whole history, set **Keep the latest** high enough first.

Between operating systems the same app has a different identifier, so choose the apps of your own scenes again; the default apps of the built-in scenes switch to the new system's.

When the chosen file is not a Voltip backup, is damaged, was made by a newer version of Voltip or is larger than 512 MB, Voltip says why and imports nothing.

### Backing up dictionaries and edits <StatusTag status="building" />

Backups include all [dictionary profiles](/recognition/dictionary#dictionary-profiles) and the order of enabled dictionaries. Merging keeps this device's selection and order and skips duplicate entries within the same dictionary. If two distinct dictionaries have the same name, the imported name gets a number. Replacing restores the dictionaries and selection from the backup. An older single-dictionary backup updates only the primary dictionary.

A history backup includes saved edits. Unfinished drafts stay on the original device. Keep the backup file private.

### Automatic backups

Voltip also backs up the same content on its own, at three moments:

- **Every week**: one backup every 7 days. To stop it, turn off **Back up every week** under **Settings → Privacy and data → Backup → Automatic backups and keys**.
- **Before an update installs**: when this backup cannot be written, the update goes ahead anyway, and the home page says so after the next start.
- **Before an import replaces data**: when this backup cannot be written, nothing is replaced. An import cannot replace data while a dictation is running; try again when it has ended.

The backups before an update and before a replacing import cannot be turned off. The first update to a version with automatic backups makes no backup before it installs, because the version being replaced does not have them; with weekly backups on, the new version makes one about a minute after it starts.

Automatic backups are saved in the `backups` folder of Voltip's data folder ([where that is](/guide/updates#where-your-data-is-kept)). To save them elsewhere, select **Change…** under **Automatic backup location**; Voltip first checks that it can write to the chosen folder. Backups already in the previous folder stay where they are. **Open folder** shows the backup files, and **Restore default location** goes back to the `backups` folder.

In a synced folder, the backups are kept even if this computer breaks, is lost or is reinstalled. Voltip does not sync data between computers: to move to another computer, import a backup there (see [Backup and moving to another computer](#backup-and-moving-to-another-computer)). Several computers can use the same folder. The name of each automatic backup ends with the tag of the computer that made it, and each computer manages only its own: it keeps its own latest 5 and leaves the other computers' backups as they are. This computer's tag is shown under **Automatic backup location**.

Each computer keeps only its own latest 5 automatic backups and deletes its older ones. Backups you export yourself are never deleted, even in the same folder. **Latest automatic backup** shows when this computer's newest one was made and why.

An automatic backup is the same kind of file as an exported one. To restore from it, select **Import…** and choose it; the file dialog opens in the automatic backup folder. After a replacing import, Voltip shows where the backup made before it was saved. Backup files are not encrypted: in a synced folder, they are uploaded with it.
