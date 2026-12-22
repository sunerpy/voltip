---
description: Your first dictation with Voltip, the permissions it needs, and how to switch to recognition on your own computer.
---

# Quick start

These steps take you from a fresh install to text at your cursor, and then to recognition that keeps the audio on your computer.

## Your first dictation

1. **Start Voltip.** It opens on the home page, ready to dictate with the built-in speech recognition.
2. **Grant the permissions it asks for.** A missing permission — the microphone, and on macOS also Accessibility, which Voltip needs to paste — appears on the home page with a button that opens the right setting.
3. **Put the cursor in any text field**, hold <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>Space</kbd>, speak, and release; with **Press to start, again to stop**, press it once before and once after (see [Recording modes](/dictation/shortcuts#recording-modes)).

The text appears at the cursor, and the result is listed under the latest results on the home page.

If no text appears, check the [recording source](/dictation/shortcuts#recording-source). To record your voice, select **Microphone** in Settings. Click **Test microphone** in the **Recognition and polish** card on the home page and say a few words. The ring around **Start dictation** should grow and shrink with your voice. Click the microphone name in the card to switch devices. For other causes, see [Questions and troubleshooting](/reference/faq).

The setup guide under **Settings → General and appearance** walks through the shortcut, the recognition service and a test dictation.

To find a setting, type its name into the search box on the left of **Settings** and choose a result to go straight to it. The search in the title bar (<kbd>Ctrl</kbd> <kbd>K</kbd>, or <kbd>⌘</kbd> <kbd>K</kbd> on a Mac) lists settings too.

## Use Traditional Chinese

<StatusTag status="building" />

On your computer, open **Settings** › **General and appearance** › **Interface language** and choose **繁體中文**. The main window, floating overlay and tray menu change together. On your phone, choose the language separately under **Settings** › **General and appearance**.

**Follow system** uses Simplified Chinese, Traditional Chinese or English according to the system language. Both Chinese options open the same Chinese guide.

## Recognise on your own computer

To keep the audio on your computer:

1. Open **Models and services** in the sidebar and choose **This computer** on the **Speech models** page.
2. Download a model. **Qwen3-ASR 0.6B** (690 MB) is the recommended one; **SenseVoice Small** (240 MB) is the smallest.
3. Select the model when the download is finished.

From then on, no audio leaves the computer. To switch between the downloaded models, or back to the built-in service, click the speech model name on the home page, or under the page title on the other pages. [Local recognition](/recognition/local) compares the models and explains when the graphics card is used.

## On Linux with Wayland

A pure Wayland session does not let apps register global shortcuts. Bind a shortcut in your desktop's keyboard settings to the command `voltip-desktop --toggle`, and to `voltip-desktop --edit-toggle` for voice edit. Settings → Speaking shows the exact command for your installation, including the path of an AppImage.

## Next steps

- Choose how recording starts and stops: [Shortcuts and recording modes](/dictation/shortcuts)
- Set up an AI service of your own for AI polish, which tidies the text before it is inserted: [Free AI polish with Groq](/recognition/groq)
- Turn AI polish on or off with the **AI Polish** switch at the top right of the window: [AI polish](/recognition/polish)
- Teach Voltip your names and terms: [Dictionary and rules](/recognition/dictionary)
