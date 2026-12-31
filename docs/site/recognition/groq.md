---
description: Sign up for GroqCloud with your GitHub account, create a free API key, set it as Voltip's AI polish service, and let three models take over from one another.
---

# Free AI polish with Groq

This page shows how to sign up for Groq with your GitHub account, create a free API key and use it for AI polish in Voltip. It takes about 3 minutes.

The built-in AI polish needs no key, but it closes on January 15, 2027; from then on, AI polish and, on the computer, translation and the assistant need an AI service of your own (see [Built-in AI polish closes on January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027)). With a Groq key, the text to polish goes only to Groq and uses only your own quota. Speech recognition is not affected: it can stay on the built-in service, which needs no setup.

## Before you start

- A GitHub account. Signing in to Groq with GitHub is recommended: there is no extra password to set. A Google account or an email address works too.
- A network that can open [console.groq.com](https://console.groq.com/).

## The free plan

Groq's Free Plan limits requests per model. The three polish models Voltip suggests have the same limits:

| Model | Requests per minute | Requests per day | Tokens per minute | Tokens per day |
| --- | --- | --- | --- | --- |
| `qwen/qwen3.8-27b` (default) | 10 | 100 | 8K | 200K |
| `openai/gpt-oss-120b` | 10 | 100 | 8K | 200K |
| `openai/gpt-oss-20b` | 10 | 100 | 8K | 200K |

These numbers come from Groq's [rate limits](https://console.groq.com/docs/rate-limits) page as of 21 December 2026. The [Limits](https://console.groq.com/settings/limits) page of your account has the numbers that apply to you.

Polishing one dictation is one request, and so is one translation or one use of the assistant. One model polishes at most about 100 dictations a day, and with a long preset or a lot of text the token limits can run out first; with the other two models as fallbacks ([step 4](#step-4-three-models-take-over-from-one-another)), at most about 300.

## Step 1: Sign in to GroqCloud with GitHub

1. Open the [GroqCloud console](https://console.groq.com/) and choose **Continue with GitHub**.

<ScreenFigure src="/screens/groq-console-login-en-light.webp" width="1280" height="800"
  alt="GroqCloud's sign-in page: under Create Account or Login are Continue with Google, Continue with GitHub, Continue with SSO and the email sign-in."
  caption="Choose Continue with GitHub." />

2. The browser goes to GitHub. Sign in to GitHub if you have not, then choose **Authorize groq** on the authorization page. Every permission Groq asks for is read-only: organizations and teams, email addresses and profile information. It gets no access to repositories.

<ScreenFigure src="/screens/groq-console-authorize-en-light.webp" width="1280" height="800"
  alt="GitHub's Authorize Groq Console page: read-only access to organizations and teams, email addresses and profile information, with the Cancel and Authorize groq buttons below."
  caption="Authorize Groq Console on GitHub." />

3. After the authorization you are back in the GroqCloud console. On your first sign-in, Groq creates a Groq account for this GitHub account, on the free plan.

## Step 2: Create an API key

1. Choose **API Keys** at the top of the console, or open the [API Keys](https://console.groq.com/keys) page, then choose **Create API Key**.

<ScreenFigure src="/screens/groq-console-keys-en-light.webp" width="1280" height="800"
  alt="GroqCloud's API Keys page: the Create API Key button at the top right, the list of keys below."
  caption="The API Keys page." />

2. Under **Display Name**, enter a name you will recognise, such as Voltip. Leave **Expiration** at **No expiration**, so the key does not expire. If the dialog shows Cloudflare's human verification checkbox, tick it first; the **Submit** button appears only once it is ticked. Choose **Submit**.

<ScreenFigure src="/screens/groq-console-create-en-light.webp" width="1280" height="800"
  alt="The Create API Key dialog: Display Name is Voltip, Expiration is No expiration, the Submit button at the bottom right."
  caption="Enter a name and submit." />

3. Choose **Copy** to copy the key, then **Done**. The key is shown only this once and cannot be viewed again after the dialog closes; if you lose it, delete it on the API Keys page and create another. Do not send the key to anyone or paste it anywhere public.

<ScreenFigure src="/screens/groq-console-key-en-light.webp" width="1056" height="600"
  alt="The dialog after the key is created: it asks you to copy the key now because it will not be shown again; the Copy button is to the right of the key field, which is covered in this picture."
  caption="Copy the new key. The key is covered in this picture." />

## Step 3: Set up Groq in Voltip

1. Open **AI and models** in the sidebar and choose **Polish and answer models**. Click the name **Groq** to open its settings. The first time you set it up, look under **More providers**. Choose **Show all** to see the full list, including each provider's model and setup status. **Set up a Groq key** in the reminder about built-in AI polish opens the same settings.

<ScreenFigure src="/screens/groq-card-en-light.webp" width="1440" height="900"
  alt="Groq appears under More providers on the Polish and answer models page."
  caption="Click the name Groq to set up your key." />

2. Groq's settings open on the right. Keep the default model, `qwen/qwen3.8-27b`, paste the key from step 2 into **API key**, and choose **Test connection**. **Connected** means the key works.

<ScreenFigure src="/screens/groq-key-en-light.webp" width="1440" height="900"
  alt="Groq's settings: a key in the API key field, and Connected next to Test connection."
  caption="Enter the key and test the connection." />

3. If AI polish is off, choose **Set as current and turn on polish**. If it is already on, choose **Save and set as current**. Groq appears in the upper list of providers with the label **In use**. Click **Try the polish** below the list to compare a sample text with Groq's result.

<ScreenFigure src="/screens/groq-current-en-light.webp" width="1440" height="900"
  alt="On the Polish and answer models page, the Groq row shows In use and the model qwen/qwen3.8-27b."
  caption="Groq is now the AI polish service." />

Voltip stores the key in the system keychain and hides it once saved. Groq uses the same key for speech recognition and AI polish. To use Groq for speech recognition too, find Groq on the **Speech models** page and click **Set as current**. You can use the key you already saved.

If you're using the setup guide, choose **Set up AI polish** in the third step, then **Enter your own Groq key**. **Get a key** below the field opens Groq's key page. Once you enter your key, **Turn on AI polish** switches on automatically. Select **Save and continue** to use Groq.

On the phone, open **Settings** in the bar at the bottom, choose **AI and models** › **Polish and answer models**, then choose Groq, enter the same key and set it as current in the same way. The phone and the computer are set up separately.

## Step 4: Three models take over from one another

Adding the other two Groq models as fallbacks on the computer is recommended. When one model reaches its per-minute or per-day limit, Voltip polishes with the next one and the dictation completes as usual.

1. Under **Fallback models** on the **Polish and answer models** page, turn on the switch beside **When a model's quota runs out**.
2. Turn on **Also switch when a service fails**.
3. Click **Add fallback model**. Choose Groq under **Provider** and `openai/gpt-oss-120b` under **Model**, then click **Add**.
4. Keep Groq selected, choose `openai/gpt-oss-20b` and click **Add** again. The first row shows your current model. Use the arrows to change the order of the two fallback models.

<ScreenFigure src="/screens/groq-fallback-en-light.webp" width="1440" height="900"
  alt="Under Fallback models, both switches are on. The list shows Groq's qwen/qwen3.8-27b, openai/gpt-oss-120b and openai/gpt-oss-20b in that order."
  caption="Three Groq models take over from one another." />

Do not skip item 2. When a Groq model reaches its limit, Groq answers that there are too many requests, not that the quota is used up, so with item 1 alone Voltip does not move on to another model. A model that reached its limit is tried again after about a minute, or after the wait Groq names. See [When a model's quota runs out](/recognition/cloud#when-a-model-s-quota-runs-out).

The phone has no **Also switch when a service fails**: its fallback models take over only when a quota is used up, so they do not take over when a Groq model reaches its limit.

## Usage

The GroqCloud console's [Limits](https://console.groq.com/settings/limits) page lists the limits of each model in your account, and its [Usage](https://console.groq.com/settings/organization/usage) page the requests and tokens used.

<ScreenFigure src="/screens/groq-console-limits-en-light.webp" width="1440" height="516"
  alt="GroqCloud's Organization Limits page: in the Chat Completions table, openai/gpt-oss-120b, openai/gpt-oss-20b and qwen/qwen3.8-27b each allow 10 requests per minute, 100 requests per day, 8K tokens per minute and 200K tokens per day."
  caption="The free plan's limits for the three polish models." />

## Questions

**Test connection says the key was refused**: the key was not copied in full, or it was deleted in Groq. Create a new key on the API Keys page and enter it again.

**A dictation says not polished, service busy**: the selected model reached its per-minute or per-day limit, and the dictation inserted the recognised text. The entry under **Recent** on the home page says so; the history's details show what Groq said: requests per day (RPD) in it means the model's requests for the day are used up. Set up fallback models as in [step 4](#step-4-three-models-take-over-from-one-another); Groq's message also says how long to wait.

**GroqCloud does not open, or Test connection times out**: the GroqCloud console opens in your browser and uses the browser's own proxy settings; **Test connection** and AI polish connect through the [proxy](/recognition/cloud#network-proxy) set under **Settings → Connections → Network proxy** in Voltip. Check both. Another provider with a free quota works too, for example Zhipu GLM's `glm-4.7-flash`; see [Provider setup](/recognition/providers#glm).

**What Groq receives**: for AI polish, the recognised text after the dictionary's corrections, the current preset's instructions, the right spellings from your dictionary, the active scene's extra instructions and the name of the app you are typing in, never the audio. The app name can be turned off under **Settings → Privacy and data**, in **Context sent to AI**, and the window title is sent only if you turn it on; [AI polish and presets](/recognition/polish#what-the-ai-service-receives) has the full list. If you also choose Groq on the **Speech models** page, your recordings go to Groq for recognition. See also [Privacy](/privacy).
