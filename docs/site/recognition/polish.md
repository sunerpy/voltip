---
description: What AI polish changes in the recognised text, how to turn it on or off, which services it can use, and how presets decide what it does.
---

# AI polish and presets

AI polish tidies the recognised text before it is inserted. What it does depends on the [preset](#presets) in use. The default preset, **Proofread**, fixes punctuation and typos and removes filler words and repetitions; it does not change what you said, translate it or add to it.

AI polish is optional. Until January 15, 2027 it works with the built-in service, with nothing to set up; from then on it needs an AI service of your own, for example with a [free Groq key](/recognition/groq). Without one, dictation works as usual and inserts the recognised text. See [Built-in AI polish closes on January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027).

Use the **AI Polish** switch at the top right of the window to turn polish on or off. Choose a preset in the menu beside it. On the home page, open the **AI Polish** row under **In use** to change models. Other pages show a model menu in the title bar when the window is wide enough. If AI polish is on and no AI service can run it, the switch turns amber and says **Needs setup**. Click it to set up a service. A [scene](/recognition/scenes) can turn polish on or off and choose a preset for a particular app.

## Services

If you have no AI service of your own yet, Groq is recommended: a free API key takes about 3 minutes to set up, and the free plan is usually enough for everyday use; see [Free AI polish with Groq](/recognition/groq). The recognised text goes only to the service you choose. Speech recognition is set separately.

Open **AI and models** in the sidebar and select **Polish and answer models**. Click the provider's name to choose a model and enter your key. To see the full list, click **Show all** beside **More providers**. Choose **Save and set as current** when you're ready. If AI polish is off, **Set as current and turn on polish** also turns it on.

Once the provider is marked **In use**, click **Try the polish** below the list to compare a sample text before and after polishing. Select **Polish and scenes** to open the settings for AI polish, output language, presets and scenes. [Translate](/dictation/shortcuts#three-ways-to-speak), the [assistant](/dictation/voice-edit) and voice edit use the same service even when AI polish is off.

The available services include the built-in service (until January 15, 2027), OpenAI, Groq, Google AI Studio, xAI Grok, Mistral AI, SiliconFlow, Alibaba Cloud Model Studio, DeepSeek, Kimi, Zhipu GLM, Volcengine Ark, Tencent Hunyuan, Xiaomi MiMo, OpenRouter, a local Ollama and OpenAI-compatible endpoints. For setup instructions, see [Cloud services](/recognition/cloud) and [Provider setup](/recognition/providers).

If the service does not answer, is busy, or its answer is cut off at the length limit, the recognised text is inserted without polish, and the dictation is not lost. Its entry under **Recent** on the home page then says it was not polished and why, for example **service busy**; while **Keep notice after inserting** keeps the overlay on screen, the overlay says so too. The history's details say why as well, including what the service answered, and let you [polish it again](/dictation/history#recognise-or-polish-again). When the selected model's quota is used up, AI polish can move on to other models in order: see **When a model's quota runs out** in [Cloud services](/recognition/cloud).

## Advanced model settings

Open a provider of your own on the **Polish and answer models** page, choose a model and expand **Advanced settings**. Leave both options on **Automatic (recommended)** for everyday use. Each provider, endpoint and model has its own settings. Choose **Reset to automatic** and save to clear them for the current model. Fallback models use their own settings.

- **Thinking** shows the choices available for the model. Automatic favours short waits. For example, it turns thinking off for `deepseek-flash` and `deepseek-v4-pro` when connected directly to DeepSeek. **Provider default** leaves the decision to the service. Higher reasoning effort can increase latency and usage.
- **Maximum output** limits the number of tokens per response, including reasoning and the answer. Automatic adjusts the budget to the task and the length of the text. It requests up to 16,384 tokens on models verified to support larger outputs and up to 4,096 on other models. Check the model’s limits before working with long texts. For longer rewrites, choose a fixed limit or enter a whole number from 256 to 65,536. The provider can reject an excessive limit, and a low one may cut the answer short. A higher limit does not expand the model’s context window.
- These settings apply to Chat Completions. For the custom Responses interface, choose **Reasoning effort** as before. Voltip sends no output limit there.

For texts or selections over 2,000 characters, Voltip allows more time based on the input length, up to 10 minutes per request to a service of your own. A timeout leaves the transcript or selection intact. Voltip does not send it again to a fallback model or skip this service next time. The provider may still charge for work already done. The built-in service polishes up to 2,000 characters; a longer dictation on it is inserted without polish.

## Presets

A preset tells AI polish what to do with the recognised text. Choose the one in use under **AI polish** in the **In use** card on the home page, from the menu next to the **AI Polish** switch, from **AI Polish** in the tray menu, or in **Settings → AI and models**. Click **Change** beside **Polish presets** to see all the choices. While AI polish runs, the overlay shows the name of the preset, and each history entry records it.

After restarting Voltip, open **AI Polish** in the Windows system tray or the macOS menu bar to check whether polish is on and which preset you last selected.

| Preset | What it does |
| --- | --- |
| **Proofread** (default) | Fixes typos, homophones and punctuation, splits paragraphs, removes filler words and stutters. When you correct yourself ("no, I mean…"), only the corrected wording is kept. Symbols you say in file names, paths and commands are written as symbols, for example "dash dash" as "--" |
| **Prompt optimizer** | Turns a spoken request into a prompt you can send to an AI: the background first, in a sentence or two, if you gave one, then the task, starting with "Please", then a numbered list with each requirement once; a single matter is one sentence. An arrangement or a notice becomes a message that reads well and is ready to send, for example "We're meeting at 10 tomorrow morning. Please prepare the data from the week before last and bring it with you." A question stays a question and is not answered; a statement is only proofread; English stays English |
| **Key points** | One matter stays one or two sentences, and several become a list. A meeting with both decisions and things to do becomes two lists, key points and to-dos, with each matter in one of them only. Conditions, exceptions and numbers stay, and no owner or date is added that you did not mention |
| **Formal** | Rewrites spoken phrasing into complete, formal written language, keeping every listed item, condition and exception |

<ScreenFigure src="/screens/ai-en-light.webp" width="1440" height="900"
  alt="Settings → AI and models: Polish dictated text is on. Output language is Same as spoken. Proofread is the current preset, with a Change button beside it."
  caption="The presets under Settings › AI and models." />

**Casual chat** (short, conversational sentences without a closing full stop) is not in the list; the built-in [Chat scene](/recognition/scenes#built-in-scenes) uses it. For a translation, use the [Translate](/dictation/shortcuts#three-ways-to-speak) key or the [output language](#output-language).

If your settings or a scene already use **Casual chat**, **Chinese ⇄ English** or **Punctuation only**, that preset keeps working and stays in the list until you choose another one. To keep it for good, use **Copy to custom**. The former **Clarify intent** preset is now part of **Key points**; settings and scenes that used it switch to **Key points** by themselves.

### Your own presets

Under **Polish presets** in **Settings → AI and models**, **New preset** creates a preset of your own, and **Copy to custom** starts one from a built-in preset, which cannot be changed itself. A preset has a name of up to 24 characters and a prompt of up to 4,000 characters that says how to handle the text. Voltip adds the output format, so the prompt does not need to describe it. You can keep up to 30 presets of your own.

**Trial run** processes a sample text with the current AI service before you save; the result is not kept.

When you delete a preset, the settings and scenes that used it switch to **Proofread**.

## Output language

**Output language**, under **Settings → AI and models → AI polish**, chooses the language your dictation comes out in: **Same as spoken** (the default), or 中文, English, 日本語, 한국어, Français, Deutsch or Español. With a language chosen, AI polish translates whatever you said into it while it tidies the text; text already in that language is not translated. Names, product names, code, paths, commands and web addresses stay as they are.

- The output language works together with the preset in use: **Formal** with English turns what you said into formal English.
- With 中文, the result follows **Chinese script** under **Settings → Speaking → Language and text** and comes out in Simplified or Traditional characters; dictionary spellings stay as you wrote them.
- The output language is part of AI polish: with AI polish off, with **Type as you speak**, or when polishing fails, the text is inserted in the language you spoke. Voice edits, **Process with a polish preset** in the history and imported files are not affected. To translate a single recording instead, use [Translate](/dictation/shortcuts#three-ways-to-speak).
- A [scene](/recognition/scenes#output-language) can set its own output language, for example the spoken language in a chat app and English in a mail app.
- A translated entry's details show the output language. Such an entry is a translation, so it is not used for the dictionary's suggestions; an entry already in the chosen language still is.

## What the AI service receives

- The recognised text, after the dictionary corrections. Never audio.
- The instructions of the preset in use.
- The name of the app you are dictating into. You can turn this off.
- The window title, only if you turn it on.
- The extra instructions of the scene that applies, if any.
- The correct spellings from your dictionary, and the specialist terms of a [built-in scene](/recognition/scenes#built-in-scenes) that applies, so that the service keeps them as written.

The two switches are under **Settings → Privacy and data**, in **Context sent to AI**. They apply to every request to the AI service: AI polish, translations, the assistant and voice edits. The recognition service never receives this context.

With the **Type as you speak** output mode, sentences are inserted as they are recognised, so AI polish does not run.
