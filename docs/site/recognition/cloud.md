---
description: The built-in service, its usage and the closing of its AI polish on January 15, 2027, the cloud providers Voltip supports for recognition and AI polish, the steps every provider shares, fallback models, how keys are stored and the network proxy.
---

# Cloud services

Instead of a local model, recognition and AI polish can use a service on the internet. Each has its own choice under **AI and models** in the sidebar: recognition on the **Speech models** page; AI polish, translation and the assistant on the **Polish and answer models** page.

## The built-in service

Release packages come with a built-in service, so dictation works before you set anything up. It is run by the Voltip project, is free and needs no key. Builds from source have no built-in service.

It recognises speech, and until January 15, 2027 it also polishes the text; see [Built-in AI polish closes on January 15, 2027](#built-in-ai-polish-closes-on-january-15-2027).

With the built-in service, the overlay shows the words while you speak (live preview), with no **Live preview** model to download: what you are saying is recognised again every quarter of a second to a second, and when you pause, so the preview usually updates two to four times a second. With the **All at once** output mode, the words shown are corrected as you go on; when the recording ends, the whole of it is recognised, and the overlay shows that transcript, marked **Recognised text**, and then the text that is inserted, marked **Final text**; with **While you speak** or **Type as you speak**, the built-in service recognises each sentence once you finish it, and when the recording ends only the last one remains. The overlay reads **Mic · Built-in**, followed by **Preview** while the words are a preview. With **Provider's live text** off under **Settings → Speaking → Language and text → Live preview**, the built-in service sends no preview requests; **While you speak** and **Type as you speak** still recognise each sentence on it, with the same result. With **Local model preview** on and its model downloaded, the overlay then shows the local model's words.

For AI polish the built-in service offers several models: Qwen3.8 27B (the default), GPT-OSS 120B and GPT-OSS 20B. Choose one in the built-in service's settings on the **Polish and answer models** page. They are also offered as fallback models (see [When a model's quota runs out](#when-a-model-s-quota-runs-out)): each model has its own quota. When the model you chose is busy or its quota is used up, the built-in service polishes with another of these models, and the history shows which model polished the text. When it has too many requests, or the quota of every one of its models is used up, it may skip AI polish for a while: the dictation still inserts the recognised text, and the overlay, the history's details and a notice on the home page (on the phone, the **Talk** page) say why.

When a connection to a recognition or polish service drops before the request is sent (for example `tls handshake eof`, which happens now and then on the network path from mainland China to the built-in service), Voltip tries again twice within about a second and a half. Only when every attempt fails does the dictation report the error, with the number of attempts at the end, for example `(3 attempts)`. This applies to the built-in service and to your own providers.

### Built-in AI polish closes on January 15, 2027

More people use Voltip than the shared quota of the built-in AI polish can serve, so it closes on January 15, 2027 (0:00 Beijing time).

- **Until then**, it works as before and needs no key: [AI polish](/recognition/polish), and on the computer [translation](/dictation/shortcuts#three-ways-to-speak) and the [assistant](/dictation/voice-edit) too.
- **From that day on**, these need an AI service of your own. Without one, dictation inserts the recognised text as it is, and translation and the assistant are unavailable.
- **Speech recognition is not affected**: the built-in service goes on recognising speech, free and without a key. The [online try page](/guide/try) on this website keeps recognising and polishing as well.
- **Earlier versions** of Voltip lose the built-in AI polish on the same day; their speech recognition is not affected either.

A Groq key of your own is recommended: it takes about 3 minutes to set up, and the free plan is usually enough for everyday use; see [Free AI polish with Groq](/recognition/groq). If you already use an AI service of your own, there is nothing to do.

If the built-in AI polish is the service you use, Voltip reminds you of the date, and you can open the setup from the reminder. After that, a card stays on the home page (on the phone, the **Talk** page) until you switch to another service or close the card. Your settings, presets, scenes and fallback list stay as they are.

## Built-in usage

The built-in service counts each device's use by day. Every device can use 60 minutes of speech recognition and, until January 15, 2027, 100 AI polishes a day. The count starts again every day at 00:00 Beijing time, and the app shows the reset in this device's time zone, for example 01:00 in Tokyo.

- Speech recognition counts the length of the audio sent; a request that fails or is refused does not count, and the live preview of a recording is not counted twice.
- Each AI polish, translation, use of the assistant or voice edit counts once; a retry on another built-in model is not counted again.
- Recordings a phone sends to a computer count toward that computer; recordings a phone recognises itself count toward the phone.
- For a while after this feature arrives, the built-in service only counts, without a limit, and the app shows only the amount used, for example **Used today: 12 min**. Once the limits apply, the app shows the amount used against the daily limit, for example **12 / 60 min used**, from your next use of the built-in service or the usage check Voltip makes every 10 minutes; no update is needed.

On a computer, click **Usage** in the sidebar. The top of the page shows today's usage and when it resets. When you're using a built-in service, click its model name to open the corresponding model page.

- **Last 7 days** shows minutes of speech recognition and the number of AI polish requests per day. Point to a day or press <kbd>Tab</kbd> to focus its column. Both charts show the figures for that day. Click or press <kbd>Enter</kbd> to keep the date selected. Click the same day again, select today or press <kbd>Esc</kbd> in the chart to return to today.
- **Today's breakdown** groups recognition by source and AI use by purpose, including polish, voice edits and the assistant. Selecting another day changes only the charts. The breakdown always shows today.
- **Other providers · this month** uses this computer's records, which may differ from the provider's bill. Recognition while you speak counts the length of the audio sent. Where available, **View quota** opens the provider's quota page.

When the phone recognises speech itself, **Talk** shows today's usage. For details, open **Settings → AI and models → Usage**.

From 80 % of a limit, the home page (on a phone, the **Talk** page) says how much is left. Once a limit is used up:

- Speech recognition: switch to a local model or another provider. On a computer, recordings that were not recognised stay on the computer and can be [recognised again](/dictation/history#recognise-or-polish-again) on another model; on a phone, you can send recordings to a computer instead.
- AI polish: the text is inserted without polish; you can also switch to another provider.
- With [fallback models](#when-a-model-s-quota-runs-out) turned on, a fallback model carries on.

Other providers and local models are not limited by it. Each device has a device number generated at random when it first uses the service, used only to count its usage; see [Privacy](/privacy#the-built-in-service). Versions 0.1.9 and earlier send no device number and are counted by IP address, so older versions sharing one internet connection share one allowance; after an update, usage is counted by device.

## Providers

| Provider | Recognition | AI polish | Key |
| --- | --- | --- | --- |
| [Built-in service](#the-built-in-service) | Yes | [Until January 15, 2027](#built-in-ai-polish-closes-on-january-15-2027) | Not needed |
| [This computer](/recognition/local) | Yes, with a [local model](/recognition/local) | — | Not needed |
| [OpenAI](/recognition/providers#openai) | Yes | Yes | Required |
| [Groq](/recognition/providers#groq) | Yes | Yes | Required |
| [Google AI Studio](/recognition/providers#google) | — | Yes, Gemini models | Required |
| [xAI Grok](/recognition/providers#xai) | Yes, `grok-voice-transcribe-2.0` | Yes, Grok models | Required |
| [Mistral AI](/recognition/providers#mistral) | Yes, Voxtral models | Yes, Mistral models | Required |
| [SiliconFlow](/recognition/providers#siliconflow) | Yes | Yes | Required |
| [Alibaba Cloud Model Studio](/recognition/providers#aliyun) | Yes, realtime models included | Yes | Required |
| [Volcengine Doubao Speech](/recognition/providers#volcengine-speech) | Yes, while you speak | — | Required: an API key, or an App ID and Access Token |
| [Tencent Cloud Speech Recognition](/recognition/providers#tencent) | Yes, while you speak | — | Required: AppId, SecretId and SecretKey |
| [iFlytek Dictation](/recognition/providers#iflytek) | Yes, while you speak | — | Required: APPID, APIKey and APISecret |
| [iFlytek Realtime Transcription](/recognition/providers#iflytek-rtasr) | Yes, while you speak | — | Required: APPID and APIKey |
| [Baidu AI Cloud Speech](/recognition/providers#baidu) | Yes, while you speak | — | Required: AppID and API Key |
| [StepFun](/recognition/providers#stepfun) | Yes, realtime model included, on its China or international site | — | Required |
| [DeepSeek](/recognition/providers#deepseek) | — | Yes | Required |
| [Kimi](/recognition/providers#kimi) | — | Yes, on its China or international site | Required |
| [Zhipu GLM](/recognition/providers#glm) | Yes, `glm-asr-2512` | Yes, on its China or international site (Z.ai) | Required |
| [Volcengine Ark](/recognition/providers#volcengine) | — | Yes, Doubao and other models | Required |
| [Tencent Hunyuan](/recognition/providers#hunyuan) | — | Yes, through Tencent Cloud TokenHub | Required |
| [Xiaomi MiMo](/recognition/providers#mimo) | Yes, `mimo-v2.5-asr` | Yes | Required |
| [OpenRouter](/recognition/providers#openrouter) | — | Yes, many vendors' models | Required |
| [Ollama](/recognition/providers#ollama), on this computer | — | Yes | Not needed |
| [Custom](/recognition/providers#custom), any OpenAI-compatible endpoint | Yes | Yes | Optional; the endpoint address is required |

A provider that offers both services uses one key for both. The **Speech models** page lists capabilities beside provider names. **Realtime** means the provider offers a model that recognises speech while you talk. **Hot words** means Voltip sends terms from your [dictionary](/recognition/dictionary) with recognition requests. The built-in service on the computer also shows **Live preview**. Click **Show all** beside **More providers** to see the capabilities of the other providers.

What each provider needs to be activated and where its credentials are is in [Provider setup](/recognition/providers).

While you speak, the overlay shows the words and names the provider, as in **Mic · Doubao Speech**, and only the last sentence is left when the recording ends. With **Provider's live text** off under **Live preview**, the model still recognises while you speak, with the same result and speed, and the overlay only stops showing its words; with **Local model preview** on and its model downloaded, it shows the local model's words instead. If the connection drops, the service fails, or it returns no text at all, Voltip recognises the whole recording instead, the dictation still goes through, and the entry's details in the history say why; see [The overlay shows no text while I speak](/reference/faq#no-live-text). Whether the correct spellings in your [dictionary](/recognition/dictionary) go to each recognition service is in the dictionary page's table.

Recognition can also run on a GPU server of your own, used as the custom endpoint; see [Self-hosted recognition](/recognition/self-host).

## Setting up a provider

1. Under **AI and models**, open **Speech models** or **Polish and answer models** and click a provider's name. Its settings open on the right on a computer and from the bottom on a phone. If you don't see the provider on your computer, click **Show all** beside **More providers**. **How to set up** gives steps and links for activating the service and getting a key. **Full guide** opens the corresponding section of [Provider setup](/recognition/providers).
2. Choose a model, and for a custom endpoint enter its address. Each provider suggests up to three models, the first being the default, so a provider works as soon as its key is entered. Once a key is saved, the model list shows every model the provider offers after **Other model…** (the **From the provider** group, with their number), updated each time the list opens, so there is no need to type a model ID. A speech recognition model that recognises while you speak is marked **realtime** in the list. Under the model, the panel says how the selected model recognises, while you speak or the whole recording when it ends (the built-in service, in **While you speak** and **Type as you speak**, recognises each sentence once you finish it, and the panel says what the overlay shows while you speak), and whether the dictionary's terms go to it as hot words, as a prompt, or not at all.
3. Enter your key. A provider whose credential has several parts (Tencent Cloud's AppId, SecretId and SecretKey, for example) takes them one field each; a saved field left blank stays as it is. **Test connection** checks the address and the key and shows how many models the provider offers, the same number as in the model list. For a provider that publishes no model list (Volcengine Doubao Speech, Tencent Cloud, iFlytek and Baidu), the model list holds the suggested models and **Other model…** takes any other model ID; **Test connection** checks the credential only and says **Credentials accepted**. When it fails, the result ends with what the service answered, for example **The key was refused: Incorrect API key provided**. The Speech models page lists speech recognition models only, and the Polish and answer models page leaves out speech, image and embedding models.
4. Choose **Save and set as current** to switch to this provider, or **Save** to keep using your current provider. If AI polish is off, choose **Set as current and turn on polish** to turn it on as well.

On your computer, providers you have set up appear in the upper list. Before switching, you can click **Test connection** on a provider's row to check the saved endpoint and credentials. Click **Set as current** to switch. The active provider is marked **In use**.

Many of the models used for AI polish think before they answer. So that polish finishes quickly, Voltip turns thinking off in its requests; models that cannot stop thinking, such as Kimi K3 and GLM-5.3, are asked for a low reasoning effort.

When a provider refuses a request (a wrong key, a used-up quota, an unknown model, a busy service and so on), the overlay, the home page and the history show what the service answered, for example **Speech recognition failed: the key was refused: Incorrect API key provided**. Keys, tokens and account ids in it are masked; a long answer shows its beginning, and the history's details show all of it.

## Test recognition

Once a provider is set up, you can check it on a real recording: **Test with the newest recording**, under the recognition services on the Speech models page, recognises the newest recording in the recording cache once, with the settings you saved. The result is shown there only, never pasted or copied, and it does not go into the dictation history: the text, the recognition service and model, how long recognition took, whether the glossary was sent, the AI polish result and the total time. When recognition fails, the service's answer is shown.

- It needs **Keep dictation history** and **Keep recordings on this computer** under **Settings → Privacy and data**, and a dictation recording of two minutes at most in the recording cache. Otherwise the button is unavailable and says why.
- A test sends the same requests to the recognition service (and to AI polish, when it is on) as a dictation. With **Type as you speak** a dictation is not polished, and neither is a test: the result says **No polish while typing as you speak**. With the built-in service it counts towards the daily usage, as **Recognized again**.
- One test runs at a time.

### Dictionaries in a recognition test <StatusTag status="building" />

The test uses the same dictionaries as [Recognise again](/dictation/history#dictionaries-for-saved-recordings). To compare scenes locally before sending a recording, type a sentence into **Test run** on the [Dictionary](/recognition/dictionary#dictionary-profiles) page.

## China and international sites

Kimi, Zhipu GLM and StepFun each have a China site and an international site (Zhipu's international site is Z.ai), with separate accounts and keys. Under **Site** in the provider's settings, choose the site you signed up on; the endpoint address changes with it, and **Get a key** opens the key page of that site. The China site is the default.

## When a model's quota runs out

Recognition and AI polish can each list fallback models: when the selected model's quota is used up, Voltip moves on to the next model in the list, and the dictation still goes through. Each of Model Studio's models has its own free quota, so you can list several models with a free quota one after another.

1. Open **Speech models** or **Polish and answer models**. On a computer, look under **Fallback models** and turn on the switch beside **When a model's quota runs out**. On a phone, turn on **Use other models when the quota runs out**.
2. On your computer, click **Add fallback model** to show the provider and model options. On your phone, these options are already visible. Choose a provider and a model, then select **Add**. Each list holds up to eight fallback models. Several can come from the same provider. They use the endpoint and key saved for that provider.
3. The first row shows your selected model. Use the arrows to reorder fallback models, or click **Remove** to take one off the list. On a computer, collapsing the form keeps the list and switch settings intact.

- By default Voltip moves on only when the provider answers that the quota is used up. Other errors, such as a network failure, a wrong key or too many requests, are reported as before and do not switch models; on the computer you can also turn on [Also switch when a service fails](#also-switch-when-a-service-fails).
- A model whose quota is used up is skipped for 24 hours and then tried again; the list shows when. **Check again** starts over with the selected model at once, and so does restarting Voltip or changing the provider's key.
- When every model's quota is used up, dictation says the model's quota is used up. Text that was already inserted stays: in **Type as you speak**, the sentences already inserted are kept, and the recognised parts of a long recording are inserted as usual.
- Fallback models are not used while the selected provider cannot be used (for example, its key is missing). While the selected model is a local model, only local models in the list take over, and only with **Also switch when a service fails** on; see [When a local model fails](/recognition/local#when-a-local-model-fails).
- When the selected model is a realtime model, a realtime fallback model also recognises while you speak, and the overlay's tag names the provider it switched to; while a fallback model that recognises whole recordings stands in, every output mode runs as **All at once**, recognised by that model: with **Local model preview** on and its model downloaded, the overlay still shows the local model's words while you speak; otherwise **Live preview** shows as unavailable.
- From January 15, 2027, models of the built-in service in the AI polish list are marked **The built-in service is no longer offered** and are skipped; you can remove them. Fallback models do not stand in for the built-in AI polish after it closes: choose a service of your own as the current one.
- When the selected service is the built-in service, every output mode runs as **All at once** while a fallback model stands in too: nothing is recognised sentence by sentence while you speak, and the fallback model recognises the whole recording once it ends; the overlay shows the same as above.
- The history shows the model that actually recognised and polished the text; on the computer an entry also names the provider, and whether a fallback model did the work because the selected model's quota was used up or because it failed. While a fallback model stands in, a line above the providers says so; on the phone it is the **Now** line under the provider cards.
- Model Studio needs **Free Quota Only** turned on for these models in its console: then it refuses requests once a quota is used up and Voltip moves on to the next model; without it, Model Studio starts charging instead. Voltip cannot read the remaining quota and does not change the console's settings; **View quota** below the list opens the console's free quota page.

### Also switch when a service fails

On your computer, **Also switch when a service fails** is off by default. To use it, turn on **When a model's quota runs out** first. With both switches on, Voltip also tries the next model in the following situations.

- A request times out, the network fails, or the provider answers with a server error, says it is busy or reports too many requests.
- During local recognition, the graphics card, the memory or the model fails.

An invalid key or a malformed request does not switch models and is reported as before.

- A recognition or polish stops after 3 models fail; a model whose quota is used up does not count. After about 150 seconds for recognition or about 60 seconds for polish, Voltip stops trying and reports a timeout.
- A model that failed is skipped for about a minute (or as long as the provider asked), and the list shows **Failed, skipped for now** with the time it is tried again. **Check again** starts over with the selected model at once.
- A realtime model that fails while you speak is not replaced by another model's live recognition, and the text already inserted stays; when the recording ends, the rest is recognised by a fallback model. Each part of a long recording switches on its own.
- The speech recognition list can include downloaded local models. While the selected model is a local model, a failure only moves on to local models in the list, and no recording is uploaded.
- Importing audio or video does not use fallback models.
- The phone has no such switch: on the phone, fallback models still take over only when a quota runs out.

## Switching models

On the home page, open **Speech** or **AI Polish** under **In use** to switch models. Click **Manage** to open **AI and models**. With **Quick switches in the title bar** on, you can also click the speech model name in the title bar. Other pages show a polish model menu beside the **AI Polish** switch when the window is wide enough.

- The speech model menu lists the built-in service, each provider you have set up, and the local models you have downloaded.
- The AI polish model menu, to the right of the **AI Polish** switch, lists the models of the built-in service (until January 15, 2027) and of each provider you have set up.

Providers that are not set up do not appear there. **Manage speech models…** and **Manage polish and answer models…** at the end of the menus open the pages where you set them up.

## Keys

- Keys are stored in the system keychain: Windows Credential Manager, the macOS keychain, or the Secret Service on Linux. They are never shown again after you save them.
- Each key is sent only to the provider it belongs to. When you switch providers or change a custom address, the old key does not follow.
- On Linux, Voltip needs a running Secret Service, such as GNOME Keyring or KWallet. It does not fall back to storing keys in a file.

## Network proxy

Speech recognition, AI polish, model downloads, update checks and downloads, feedback, and the connection to your phone all reach the network through the proxy set under **Settings → Connections → Network proxy**. On the phone, the same setting is under **Settings → Connections → Network proxy** too.

<ScreenFigure src="/screens/network-en-light.webp" width="1440" height="900"
  alt="Network proxy under Settings → Connections: the proxy set to Manual, the proxy server http://127.0.0.1:7890, and the local network under No proxy for."
  caption="Settings › Connections › Network proxy, with a manual HTTP proxy." />

- **Follow the system** (the default) uses the system's proxy settings. On a computer, Voltip reads the `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` environment variables first, then macOS's network settings or Windows' Internet Options; on Linux it reads the environment variables only. On the phone, it uses the proxy of the current network (Wi-Fi). The settings page shows the system's current proxy; after you change the system's settings, **Read again** reads them at once.
- **No proxy** connects directly.
- **Manual** uses the proxy server you enter, such as `http://127.0.0.1:7890` or `socks5h://127.0.0.1:1080`. `http`, `socks5` and `socks5h` (the proxy server resolves host names) are supported; a host and port alone means `http`, and the port is required. If the proxy needs a sign-in, enter the user name and password; the password is stored only in the system keychain and is never shown after you save it. **No proxy for** takes a comma-separated list of hosts, domains (with their subdomains), IP addresses or networks, such as `corp.example.com, 10.0.0.0/8`; for a first manual proxy it starts with the local network (`local, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16`), so a model service on another computer of your network is not sent to the proxy. Change it as you need.

Addresses on this device (`localhost`, `127.0.0.1`), such as Ollama running locally and the local service, are always reached directly. After a change, every new connection follows the new setting.

Voltip does not support PAC files, automatic proxy detection (WPAD) or `https://` proxies, and it does not read the proxy settings of Linux desktop environments such as GNOME or KDE; enter the proxy under **Manual**, or set the environment variables above. Pages opened in the browser, such as a provider's console or the phone's installer download, use the browser's own proxy settings.

## What is sent

- **Recognition**: the recording, the model name and your key. Services that accept a glossary may also receive the correct spellings of enabled entries in the [dictionaries](/recognition/dictionary) used for this recording. With a model that recognises while you speak, the recording is sent while you speak.
- **AI polish**: the recognised text, never audio, together with the app's name unless you turn that off. See [Privacy](/privacy) for the details.
- **Fallback models** can send the recording or text to the next model's provider when the selected model runs out of quota. On a computer, **Also switch when a service fails** allows the same handover after a service failure. A local fallback model processes the recording on this computer.
- **Model lists**: when a provider's settings or a model list opens, Voltip asks that provider for its models with the saved key; no recording or text goes with it.
