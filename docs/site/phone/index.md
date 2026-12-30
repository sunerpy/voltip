---
description: Use an Android phone as a microphone and keyboard for your computer or on its own, see the history and settings your computer syncs to it, how pairing works, and how the connection is protected.
---

# Your phone as a microphone and keyboard

<StatusTag status="available" />

With the Voltip app for Android, a phone becomes a microphone and a keyboard for your computer. Hold to talk on the phone, and the text appears at the computer's cursor. With no computer online, the phone transcribes on its own.

## Install the app

Every [release](https://github.com/sunerpy/voltip/releases) carries the app as `Voltip_<version>_android_arm64.apk`, for phones and tablets with Android 8.0 or later and a 64-bit Arm processor. Open the file on the phone to install it. [Install](/guide/install#android) describes the steps and how to check the download, and [Updates](/guide/updates#on-an-android-phone) how to update it later.

From 0.0.50 the app's screens use Android's own controls. Install it over an earlier version to update; the pairing, settings and history stay. See [Install](/guide/install#android).

The app turns with the device, in portrait and in landscape. On a phone in landscape, the tabs move to the left side of the screen. On a tablet or an unfolded foldable phone, its pages keep a comfortable reading width in the middle of the screen.

In the app, the system back gesture or back button goes up one level. From **History** and **Settings** it goes to **Talk**, and two backs in a row on **Talk** leave the app. An open dialog closes first.

## Using the phone on its own

Before any computer is paired, and whenever no paired computer is online, **Hold to talk** works on the phone alone: let go, and the phone transcribes what you said and copies the text to its clipboard, ready to paste into any app. The built-in service recognises the speech and polishes the text, with nothing to set up. Its polish [closes on January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027); to keep AI polish after that, set up an AI service of your own on the phone, for example [with a free Groq key](/recognition/groq).

The phone has settings of its own, under **Settings** at the bottom. They are in five groups, named as on the computer:

- **Speaking**: how the talk button works (hold to talk, or tap to start and tap to finish), the longest recording, the recognition language and the Chinese script.
- **AI and models**: whether AI polish runs, the output language and the preset, and the pages **Speech models**, **Polish and answer models**, **Usage**, **Scenes**, **Dictionary** and **Replacement rules**.
  - **Speech models** and **Polish and answer models** choose the recognition service and the AI polish service, separately from the computer: the built-in service or a provider of your own. The computer's translation and assistant are not available on the phone. For a provider of your own, enter the endpoint, model and API key. Keys are stored only in the phone's system keystore. The phone does not run local models.
  - **Dictionary** corrects the spellings recognition tends to get wrong, **Replacement rules** make fixed replacements in the text, and **Scenes** adjust AI polish, the preset, the language, the Chinese script and the extra instruction for the AI by purpose. Rules can be imported by pasting a TOML file, and the exported TOML can be copied or shared.
- **General and appearance**: the interface language and the theme. There are ten themes. With **Follow system** on, choose the pair the phone switches between in light and dark mode; on Android 12 and later the accent then takes the wallpaper's colour. You can [choose the language](/guide/quick-start#use-traditional-chinese) separately on your phone. The floating bubble follows the phone app.
- **Privacy and data**: whether history is saved, how many entries are kept, and clearing it.
- **Connections**: the phone's name and the paired computers, the floating bubble and the [network proxy](/recognition/cloud#network-proxy).

**Search settings** at the top of **Settings** finds a setting by its name or an older one, such as “translation”, “key” or “proxy”. Each result says where the setting is and its current value, and opens the page at that setting. When you go back, the search and the page are where you left them.

The phone cannot tell which app you are typing in, so scenes are not matched by app. Choose one under **Scene** above **Hold to talk**, and the recordings the phone recognises follow it; choose **No scene** to stop.

These settings apply to recordings the phone recognises itself. A recording sent to a computer follows the computer's settings.

With the built-in service, the bottom of the **Hold to talk** card shows today's use, and **Settings** › **AI and models** › **Usage** has the details. The built-in service counts each device's use by day: what the phone recognises and polishes itself counts toward the phone, recordings sent to a computer toward the computer; see [Built-in usage](/recognition/cloud#built-in-usage). Once today's built-in recognition is used up, **Hold to talk** is unavailable for the day: send the recording to a computer that is online instead, or choose another provider under **Speech models**.

**Recent results** shows the newest three of what the phone transcribed and the takes it sent to a computer, each with its time and where it went: inserted on a computer, or transcribed on the phone. Open one to see its details and share it, or copy it with the button at its end. **History** at the bottom lists everything: search it, filter it by time or by star, and see how many takes you made today, this week, this month and in total, and the time they saved, takes sent to a computer included. Open an entry to read the polished text and the transcript, and to copy, share, star or delete it; a long recording can also be processed with a polish preset, and its subtitles (SRT) or text (TXT) shared to another app as a file. **Settings** › **Privacy and data** turns saving off, sets how many entries are kept, or clears them all. These results are kept on the phone; while it syncs with a paired computer, a copy of what the phone recognised itself goes to the computer, see [The computer's history and settings](#the-computer-s-history-and-settings).

If AI polish times out on the phone and the dictionary or a replacement rule changed the text, you can still choose **Original** in the entry's details to see the transcript as it was recognised. After you process the entry with a preset, you can switch to **Processed**. Copy and share use the version on screen.

**Settings** › **About and updates** › **Feedback** reports a problem or suggests an idea, with screenshots or screen recordings from the gallery; before anything is sent, the page lists everything that goes along, including the [app log](/privacy#app-log), which you can view or leave out.

**Settings** › **About and updates** shows the version and the license, checks for updates, and opens the source code, the releases and the [privacy policy](/privacy) in the browser.

From the next version <StatusTag status="building" />, **Settings** › **About and updates** also has:

- **What's new**: the phone's new features and fixes of the last few versions. They appear by themselves once, the first time you open **Talk** after an update; see [What's new](/guide/updates#what-s-new).
- **Support Voltip**: opens Voltip's page on GitHub in the browser, where you can give it a star.
- **Official Account FirLab**: WeChat cannot scan a code on the phone's own screen, so **Copy name** lets you search for the account in WeChat, and **Save QR code** keeps the code for WeChat's **Scan** to read. Android 10 and later save it to the gallery without asking for storage access; Android 8 and 9 send the picture through the share sheet. Following or not changes nothing in Voltip.

When a paired computer is online, **Where to transcribe** at the top of **Talk** is set to **Send to** and the computer's name, and the recording goes to the computer as described below; choose **Transcribe on the phone** to have the phone transcribe it instead. A recording keeps its route until it ends, even if a computer comes online or goes offline in the meantime.

### Edit a transcript

On Android, open a local recording in **Recent results** or **History**. Select the version you want and tap **Edit text**. Change a meeting room to “Room 310”, for example, then **Save** before copying or sharing. You can still view the original, polished and processed versions. Text already pasted into another app stays as it was.

- Each recording keeps one **Edited** version. If you start from a different version, confirm before replacing it. Choose **Remove edited version** to return to the original result.
- After an interruption, tap **Resume editing** if a draft is available. **Discard changes** clears only your unsaved input.
- With history off, edit the current result temporarily before copying or sharing. Closing the temporary editor discards that copy.

The computer's history on the phone is read-only. Edits stay off the computer when the original syncs. They do not add words to your [dictionary](/recognition/dictionary#dictionary-profiles).

### Output language

**Output language** under **Settings** › **AI and models**, and in a scene, works as on the computer: with a language chosen, AI polish writes the takes the phone recognises in it. Recordings sent to the computer follow the computer's settings. See [Output language](/recognition/polish#output-language).

## Floating bubble

The floating bubble is a talk button over other apps: in a chat or a notes app, hold it and speak, and the result is copied to the phone's clipboard; touch and hold the text field to paste it. The phone recognises the recording itself, as **Transcribe on the phone** on the **Talk** page does, with the phone's own speech model, AI polish and dictionary.

To turn it on:

1. Open **Settings** › **Connections** › **Floating bubble**.
2. Allow the three permissions in turn: the microphone; **Display over other apps** (choose **Open settings** and turn it on for Voltip in the system settings); and notifications (while the bubble shows, a notification stays in the shade, from which you can close the bubble at any time).
3. Turn on **Show floating bubble**.

To use it:

- **Hold to talk** (the default): hold the bubble and speak, release to finish; to cancel, swipe up or down until the bubble turns red and release. Drag the bubble right away to move it; when released, it moves to the nearer side of the screen and keeps that place.
- **Tap to start, tap to finish**: tap once to start recording and once more to finish; while recording, **Cancel** on the card discards it.
- To keep the bubble out of the way, tuck it in at the side of the screen: drag it until your finger reaches the left or right side, and let go when half of the bubble slides off the screen; only a small handle stays. Tap the handle or pull it inward to bring the bubble back; drag the handle up or down to move it.
- **Tuck away when idle** (off unless you choose a time) tucks the bubble in by itself after 5, 10 or 30 seconds without use. It never tucks while you touch it, while it records or recognises, or while it shows a result, and touching it starts the time again.
- With **Show the result** on, the bubble shows the text and the copy or paste status for 5 seconds. Tap **Talk again** to record again. Turn on **Show “Don't copy”** to add a **Don't copy** button that clears the clipboard. Turn off **Show the result** to hide the text and buttons.
- **AI polish** is one setting for the whole phone, the switch under **Settings** › **AI and models**: turning it on or off here changes the **Talk** page too. With the built-in service, the bubble's recordings count toward this phone's [usage](/recognition/cloud#built-in-usage).

The bubble keeps working after you close Voltip's screens; choose **Close** in its notification, or turn it off under **Settings** › **Connections** › **Floating bubble**, to stop it. Some phones (such as Xiaomi, OPPO and vivo) need Voltip allowed to start automatically or run in the background in the system settings, or the system may close the bubble; where that is depends on the phone, usually under the app management or battery settings.

### One-gesture paste

With one-gesture paste, the bubble pastes the result into the text field you are typing in, so you do not need to touch and hold the field. It uses an Android accessibility service, which you turn on yourself:

1. Under **Settings** › **Connections** › **Floating bubble**, turn on **Swipe and release to paste**, read the explanation and choose **Agree and turn on**.
2. Android's **Accessibility** settings open. Open **Voltip one-gesture paste** and turn it on.

If that switch is greyed out, Android 13 or later is restricting an app installed from a downloaded file, such as the APK from GitHub: open Voltip's **App info** (the **App info** button on the bubble's settings page), choose the menu at the top right, then **Allow restricted settings**, and turn the service on again. An app installed from Google Play is not restricted.

With only one-gesture paste on, tap a text field in the other app to give it focus. Hold the bubble and speak. Slide your finger toward the middle of the screen (left if the bubble is on the right, right if it is on the left). When you see **Release to paste into the field**, let go. Voltip copies the text to the clipboard and asks the same field to paste once if it still has focus. If the app accepts the request, the result card shows **Paste requested**.

- With only one-gesture paste on, releasing without swiping only copies the text.
- To cancel, swipe up or down until the bubble turns red and release. Releasing in the paste position still requests a paste, even after a long inward swipe.
- The text stays on the clipboard if Voltip cannot find an editable field, the focus changes, the field is a password field, the service disconnects or the app declines the request. Nothing is pasted if you cancel, recognition fails or no speech is detected.
- Until the service is on, the bubble only copies, and sliding far in any direction cancels.

The service does not read the text in fields or track what you do in other apps. See [Privacy](/privacy). To stop using it, turn it off in Android's **Accessibility** settings or turn off all paste switches in the bubble settings.

### Direct paste

**Direct paste** and **Swipe and release to paste** are off by default. You can enable either or both under **Settings** › **Connections** › **Floating bubble**. They use the same accessibility service. Read and accept the explanation the first time you enable a switch. If you enabled swipe to paste in an earlier version, you will also see the new explanation the first time you enable **Direct paste**.

Tap the field you want to type in. Hold the bubble to speak and release without swiping, or tap again to finish in tap mode. Even with both switches on, Voltip uses the field that had focus when recording began. If another field has focus when recognition finishes, the result stays on the clipboard.

To cancel, swipe up or down until the bubble turns red and release, or choose **Cancel** in tap mode. With only **Direct paste** on, sliding far enough in any direction cancels. With both switches on, releasing in the inward paste position still requests a paste.

If the final text of a long recording exceeds 5,000 characters, the bubble only copies it, even with either paste option on. Check the field before pasting manually.

### Check the automatic paste result

With **Show the result** off, the bubble briefly shows a check mark when you copy without pasting or the app accepts a paste request. If there is a problem with automatic paste, the bubble shows an exclamation mark and a short message. The text and buttons stay hidden.

If no text appears in the field, open **Settings** › **Connections** › **Floating bubble** and check the last result under **Automatic paste**. Starting another recording with the bubble or turning the bubble off clears this message.

Tap an editable field before you speak. Even if the keyboard is visible, Voltip may be unable to identify the field on its first check. With **Direct paste** on, that check happens when recording starts. With only one-gesture paste on, it happens when you first swipe to the paste position.

| Message from the first check | What it means and what to do |
| --- | --- |
| No window list · copied | Android provided no window list and Voltip could not verify the window separately. |
| Input window unknown · copied | Voltip could not tell which app window had input focus. |
| Keyboard has focus · copied | The keyboard window has focus. Tap the text field in the app before speaking. |
| Another window has focus · copied | A window other than the app or keyboard has focus. Return to the app you want to type in. |
| Input on another display · copied | Tap a field on the display with the floating bubble. |
| No focused field · copied | Voltip found the app window but could not identify the focused field. |
| No active field · copied | Neither Android nor the current window reported a focused field. Tap where you want to type. |
| Field owner unknown · copied | Voltip found a field but could not verify that it belonged to the window receiving input. |
| Window mismatch · copied | The field and window information from Android did not match. |
| Can't paste here · copied | The position is not editable or does not allow automatic paste. |

On Android 13 and later, if the window list is incomplete or does not indicate which window has focus, Voltip can also check the field and the window it belongs to. This needs no additional permissions. An open app or a visible keyboard alone cannot confirm where the text should go. If Voltip cannot verify the target, the text stays on the clipboard and Voltip never selects a different field.

Voltip may find the field at the start but be unable to confirm it still has focus when recognition finishes. Keep the same field focused until recognition finishes. Voltip sends at most one paste request. Check the field before pasting manually to avoid inserting the text twice.

### Report a bubble paste problem

If automatic paste fails, you can include a [bubble paste log](/privacy#bubble-paste-log) with your feedback to help identify where it stopped. You choose whether to record a log and whether to send it.

1. Under **Settings** › **Connections** › **Floating bubble**, turn on the bubble and at least one automatic paste option.
2. Open **Settings** › **About and updates** › **Feedback**, select **Problem**, expand **Bubble paste log** and tap **Start recording**.
3. Leave the feedback page open and switch to the app where paste failed. Tap a text field, dictate a short sentence with the bubble and try pasting as usual.
4. Switch back to Voltip to review the log. Logging stops after one completed dictation. Later recordings leave that log intact.
5. Describe the problem. If you want to include the log you reviewed, turn on **Include this log with feedback**, then tap **Send feedback**. You can deselect the log before sending without losing your description.

An included log counts towards the description limit. If the combined text is too long, shorten your description or deselect the log. If the log changes or is no longer available before you send, review the report again.

Tap **Cancel recording** while waiting or **Clear log** after reviewing the log. Collapsing **Bubble paste log**, changing the feedback type or leaving the feedback page also clears the record. To keep a copy, touch and hold the log to select and copy it first. Copying replaces the contents of your clipboard.

## Pairing

You only need to pair a phone and a computer once. Open **Phone** in the computer's sidebar. If you still need to install Voltip on your first phone, use the phone's camera to scan the QR code under **Install Voltip on the phone**. It opens the download page.

1. Open Voltip on your phone and tap **Connect a computer**.
2. On the computer, click **Start pairing** under **Pair a new device**, or press <kbd>Ctrl</kbd> <kbd>R</kbd>. A one-time pairing QR code and a 6-digit code appear, valid for 120 seconds. While the computer is waiting for a scan, press the same shortcut to replace the codes. If they expire, click **Regenerate**.
3. Use Voltip on the phone to scan the pairing QR code or enter the 6-digit code. After a scan, tap **Confirm and trust** on the phone only. If you entered the code, compare the safety codes on the two screens. Confirm on both devices if they match. Otherwise, reject the pairing.

A phone that scans the pairing QR code can pair without confirmation on the computer. Do not take a screenshot of this code or show it on a shared screen.

Under **Paired devices** on the computer, check the phone's name, pairing date, last online time and connection status. When the phone is online, click **Send test message** to check that it can receive messages from the computer. For a device you don't recognise, click **Unpair** in its row and confirm.

To pair several phones in succession, click **Change in settings** beside **Always-on pairing** on the computer and turn on **Keep pairing open**. The computer renews the QR code before it expires and waits for the next phone after each pairing until you turn this setting off. The same confirmation steps apply.

The phone and computer use the built-in relay by default and can be on different networks. You can choose another relay on the computer. Turning the relay off on the computer disconnects its phones. When the network returns or you switch between Wi-Fi and mobile data, the two reconnect automatically, usually within seconds.

The pairing page on the phone shows the phone's connection to the relay, which pairing needs first. When it cannot connect, the page says why the last attempt failed (for example, it timed out, or the relay's address could not be looked up) and offers the **Connection check**, so you know whether to look at the network or the proxy settings.

The **Connection** section at the bottom of the computer's **Phone** page also shows the relay status. Click **Run the check** beside **Connection check** to test the relay and each paired device. Expand **Privacy and limits** to see what the devices exchange.

## Talking on the phone

Hold **Hold to talk** on the phone, speak, and release. The audio streams to the computer while you speak. The computer recognises it with its own settings — its recognition service, dictionary, AI polish, rules and scenes — and inserts the text at its own cursor. While you hold it, the card shows how long you have been recording and the sound level, and says which computer the text goes to when you let go; then the phone shows each step and the result. To cancel, slide your finger away from the button and let go once it reads **Release to cancel**; a finger that moves a little while holding does not cancel.

If you would rather not hold the button, set **Talk by** under it to **Tap**: tap once to start recording and again to finish and send it, and tap **Cancel recording** under the button to discard it. The choice cannot change while a recording runs, and the phone remembers it.

When the computer recognises the text but cannot insert it at the cursor — the computer is locked, say, or the window in front runs as administrator — the text stays on the computer's clipboard and the phone says *Left on the computer's clipboard*. When something else keeps it from inserting, the phone says the text is in the computer's history. Either way the computer's history has the text.

Once the computer has inserted the text, the phone also keeps an entry in its own **History**, marked **Sent to** and the computer's name: the text the computer reported (up to 2,000 characters) and the length of the recording. The recognition and polish details stay in the computer's history. This entry is never uploaded to the computer. With saving turned off under **Settings** › **Privacy and data** on the phone, the phone keeps none.

If several paired computers are online, choose which one should receive the recording. On that computer, open **Phone** and look under **Connection → Phone microphone** for the recording time and audio level, followed by recognition and insertion status.

## Sending text

The phone can also send text without speaking: type it, or press **Send clipboard** to send what is on the phone's clipboard. The computer inserts it at its cursor like a dictation result, without recognition or polish. When the computer is busy with a dictation, the text waits in a queue and is inserted afterwards.

## The computer's history and settings

A paired computer syncs its history and settings to the phone, where you can read them but not change them.

- Choose the computer's name at the top of **History** to see its history: search and filter it, open an entry to read the polished text, the transcript and where it came from, and copy or share it. Translations and the assistant's entries from the computer are marked as such and have filters of their own. The computer's entries cannot be starred or deleted on the phone. An entry longer than 50,000 characters cannot be copied or shared in one piece; a very long entry shows only part of its text on the phone, the computer has it all.
- **Settings** › **Connections** › **Computer name's settings** shows the computer's language and theme, speech model, AI polish, presets, dictionary, rules and scenes. The phone's own look and settings do not change with them.
- What the phone transcribes on its own is copied to a paired computer when the phone connects to it; with several computers paired, to the one that connected first. On the computer the copy is marked **Phone · phone name**. The phone keeps its own entries, and each side deletes its entries independently.
- A computer syncs with up to 5 phones, and a phone with up to 5 computers.
- On the computer's **Phone** page, find the phone under **Paired devices**. Each phone has its own **Sync** switch, on by default. Turning it off deletes this computer's history and settings from the phone and stops the phone uploading entries to this computer.
- This computer's history and settings are deleted from the phone when you unpair the computer on the phone, when the computer stops syncing with the phone, or when the computer unpairs the phone while the phone is online. If the computer unpairs the phone while it is offline, they stay on the phone until you unpair the computer there.
- Voltip on the computer must be a version that syncs; otherwise the phone shows **Voltip on the computer needs an update to sync**.

## How the connection is protected

- Pairing creates an encrypted connection. When you scan, the QR code checks both devices: the phone knows it reached the computer on the screen, and the computer knows the phone read its QR code, so neither the relay nor someone who only knows the 6-digit code can pretend to be one of them. When you enter the code, you compare the safety code on both screens.
- Afterwards, the devices connect through the relay, which forwards their traffic. Everything is encrypted end to end, so the relay cannot read audio or text.
- Audio is compressed with Opus before it is sent.
- **Unpair** removes a pairing on both sides when the other device is online. The two can be paired again straight away.
- **Connection check** tests the connection to the relay and the encrypted round trip to each paired device.

The phone's own dictionary, rules and scenes apply only to what the phone recognises itself; the computer's settings synced to the phone are for reading and are never used to recognise on the phone.
