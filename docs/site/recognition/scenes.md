---
description: Scenes adjust AI polish, the output mode, the language and extra instructions to the app you dictate into.
---

# Scenes

A scene adjusts one dictation to the app you are speaking into. When you start recording, Voltip checks which app has the focus and applies the first scene that matches it, for that dictation or translation only. When no scene matches, the global settings apply.

Open **Settings → AI and models** and choose **Jump to section → Scenes**. Click **Change** beside **Manage scenes** to view or reorder scenes. Choose **New scene** to add one.

## What a scene contains

- **Apps**: the apps it applies to, picked from the apps in your history or entered by name. Optionally, **window title keywords** narrow it to windows whose title contains one of them.
- **Overrides**, each of which can also follow the global setting:
  - AI polish on or off, and its [polish preset](/recognition/polish#presets);
  - the [output mode](/dictation/output#output-modes);
  - the language;
  - the Chinese script.
- **Extra instructions** for the AI service, up to 500 characters, for example "This is a chat message: keep it casual and leave out the closing full stop."

Scenes are matched in the order of the list; move a more specific scene above a general one. For example, a scene for Chrome with the keyword "GitHub" placed above a scene for Chrome.

The overlay shows the name of the scene that applies, and each history entry records the app and the scene.

## Choose dictionaries for an app <StatusTag status="building" />

For example, use “Developer terms” and “Team names” together in your code editor, and only your personal dictionary in chat.

1. On the computer, open **Manage dictionaries → Choose by app** from **Dictionary**, or open **Scenes** in **Settings**. Create or edit a scene. Select your code editor. Add any other apps that should use the same dictionaries.
2. Under **Dictation dictionaries**, select **Choose for this scene** and check “Developer terms” and “Team names”. Use the arrows to set their order. If the same mishearing has two corrections, the first dictionary wins.
3. Save and enable the scene. Dictating in one of those apps now uses those two dictionaries automatically. After you switch apps, Voltip checks for a match again at the start of your next recording.

The scene's list replaces the [default selection](/recognition/dictionary#dictionary-profiles). If you select **Use default dictionaries**, or no enabled scene matches the app, Voltip uses the dictionaries checked on the **Dictionary** page. If a linked dictionary is deleted, the scene skips it. If all its dictionaries have been deleted, the scene uses no personal terms until you choose again.

On the **Dictionary** page, select **Default dictionaries** beside **Test run**, then choose the scene. Try the same sentence with both selections to compare their corrections.

## Output language

A scene's overrides also include **Output language**: follow the global setting, **Same as spoken** (no translation in this scene), or a language. The text is translated only when the scene polishes it; if the scene turns AI polish off, the editor says that its output language has no effect. See [Output language](/recognition/polish#output-language).

## How apps are recognised

| Platform | App name used |
| --- | --- |
| Windows | The program's file name without `.exe`, for example `slack` |
| macOS | The app's bundle identifier, for example `com.tinyspeck.slackmacgap` |
| Linux on X11 | The window class, for example `code` |

On a Mac, window titles are not read, so title keywords have no effect. A pure Wayland session does not tell apps which window has the focus, so scenes do not apply there.

## Limits

Up to 50 scenes of your own, each with up to 20 apps and 10 title keywords. The built-in scenes do not count towards the 50.

## Built-in scenes

Voltip comes with ready-made scenes for common kinds of writing. Each has a [polish preset](/recognition/polish#presets), extra instructions, a list of specialist terms and a list of apps for Windows, macOS and Linux.

| Scene | For | Preset |
| --- | --- | --- |
| Coding | Editors and terminals such as VS Code, Cursor, Kiro and the JetBrains IDEs. Keeps code, commands, paths and identifiers as they are | Proofread |
| Office writing | Mail and documents in apps such as Outlook, Word, WPS, OneNote and Notion | Formal |
| Chat | Messaging apps such as WeChat, QQ, Slack, Teams, DingTalk, Feishu, Telegram and Discord | Casual chat |
| Legal, Medical, Finance, Academic | Strict proofreading that keeps specialist terms as they are and writes numbers, units and dates correctly. They apply once you add the apps you use | Proofread |

**Casual chat**, the preset of the Chat scene, writes short, conversational sentences without a closing full stop. It is not in the [list of presets](/recognition/polish#presets).

Built-in scenes are off until you turn them on. They are listed after your own scenes and marked **Built-in**, so your own scenes take precedence. You can change a built-in scene's apps, preset and instructions, but not its name, and it cannot be deleted. **Restore default** puts back its apps, preset and instructions and leaves it on or off.

When a built-in scene applies, its terms go to AI polish, and to recognition services that take a glossary, together with your dictionary (see [Dictionary](/recognition/dictionary#dictionary)), and they do not count towards the dictionary's limits. The scene shows how many terms it has; Chat has none.
