---
description: The setup guide at the first start, your first dictation with Voltip, and how to switch to recognition on your own computer.
---

# Quick start

These steps take you from a fresh install to text at your cursor, and then to recognition that keeps the audio on your computer.

## Your first dictation

1. **Start Voltip.** On a new installation, the setup guide opens by itself at the first start.
2. **Go through its four steps:**
   - **Permissions**: on a Mac, allow the microphone and Accessibility, which Voltip needs to insert text; on Windows, the microphone. On Linux there is nothing to allow.
   - **Shortcut**: press the dictation key to check that Voltip receives it: <kbd>Right Alt</kbd>, or <kbd>Right Option</kbd> on a Mac. You can choose another key or recording mode here.
   - **Speech model**: the built-in service needs no key; you can also download a model to recognise on this computer, or enter the key of another provider. **AI polish** below it is optional: the built-in one works [until January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027), and [a Groq key of your own](/recognition/groq) keeps working after that. For a service of your own, **Turn on AI polish** goes on by itself once the form is complete; the line under it says where your text is sent, and you can turn it off before you save.
   - **Try it**: say a sentence and see the result.
3. **Put the cursor in any text field**, press the dictation key, speak, and press it again. The key is also shown at the top of the home page.

The text appears at the cursor, and the result is listed under **Recent** on the home page. With the same key you can also [translate what you say or use the assistant](/dictation/shortcuts#three-ways-to-speak), and [translate the text you have selected](/dictation/shortcuts#translate-selected-text).

If no text appears, check the **Source** at the top of the home page: to record your voice, choose **Mic**. Then open the **Mic** row in the **In use** card, click **Test microphone** and say a few words; the strength bar should follow your voice. You can switch to another microphone in the same place. For other causes, see [Questions and troubleshooting](/reference/faq).

**Set up later** or <kbd>Esc</kbd> leaves the setup guide; if you close Voltip in the middle of it, it opens again at the next start. To open it later, go to **Settings → General and appearance → Setup guide** and click **Open the guide**. After an update the guide does not open by itself, and your shortcuts stay as they were. If you held the key to talk, a press now starts a recording and another press ends it; the home page shows this and the keys that were added, see [Shortcuts and recording modes](/dictation/shortcuts).

## Find settings and adjust the appearance

On your computer, open **Settings** and press <kbd>Ctrl</kbd> <kbd>F</kbd> (<kbd>⌘</kbd> <kbd>F</kbd> on a Mac). Type the name of a setting, choose a result with the arrow keys and press <kbd>Enter</kbd>. Voltip opens any collapsed rows and focuses the control. Press <kbd>Esc</kbd> to clear the search. The search at the top of the main sidebar (<kbd>Ctrl</kbd> <kbd>K</kbd>, or <kbd>⌘</kbd> <kbd>K</kbd> on a Mac) lists settings too.

Use **Jump to section** at the top right to move within a page. In **Speaking**, choose **Translate** to compare **By voice** (microphone icon) and **Selected text** (text icon). Both use the **Target language** below them.

Under **General and appearance**, expand **Theme**. Choose **Light** or **Dark** for solid panels with a contrasting highlight on the current group. For glass panels, choose **Clear Sky** or **Night Sky**. Use **Glass transparency** to adjust how much of the background shows through.

The Voltip logo stays black and white in every theme. In **Light** and **Dark**, a grey waveform appears below the groups when there is room in the sidebar. Turn on **Reduce motion** to keep the waveform and reflections still.

## Use Traditional Chinese

On your computer, open **Settings → General and appearance → Interface language** and choose **繁體中文**. The main window, floating overlay and tray menu change together. On your phone, choose the language separately under **Settings → General and appearance**.

**Follow system** uses Simplified Chinese, Traditional Chinese or English according to the system language. Both Chinese options open the same Chinese guide.

## Recognise on your own computer

To keep the audio on your computer:

1. Open **AI and models** in the sidebar and choose **This computer** on the **Speech models** page.
2. Download a model. **Qwen3-ASR 0.6B** (690 MB) is the recommended one; **SenseVoice Small** (240 MB) is a much smaller download and does not need a graphics card.
3. When the download is finished, choose the model and set **This computer** as current.

From then on, no audio leaves the computer. To switch between the downloaded models, or back to the built-in service, click the **Speech** row in the **In use** card on the home page, or the speech model name in the title bar. [Local recognition](/recognition/local) compares the models and explains when the graphics card is used.

## On Linux with Wayland

A pure Wayland session does not let apps register global shortcuts. Bind a shortcut in your desktop's keyboard settings to the command `voltip-desktop --toggle`, to `--translate-toggle` and `--ask-toggle` for translations and the assistant, and to `--translate-selection` to translate selected text. **Settings → Speaking → Keys → More shortcuts and timing** shows the exact commands for your installation, including the path of an AppImage.

## Next steps

- Choose how recording starts and stops, and how the overlay looks: [Shortcuts and recording modes](/dictation/shortcuts)
- Set up an AI service of your own for AI polish, which tidies the text before it is inserted: [Free AI polish with Groq](/recognition/groq)
- Turn AI polish on or off with the **AI Polish** switch at the top right of the window: [AI polish](/recognition/polish)
- Teach Voltip your names and terms: [Dictionary and rules](/recognition/dictionary)
