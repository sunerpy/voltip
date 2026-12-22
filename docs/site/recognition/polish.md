---
description: What AI polish changes in the recognised text, how to turn it on or off, which services it can use, and how presets decide what it does.
---

# AI polish and presets

AI polish tidies the recognised text before it is inserted. What it does depends on the [preset](#presets) in use. The default preset, **Proofread**, fixes punctuation and typos and removes filler words and repetitions; it does not change what you said, translate it or add to it.

AI polish is optional: it is off in a new installation and uses an AI service of your own, for example with a [free Groq key](/recognition/groq). Without one, dictation works as usual and inserts the recognised text.

Turn it on or off with the **AI Polish** switch at the top right of the window. The two menus next to it choose the preset and the model that polishes the text; the **Recognition and polish** card on the home page has the same switch and menus. A [scene](/recognition/scenes) can turn it on or off, and choose a preset, for a particular app.

## Services

The desktop and phone apps include no AI service for polish, so set up one of your own. If you have none yet, Groq is recommended: a free API key takes about 3 minutes to set up, and the free plan is usually enough for everyday use; see [Free AI polish with Groq](/recognition/groq). The recognised text goes only to the service you choose. Speech recognition is set separately and is not affected: it works with the built-in service, with nothing to set up.

AI polish uses the service and model chosen on the **AI models** page under **Models and services**, or from the model menu next to the **AI Polish** switch: OpenAI, Groq, Google AI Studio, xAI Grok, Mistral AI, SiliconFlow, Alibaba Cloud Model Studio, DeepSeek, Kimi, Zhipu GLM, Volcengine Ark, Tencent Hunyuan, Xiaomi MiMo, OpenRouter, a local Ollama, or any OpenAI-compatible endpoint. The same menu is on the home page; it lists the models of each provider that is set up. See [Cloud services](/recognition/cloud) and [Provider setup](/recognition/providers) for setting one up. In the provider's settings, **Set as current** switches to it; while AI polish is off, **Set as current and turn on polish** also turns AI polish on.

If the service does not answer, is busy, or its answer is cut off at the length limit, the recognised text is inserted without polish, and the dictation is not lost; once it is in, the overlay says it was not polished and why, for example **service busy**. The history's details say why too, including what the service answered, and let you [polish it again](/dictation/history#recognise-or-polish-again). When the selected model's quota is used up, AI polish can move on to other models in order: see **When a model's quota runs out** in [Cloud services](/recognition/cloud).

## Advanced model settings

<StatusTag status="building" />

Open the provider on **AI models**, choose a model and expand **Advanced settings**. Leave both options on **Automatic (recommended)** for everyday use. Each provider, endpoint and model has its own settings. Choose **Reset to automatic** and save to clear them for the current model. Fallback models use their own settings.

- **Thinking** shows the choices available for the model. Automatic favours short waits. For example, it turns thinking off for `deepseek-flash` and `deepseek-v4-pro` when connected directly to DeepSeek. **Provider default** leaves the decision to the service. Higher reasoning effort can increase latency and usage.
- **Maximum output** limits the number of tokens per response, including reasoning and the answer. Automatic adjusts the budget to the task and the length of the text. It requests up to 16,384 tokens on models verified to support larger outputs and up to 4,096 on other models. Check the model’s limits before working with long texts. For longer rewrites, choose a fixed limit or enter a whole number from 256 to 65,536. The provider can reject an excessive limit, and a low one may cut the answer short. A higher limit does not expand the model’s context window.
- These settings apply to Chat Completions. For the custom Responses interface, choose **Reasoning effort** as before. Voltip sends no output limit there.

For texts or selections over 2,000 characters, Voltip allows more time based on the input length, up to 10 minutes per request. A timeout leaves the transcript or selection intact. Voltip does not send it again to a fallback model or skip this service next time. The provider may still charge for work already done.

## Presets

A preset tells AI polish what to do with the recognised text. Choose the one in use from the preset menu on the home page or next to the **AI Polish** switch, from **AI Polish** in the tray menu, or under **Presets** in **Settings → AI and models**. While AI polish runs, the overlay shows the name of the preset, and each history entry records it.

| Preset | What it does |
| --- | --- |
| **Proofread** (default) | Fixes typos, homophones and punctuation, splits paragraphs, removes filler words and stutters. When you correct yourself ("no, I mean…"), only the corrected wording is kept. Symbols you say in file names, paths and commands are written as symbols, for example "dash dash" as "--" |
| **Prompt optimizer** | Rewrites a spoken request into a clear prompt for another AI: one precise instruction for a simple request, a numbered list when there are several points, with the background, requirements, conditions, limits and exceptions all included. A question stays a question and is rewritten, never answered; a statement is only proofread; English stays English |
| **Clarify intent** | Keeps the corrections, removes repetition and turns several points into a list; the conditions and exceptions of each point stay |
| **Casual chat** | Short, conversational sentences without a closing full stop; every time, number and name you mention stays |
| **Chinese ⇄ English** | Fixes recognition errors and keeps only the corrected wording, then translates between Chinese and English, leaving nothing out |
| **Key points** | Key points and to-dos as two lists, without adding facts; no owner is named unless you named one, and numbers are written as you said them |
| **Punctuation only** | Adds punctuation and sentence breaks and changes no words |
| **Formal** | Rewrites spoken phrasing into complete, formal written language, keeping every listed item, condition and exception |

<ScreenFigure src="/screens/ai-en-light.webp" width="1440" height="900"
  alt="Settings → AI and models: AI polish is on, the output language is Same as spoken, and below them are the built-in presets with Proofread in use."
  caption="The presets under Settings › AI and models." />

### Your own presets

Under **Presets** in **Settings → AI and models**, **New preset** creates a preset of your own, and **Copy to custom** starts one from a built-in preset, which cannot be changed itself. A preset has a name of up to 24 characters and a prompt of up to 4,000 characters that says how to handle the text. Voltip adds the output format, so the prompt does not need to describe it. You can keep up to 30 presets of your own.

**Trial run** processes a sample text with the current AI service before you save; the result is not kept.

When you delete a preset, the settings and scenes that used it switch to **Proofread**.

## Output language

<StatusTag status="building" />

**Output language**, under **Settings → AI and models**, chooses the language your dictation comes out in: **Same as spoken** (the default), or 中文, English, 日本語, 한국어, Français, Deutsch or Español. With a language chosen, AI polish translates whatever you said into it while it tidies the text; text already in that language is not translated. Names, product names, code, paths, commands and web addresses stay as they are.

- The output language works together with the preset in use: **Formal** with English turns what you said into formal English. Used with **Chinese ⇄ English**, the output language decides the direction.
- With 中文, and when **Chinese ⇄ English** translates into Chinese, the result follows **Chinese script** under **Settings → Speaking** and comes out in Simplified or Traditional characters; dictionary spellings stay as you wrote them.
- The output language is part of AI polish: with AI polish off, with **Type as you speak**, or when polishing fails, the text is inserted in the language you spoke. Voice edits, **Process with an AI preset** in the history and imported files are not affected.
- A [scene](/recognition/scenes#output-language) can set its own output language, for example the spoken language in a chat app and English in a mail app.
- A translated entry's details show the output language. Such an entry is a translation, so it is not used for the dictionary's suggestions; an entry already in the chosen language still is.

## What the AI service receives

- The recognised text, after the dictionary corrections. Never audio.
- The instructions of the preset in use.
- The name of the app you are dictating into. You can turn this off.
- The window title, only if you turn it on.
- The extra instructions of the scene that applies, if any.
- The correct spellings from your dictionary, and the specialist terms of a [built-in scene](/recognition/scenes#built-in-scenes) that applies, so that the service keeps them as written.

The two switches are under **Settings → Privacy and data**, in **Context sent to AI**. They apply only while AI polish is on; the recognition service never receives this context.

With the **Type as you speak** output mode, sentences are inserted as they are recognised, so AI polish does not run.
