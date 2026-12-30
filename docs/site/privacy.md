---
description: What Voltip sends where in each mode, where it keeps keys and history, and what the feedback dialog sends.
---

# Privacy

What leaves your computer depends on the services you choose. The home page and the Speech models page always show which recognition service is in use.

## Recognition

| Mode | What is sent | Where to |
| --- | --- | --- |
| Local model | Nothing | — |
| Built-in service | The recording, and your dictionary's correct spellings as a hint; for a smart home command, also up to 200 names from Home Assistant | The built-in service run by the Voltip project |
| Cloud provider | The recording, the model name, your key, and your dictionary's correct spellings as a hint; for a smart home command, also up to 200 names from Home Assistant when the provider takes a glossary or hotwords | The provider you chose, and no one else |
| The phone on its own | The recording, and the correct spellings from the phone's dictionary as a hint | The built-in service run by the Voltip project, or the provider you chose on the phone |

With the built-in service and **Provider's live text** on (the default), what you said last (up to about 20 seconds) is sent every quarter of a second to a second while you speak, and when you pause, to show and correct the words in the overlay. Voltip connects to the built-in service as the recording starts; that step sends nothing of the recording. With **Provider's live text** off (**Settings → Speaking → Language and text → Live preview**), the built-in service gets no preview requests: with the **All at once** output mode, a recording of up to 2 minutes is sent only when it ends; with **While you speak** or **Type as you speak**, it receives each sentence when it ends (at a pause of about 1.2 seconds, or once the sentence reaches 20 seconds) and the last one when the recording ends. Where a [scene](/recognition/scenes) sets an output mode for an app, that mode decides what is sent in that app. Recordings longer than 2 minutes are recognised in segments while you record (see [Recording length](/dictation/shortcuts#recording-length)): once a recording passes 2 minutes, its segments go to the recognition service while you record, also with **All at once**. If you cancel a dictation, whatever was sent before has already reached the built-in service. With a provider's realtime model, such as Alibaba Cloud Model Studio's, the recording goes to that provider continuously while you speak, whichever live preview switches are on; nothing more is sent once you cancel. To send the recording only when it ends, choose a model that recognises whole recordings and set **Longest recording** under **Settings → Speaking → Microphone and recording** to 1 or 2 minutes; with the built-in service, also turn **Provider's live text** off and make sure dictation runs as **All at once**: the output mode under **Settings → Speaking → Inserting text** is **All at once**, and each scene's output mode is **All at once** or **Follow global**. **Local model preview** runs on this computer and sends nothing.

With **Use other models when the quota runs out** turned on, the recording goes to the provider of the next model in the list once the selected model's quota is used up, and so does the text for AI polish. While a fallback model stands in for the built-in service after its quota is used up, nothing is sent sentence by sentence or for the overlay while you speak: a recording of up to 2 minutes goes to the fallback model's provider only when it ends. If the quota runs out during a recording, the rest of that recording's sentences and previews still go to the fallback model's provider while you speak. While it is on, the note on what is sent, on the **Speech models** and **Polish and answer models** pages of the computer and the phone, names these providers.

With a local model, the only network use is downloading the model file, which is verified against a SHA-256 hash.

## AI polish, translation and the assistant

When AI polish is on, the recognised text is sent to the AI service in use: the built-in service [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027), or the one you set up; with fallback models turned on, it can also go to the providers in your list. Audio is never sent to it. The other features that use the AI service send it only what they need, when you start them:

- a [translation](/dictation/shortcuts#three-ways-to-speak): the recognised text;
- [Translate selection](/dictation/shortcuts#translate-selected-text): the text you have selected;
- the [assistant](/dictation/voice-edit): your question or instruction, and the text you have selected, if any;
- the [voice edit shortcut](/dictation/voice-edit#a-separate-voice-edit-shortcut): the selected text and your instruction.

The request can also include:

- the name of the app you are dictating into — on by default, can be turned off;
- the window title — off by default;
- the extra instructions of the scene that applies, for AI polish and translations only;
- your dictionary's correct spellings, except with the assistant and **Translate selection**.

The switches are under **Settings → Privacy and data**, in **Context sent to AI**. With AI polish off, or in the **Type as you speak** output mode, no text is sent for polishing; translations, voice edits and what you ask the assistant are sent when you start one.

Your own AI service receives the full transcript or selection even when it exceeds 2,000 characters; the built-in service receives at most 2,000 characters in one request. With history on, a long selection that was replaced is kept in local history only. Copies synced to your phone and new backups include the instruction and rewrite, which may contain parts of the original.

With Google AI Studio and a key on its free tier, Google may use the text it receives to improve its products, as its terms for unpaid services say; a key from a Google Cloud project with billing turned on is not used that way.

## The built-in service

The apps use the built-in service for speech recognition and, [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027), for AI polish, translation, and the assistant's answers and voice edits. After that, AI polish requests reach it only from the [try page](#try-it-online).

The built-in service's server keeps a record of each request: the time, your IP address, whether it was recognition or an AI polish request (for these, which of its models the text was sent to), whether it succeeded, how large it was and how long it took, and the app name and version the app sends with it. It does not keep the recording or the text.

The records are kept for 30 days. They are used to limit how many requests one address can make, so that no single address uses up the shared service, and to count how much the service is used; after that only daily totals without IP addresses are kept. Over the limit, the built-in service answers that it is busy. People who share one internet connection, for example in an office, share the limit.

The built-in service also counts each device's use by day (see [Built-in usage](/recognition/cloud#built-in-usage)). For that, Voltip generates a device number at random when a device first uses the service and sends it with its requests to the built-in service, never to other providers. The device number has nothing to do with the device identity used for pairing; it is not included in backups and not synced to other devices. The built-in service keeps, by device number and day, how long the device's recognition ran that day and how many AI polishes it made (a translation, a use of the assistant and a voice edit count as one each), for the daily limits and for counting usage; its statistics use one number per device, without the device number or the IP address. Versions 0.1.9 and earlier send no device number and are counted by IP address. Voltip keeps its own record of the last 35 days on the device (how long each provider recognised and how many polishes it made, without recordings or text) for the **Usage** page.

From the official Voltip packages on, the app also tells the built-in service's verification service which version of an official build it is, and receives a device credential valid for one hour. It sends the credential when it connects to the built-in relay and with its requests to the built-in service, never to a relay you set up yourself or to other providers. The verification service records the device number above, the app version and platform it proved, and when the device first registered and last renewed its credential. To limit how many new devices one address registers a day, it counts them by a salted hash of the IP address, kept for 2 days; the IP address itself is not stored. No account is needed. The device keeps a device secret in the system keychain to renew its credential.

## Try it online

The [try page](/guide/try) on this website sends what you record or upload to the built-in service for recognition, and the text you polish to the built-in service for AI polish. The built-in service keeps the same record of these requests as of the app's, with your IP address, and does not keep the recording or the text. To keep the page's limits, the website counts your requests under a one-way hash of your IP address; the counts are removed after the hour they cover. Before you start, Cloudflare Turnstile checks that a person is using the page, under Cloudflare's privacy policy. After the check, your browser keeps a cookie for 30 minutes so that the check is not repeated; the page keeps nothing else.

## The microphone and system audio

The microphone is open only while you record, or for the 15 seconds of a microphone test. System audio is recorded only during a recording with it chosen as the source. Voltip does not listen in the background.

With the [floating bubble](/phone/#floating-bubble) on, Voltip shows a talk button over other apps as a foreground service, with a notification that closes it always in the shade. The microphone opens only while you hold or tap the bubble to record; the result is copied to the phone's clipboard, and the bubble does not read the clipboard.

[One-gesture paste](/phone/#one-gesture-paste) and [Direct paste](/phone/#direct-paste) are optional. Both need your agreement in the app and Voltip's paste service turned on in Android's Accessibility settings. Voltip checks which app and window the focused field belongs to. With only one-gesture paste on, it checks when you first swipe to the paste position. With Direct paste on, it checks when recording begins, even if both switches are on. When the text is ready, Voltip first copies it to the clipboard and, if the same field still has focus, asks that field to paste it once. The service does not follow what you do in other apps, does not read the text in fields and skips password fields. The app, window and field identifiers used to verify the target stay in the phone's memory for that recording only. Voltip never writes them to a file or uploads them. You can turn the service off in Android's Accessibility settings at any time.

While a recording longer than 2 minutes runs, its audio is written to a file in Voltip's data folder so that it can be recognised in segments; the file is deleted when the recording ends. With **Keep recordings on this computer** on, a compressed copy is written as well and moves into the recording cache when the recording ends; if Voltip was closed during the recording, the next start completes the copy from what was recorded and moves it into the recording cache. With it off, the files a closed recording left are deleted at the next start.

With **Keep recordings on this computer** on (the default), the recordings of dictations and translations are kept in Voltip's data folder, those longer than 2 minutes compressed, so that they can be [recognised again](/dictation/history#recognise-or-polish-again) when recognition or polish fails. Voltip keeps as many as the settings allow (20 recordings and 200 MB by default) and deletes the oldest past that. They stay on this computer: they are not synced to phones, not included in backups, and [AI tools](/recognition/mcp) cannot read them. Turn them off or delete them under **Settings → Privacy and data**, in **Recordings**; turning them off deletes the kept recordings, and deleting an entry or clearing the history deletes its recordings too.

### Automatic paste result on the phone

To let you [check the automatic paste result](/phone/#check-the-automatic-paste-result), Voltip keeps the last action's status in the phone's memory, such as whether it sent a paste request. The status contains no dictated text, text from the field or identifiers for the app, window or field. Voltip does not write this status to a file, sync it or upload it automatically. Starting another recording with the bubble or turning the bubble off clears it. You can separately choose whether to include a [bubble paste log](#bubble-paste-log) with feedback.

## The input field after a paste

To check that a paste arrived, Voltip reads the input field that has the focus on this computer right before and right after the paste, and compares its length, the caret and the selection, the selected text and up to 64 characters before the caret. To get them it may read more: on Windows, and in fields that only give their whole content, Voltip reads all of the field's text (up to about a million characters; longer text is not read) and works these out from it. What it reads stays in memory for the moment of the paste and is then discarded; it is never saved, uploaded or written to the log, which records only the outcome, how long the check took and the app's identifier. Password fields, terminals and remote desktops are not read, nor is a field when Voltip cannot tell which app the text went to. Switch the check off with **Check that the text was written** under **Settings → Speaking → Inserting text → Clipboard, insert check and notices**; see [Checking that the text arrived](/dictation/output#checking-that-the-text-arrived).

## Learn from selection

Only when you press the **Learn from selection** shortcut (or run `voltip-desktop --learn-selection`) does Voltip read the text selected in the app in front, once: it presses the copy keys, reads the selection from the clipboard and puts the clipboard back as it was; while it reads, other programs that read the clipboard (a clipboard manager, for example) may see the text. Through the system's accessibility interface it also reads the field and keeps up to 200 characters before and after the cursor, within its paragraph, to find the dictation; when that cannot be read, only the selection is used. As with the insert check above, on Windows the field's whole text is read first, and a field that only gives its whole value is read whole, before the part is cut out. In a terminal nothing is read and no key is pressed; password fields, remote desktops and virtual machines are not read through the accessibility interface, though the selection is still copied as above; a selection of more than 8000 characters is not used. The selection and the text kept around it are compared in memory on this computer with your last 50 dictations only, then dropped, sent to no service and never to AI; the log records only the outcome, how many entries and how many characters. When it corrects a dictation, the corrected text of that dictation is kept in its history entry: it is backed up and synced to paired phones with the history, deleted with the entry or when the history is cleared, and can be removed on its own in the entry's details. With the history off, nothing is read or kept. See [Learn from selection](/recognition/dictionary#learn-from-selection).

## Track your edits in the input field

This is an experiment, off by default. With it on, once a dictation was written into an input field and Voltip confirmed it, Voltip reads that field again and again for a while: only that one field, checking before each read that it still has the focus, and keeping up to 200 characters before and after the cursor within its paragraph each time, plus the selected text when you have selected some (up to 8,192 characters, across paragraphs), read the way the insert check above reads (on Windows the whole field is read first and cut down). Reading lasts 10 minutes at most, and stops when the next dictation starts, the focus leaves the field, the dictation's text disappears from it, nothing changes for 2 minutes, or text from the phone or from the history is pasted; it also stops at once when the field cannot be read. Password fields, terminals, remote desktops and virtual machines are not read. What is read stays in memory and is compared with that dictation on this computer only: it is not logged, not sent to any service, and no AI is used; the log records only when tracking started, why it stopped and how many reads it made. Only the corrected text within the dictation is kept in its history entry, the same way as a correction from Learn from selection: backed up and synced to paired phones with the history, deleted with the entry or when the history is cleared, and removable on its own in the entry's details. See [Track your edits in the input field](/recognition/dictionary#track-your-edits-in-the-input-field).

## The local service

When the [local service](/recognition/service) is on, programs on this computer that have its access token can send recordings to Voltip. Each recording is processed like a dictation with the same settings: it goes to the recognition service in use, and its text to the AI service when AI polish applies. While a request is processed, its audio is kept in a temporary file in Voltip's data folder, which is deleted when the request ends. Requests are not added to the history, and the service's log records durations and the models used, never the text or the audio.

## AI tools

With [AI tools](/recognition/mcp) turned on, AI tools on this computer that hold its access token can read what you allowed: by default only the dictionary, the rules and the words AI polish replaced (with 12 characters on each side of each hit); only when you also allow **Full history** can they read the original and polished text of every entry in the period you chose. Whatever an AI tool reads is sent to the model service it uses and may stay in its conversation history. Voltip records which tool read or changed what, when and how many items, never the text itself. The server is off by default and accepts connections from this computer only.

## Smart home

With [smart home](/dictation/smart-home) set up, the smart home shortcut records a command, and the recording goes to the recognition service in use, as for a dictation. The recognised text goes only to your own Home Assistant, at the address you entered. An address on your local network is always reached directly, never through a proxy; with `http://` the token and the command cross your local network unencrypted, and any other address must use `https://`. The access token is stored only in the system keychain, never in the settings file, the logs or backups, and it is not synced to your phone. The names Voltip reads from Home Assistant, those of your areas, devices and entities and their aliases, are kept only in memory on this computer and are used only to recognise smart home commands: for each command, up to 200 of them go with the recording as the recognition glossary, to the built-in service or to the provider you chose when it takes a glossary or hotwords. Local models receive none. Commands and answers are not kept in the history, and Home Assistant's answers are only shown. The log records the steps and how long they took, never the command, the answer, the token, the address or the names.

## What stays on your computer

- **History**: every dictation, translation (for selected text, the text and its translation), use of the assistant and voice edit, and the corrected text noted with **Learn from selection** or **Track your edits in the input field**, stored in Voltip's data folder. It can be limited, turned off or cleared under **Settings → Privacy and data**.
- **Recordings**: with **Keep recordings on this computer** on, the recordings of your latest dictations and translations, in the same folder; see [The microphone and system audio](#the-microphone-and-system-audio).
- **Dictionary, rules, scenes and settings**: in the same folder.
- **The prompts record** <StatusTag status="building" />: in the same folder, Voltip notes the versions it has introduced, how many dictations succeeded and on how many days, the total recording time, when the GitHub star invitation and the Official Account card were shown, and whether you opened the GitHub page or chose **Following**. It uses them to decide when [What's new](/guide/updates#what-s-new) and these prompts appear. The record holds no audio or text, is never sent anywhere, is not part of backups and is not synced between computers and phones; turning off or clearing the history does not change its counts. Voltip cannot tell whether you actually starred the project or followed the account.
- **Backup files**: a backup exported under **Settings → Privacy and data** is saved where you choose. It holds the history, the dictionary, the rules, the scenes and your own polish presets, but no settings or keys, and it is not encrypted; see [Backup and moving to another computer](/dictation/history#backup-and-moving-to-another-computer). The automatic backups, made every week, before an update and before an import replaces data, hold the same and are saved in the `backups` folder of Voltip's data folder or in the folder you choose, each computer keeping its own latest 5; in a synced folder they are uploaded with it, and Voltip does not sync data between computers, see [Automatic backups](/dictation/history#automatic-backups).
- **Keys and the device identity**: in the system keychain — Windows Credential Manager, the macOS keychain, or the Secret Service on Linux, where GNOME Keyring or KWallet has to be running and unlocked. Keys are never shown again after you save them, and each key is sent only to its provider. Voltip does not fall back to storing keys in a file: when it cannot open the keychain, it says what it needs and quits.
- **GNOME's remote interaction permission**: after you allow and remember remote interaction in GNOME's **Remote Desktop** window, GNOME gives Voltip a credential. Voltip keeps it in the same keychain and hands it back only to GNOME on this computer when it pastes, so that GNOME does not ask again. The permission covers the keyboard only, not the screen or the mouse. See [Remote interaction on GNOME](/reference/platforms#remote-interaction-on-gnome).

[Updates, uninstall and your data](/guide/updates#where-your-data-is-kept) lists the folders.

### Dictionary profiles and phone edits

For each dictation, the correct spellings of enabled entries in the selected dictionaries may be sent to recognition services that accept a glossary and to AI polish. A built-in scene can also supply its own terms.

When the matching [scene](/recognition/scenes#choose-dictionaries-for-an-app) specifies dictionaries, only those dictionaries supply personal terms. If they have all been deleted, no personal terms are sent. If the scene follows the default or no scene matches, Voltip uses the dictionaries checked on the **Dictionary** page. Changes during a recording apply to the next dictation. Choosing where to save a suggestion does not switch the dictionaries used for dictation.

If the scene specifies dictionaries, the computer keeps a reference to that scene and its ordered list of dictionaries with the saved recording. Voltip uses this for [recognition tests and retries](/dictation/history#dictionaries-for-saved-recordings). These references stay in the local recording cache. They contain no window titles and are never sent with the audio or synced to the phone. If the scene has been disabled or deleted, or none of its original dictionaries remain available, no personal terms are sent.

[Learn from selection](/recognition/dictionary#learn-in-the-current-app) matches the current scene on your computer and uses the first available dictionary's history and ignored pairs. Matching the dictionary and comparing text do not use AI.

Editing a transcript on your phone does not paste text automatically, train suggestions or sync the edit with history. Saved edits follow the retention period of the entry and are included in history backups. Drafts stay on this device and are deleted with the original entry. If you copy or share a version, the receiving app can read it.

### Application icons

The home page and the **History** page show the icon of the application a dictation was for before its name. Voltip reads the icons from this computer's system, only for the applications in your history and the one you dictate in, and keeps them in the `app-icons` folder of its data folder. They stay on this computer: they are not sent to any service, not part of backups and not synced to your phone. Clearing the history deletes them, an icon whose application is no longer in the history is deleted at the next start, and with the history off no new ones are read.

## The phone link

Paired devices talk over an end-to-end encrypted connection; when you pair by scanning, the QR code checks both devices, and when you enter the code, you confirm a safety code. An optional relay forwards traffic between different networks without being able to read it. See [Your phone as a microphone and keyboard](/phone/#how-the-connection-is-protected), and the [threat model](/dev/threat-model) for the technical detail.

When no paired computer is online, the phone transcribes on its own: the recording goes to the built-in service for recognition, or to the provider you chose on the phone. With AI polish on, the recognised text goes to the AI service in use on the phone: the built-in service until January 15, 2027, or the one you set up. Its results are kept on the phone; while it syncs with a paired computer, a copy goes to that computer. The history and settings are left out of Android's cloud backup, so a new phone does not get them from your Google account. See [Using the phone on its own](/phone/#using-the-phone-on-its-own).

For a take the phone sends to a computer, the computer reports the inserted text back, and the phone keeps a copy in its own history (subject to **Settings** › **Privacy and data** on the phone). A paired computer syncs its history and settings to the phone for reading there. They travel end-to-end encrypted, the relay cannot read them, and they are kept in Voltip's private storage on the phone. The computer's **Phone** page turns syncing off per phone; when the phone deletes them is described in [The computer's history and settings](/phone/#the-computer-s-history-and-settings).

## Feedback

The **Feedback** dialog on the computer and the **Feedback** page on the phone list the information that goes with your report before you send it. The report includes your description, optional contact details, any attachments you add and details such as the app version, operating system and type of service in use. The [app log](#app-log) goes along unless you leave it out. Voltip never automatically includes dictated text, history, keys, your dictionary or your rules.

### App log

Voltip keeps a log of what it does on your device, in the `logs` folder of its data folder: when a recording started and how long it ran, which service and model answered and how fast, which application the text went to (such as `chrome.exe`) and how it was inserted, and the kind of any error. It also names the versions of Voltip and of the system and, on a phone, the phone's model. It holds at most 14 days and 8 MB; the oldest part is deleted first.

On Windows and Linux, the log also records how long Settings took to open and whether Voltip loaded the window in advance. When the feedback page prepares the log, Voltip records the running time, cumulative CPU time and peak resident memory of its main process. These figures exclude separate web rendering processes and other apps.

The log leaves out what you say and what is written, prompts, the dictionary, rules and scenes, the clipboard, the names you or the system give to devices, window titles, and the files you choose. Service addresses, network addresses, e-mail addresses, your user name and keys are removed before a line is saved.

The log stays on your device until you send feedback. The feedback page then includes its latest part, at most 512 KB, and shows the time it covers. Select **View** to read exactly what will be sent, or turn off **Send the app log along** to leave it out. The feedback service keeps a log for about 90 days. Opening the GitHub issue page never includes the log.

To look at the log yourself, open **Settings → About and updates → App log**: the computer opens the folder, and the phone shares the latest part with an app you choose.

### Bubble paste log

This log is separate from the app log and is never part of it. When you [report a bubble paste problem](/phone/#report-a-bubble-paste-problem), you can choose to log the paste steps for one dictation. Logging is off by default. Voltip uses the checks that automatic paste already performs. It makes no additional requests for windows or fields and does not subscribe to accessibility events.

The log includes the Android API level, paste mode, service connection and cache status, window counts and types, results and timings of the focus and window checks, and the outcome of the paste request. It excludes app and package names, window titles, identifiers for the device, window or field, text in the field, clipboard contents and dictated text.

Voltip keeps one log in memory on the phone. It never writes the log to a file or syncs it to other devices. Voltip clears the local record if you cancel logging, discard the log, collapse the log section, change the feedback type, leave the feedback page or turn off the bubble. It also clears the log when the report is sent successfully or the app process ends. Clearing the log leaves any copy you made on the system clipboard intact.

The log is excluded from feedback by default. Voltip submits it as part of the description only after you review it, turn on **Include this log with feedback** and tap **Send feedback**. The feedback service stores the report. If the maintainer has enabled Telegram notifications, the notification includes the start of the description, which may contain some or all of the log. Voltip never fills in the log automatically when opening the GitHub issue page.

## Updates

Voltip checks for updates when you press **Check for updates**, or, when automatic updates are on, at start-up and every 4 hours while it runs. The check reads the release information published on GitHub, from this site first and from GitHub when this site cannot be reached; an update is downloaded from the same place. This site runs on Cloudflare, which, like GitHub, sees the network address of the request; the check sends nothing about you or your recordings. On Android, a copy installed from Google Play makes no such check: Google Play updates it. Voltip 0.0.50 for Android makes none at all.

## Network proxy

When Voltip uses a proxy (the system's, when it follows the system, or one set under **Settings → Connections → Network proxy**; see [Network proxy](/recognition/cloud#network-proxy)), its connections go through that proxy server. The proxy server sees which servers Voltip connects to, and how much data goes when. Connections to addresses that start with `https://` (the built-in service, the providers' default addresses, the update server and the feedback service) use TLS, so the proxy can neither read nor change their content; between your computer and your phone the content is end-to-end encrypted on top of that. When a custom provider's address starts with `http://`, the connection is not encrypted and the proxy can read and change the recording, the text and the key: use an `https://` address for it, or add it to **No proxy for**. Addresses on this device never go through the proxy. The proxy's password is stored only in the system keychain, never in the settings file or the logs.
