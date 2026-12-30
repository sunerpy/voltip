---
layout: home
markdownStyles: false
title: Voltip — open-source voice typing for Windows, macOS, Linux and Android
titleTemplate: false
description: Press a key and speak, press it again, and clean text without the ums is at your cursor. Ask questions, change selected text and translate with the same key; recognition runs offline with a local model or on a cloud service you choose.

hero:
  text: "Press once,\nthen speak"
  tagline: Press again, and clean text without the ums is at your cursor. Open-source voice typing for Windows, macOS, Linux and Android.
  actions:
    - theme: brand
      text: Download
      link: /guide/install
    - theme: alt
      text: Try it online
      link: /guide/try

home:
  take:
    voice: en
    still:
      src: /screens/take-hero-en-light.webp
      dark: /screens/take-hero-en-dark.webp
      width: 1100
      height: 371
      alt: "The overlay while you speak: the text box shows the words as they come in, “Um, the review is on Monday at ten, no, sorry, at two. Uh, please bring the latest numbers.” The capsule below has the waveform and the cancel and finish buttons."
      wave: talk
    frames:
      src: /screens/take-hero-frames-en-light.webp
      dark: /screens/take-hero-frames-en-dark.webp
      at: [0, 0.8, 1.3, 1.75, 2.2, 2.75, 3.5, 4.1, 4.75, 5.4, 6.2]
    key: Right Alt, play a sample dictation
    hints:
      start: Press this key
      stop: Press again to finish
      again: Press to play it again
    caption: A real dictation. The overlay is a picture of the app.

  polish:
    title: Ums and second thoughts stay out of the text
    intro: People think while they talk. Fillers slip in, and plans change halfway through a sentence. AI polish takes the fillers out, adds the punctuation and keeps what you settled on, so what gets written is one clean sentence.
    labels:
      said: What you said
      written: What was written
    said: ~~Um, so,~~ let's~~, uh,~~ push Thursday's release to next Monday. ~~And, like,~~ testing still has ~~two issues, oh wait, no,~~ three. I'll let everyone know once they're fixed.
    written: Let's push Thursday's release to next Monday. Testing still has three issues. I'll let everyone know once they're fixed.
    tally: 4 fillers removed, 1 correction applied
    examples:
      - where: An update for the team
        said: ~~So, um,~~ the client~~, uh,~~ can't sign until ~~Tuesday, sorry,~~ Wednesday, and~~, like,~~ they want us to~~, you know,~~ send the parts list first.
        written: The client can't sign until Wednesday, and they want us to send the parts list first.
      - where: A message home
        said: Hi Mom, ~~um,~~ I'll be home on ~~Friday night, uh, no, sorry,~~ Saturday morning, so~~, like,~~ go ahead and eat without me.
        written: Hi Mom, I'll be home on Saturday morning, so go ahead and eat without me.
      - where: Dinner with friends
        said: ~~Um, so,~~ dinner on Friday~~, uh,~~ at ~~seven, no wait,~~ seven thirty, at the~~, like,~~ noodle place by the office.
        written: Dinner on Friday at seven thirty at the noodle place by the office.
    note: The written sentences are real output from GPT-OSS 120B with the built-in Proofread preset; other models may word them differently. AI polish can be turned off at any time, and the recognised words are then inserted as they are.

  film:
    title: See Voltip in action
    src: /media/voltip-film-en.mp4
    poster: /media/voltip-film-en-poster.webp
    portrait:
      src: /media/voltip-film-en-portrait.mp4
      poster: /media/voltip-film-en-portrait-poster.webp
    play: Play the film
    link: Watch the film
    caption: See how AI polish handles filler words and corrections. Ask about selected text, edit it by voice, translate a sentence, dictate prompts in Claude Code and Codex, and explore all ten themes. Some waits have been shortened.
    failed: The film could not load. Select Play the film to try again.

  scenes:
    label: What it can do
    labels:
      live: While you speak
      done: What was written
    ask:
      name: Ask and change
      title: Select it, then ask or have it changed
      text: The assistant answers questions about the selected text in the overlay. Say how the text should change, and the new version replaces the selection.
      cases:
        - label: Select an error and ask, “What does this error mean, and how do I fix it?”
          selection: "Error: listen EADDRINUSE: address already in use :::8080\n    at Server.setupListenHandle (node:net:1463:16)"
          code: true
          done:
            src: /screens/take-ask-reply-en-light.webp
            dark: /screens/take-ask-reply-en-dark.webp
            width: 1320
            height: 668
            alt: "The assistant's answer in the overlay: The error means port 8080 is already being used by another process; stop that process or run your server on a different port."
        - label: Select a paragraph and say, “Turn this into three bullet points.”
          selection: Thursday's release moves to next Monday. Testing still has three open issues, and we will let everyone know once they are fixed. The docs team updates the release notes before Friday.
          done:
            src: /screens/take-edit-done-en-light.webp
            dark: /screens/take-edit-done-en-dark.webp
            width: 1320
            height: 599
            alt: "The final text in the overlay, which replaced the selection: Thursday's release moves to next Monday. Testing still has three open issues; we will inform everyone once they are fixed. The docs team updates the release notes before Friday."
    translate:
      name: Translate
      title: Speak English, write Spanish
      text: Hold the main key, press Right Shift, and only the translation is written. Select text and press the period key instead to read it in the language you choose.
      said: Please move the meeting to three o'clock tomorrow afternoon. I need a little more time to prepare the materials.
      live:
        src: /screens/take-translate-live-en-light.webp
        dark: /screens/take-translate-live-en-dark.webp
        width: 1320
        height: 592
        alt: "The overlay while translating into Español, with the words spoken: Please move the meeting to three o'clock tomorrow afternoon. I need a little more time to prepare the materials."
        wave: translate
      done:
        src: /screens/take-translate-done-en-light.webp
        dark: /screens/take-translate-done-en-dark.webp
        width: 1320
        height: 527
        alt: "The final text in the overlay: Por favor, mueve la reunión a las tres de la tarde de mañana. Necesito un poco más de tiempo para preparar el material."
    agents:
      name: Coding agents
      title: "Tell Claude\u00a0Code and Codex what you need"
      text: Put the cursor in the terminal's prompt and speak. The Prompt optimizer preset turns the request into a prompt that is ready to send.
      said: Pull the form validation out of the three login components into one hook, ~~um,~~ and add a test for the empty password.
      live:
        src: /screens/take-agent-live-en-light.webp
        dark: /screens/take-agent-live-en-dark.webp
        width: 1320
        height: 445
        alt: "The overlay while speaking into Windows Terminal: Pull the form validation out of the three login components into one hook, um, and add a test for the empty password."
        wave: talk
      done:
        src: /screens/take-agent-done-en-light.webp
        dark: /screens/take-agent-done-en-dark.webp
        width: 1320
        height: 517
        alt: "The final text in the overlay: Please pull the form validation out of the three login components into one hook, and add a test for the empty password."
    themes:
      name: Themes
      title: Ten themes, from window to waveform
      text: The windows, the overlay and the waveform change colour together. They can also follow the system's light and dark modes.
      items:
        - name: Light
          image: { src: /screens/theme-light-en.webp, width: 960, height: 600, alt: Voltip's home page in the Light theme }
        - name: Dark
          image: { src: /screens/theme-dark-en.webp, width: 960, height: 600, alt: Voltip's home page in the Dark theme }
        - name: Clear Sky
          image: { src: /screens/theme-glass-en.webp, width: 960, height: 600, alt: Voltip's home page in the Clear Sky theme }
        - name: Night Sky
          image: { src: /screens/theme-glass-dark-en.webp, width: 960, height: 600, alt: Voltip's home page in the Night Sky theme }
        - name: Dawn
          image: { src: /screens/theme-dawn-en.webp, width: 960, height: 600, alt: Voltip's home page in the Dawn theme }
        - name: Dusk
          image: { src: /screens/theme-dusk-en.webp, width: 960, height: 600, alt: Voltip's home page in the Dusk theme }
        - name: Mist
          image: { src: /screens/theme-mint-en.webp, width: 960, height: 600, alt: Voltip's home page in the Mist theme }
        - name: Deep Sea
          image: { src: /screens/theme-deepsea-en.webp, width: 960, height: 600, alt: Voltip's home page in the Deep Sea theme }
        - name: Warm
          image: { src: /screens/theme-warm-en.webp, width: 960, height: 600, alt: Voltip's home page in the Warm theme }
        - name: Graphite
          image: { src: /screens/theme-graphite-en.webp, width: 960, height: 600, alt: Voltip's home page in the Graphite theme }

  prompts:
    title: Write your prompts by speaking them
    intro: You read the text first, then send it to Claude Code, Codex or another coding agent.
    labels:
      said: What you said
    examples:
      - said: so I want a little to-do list web app um you should be able to add delete and check off items and the data stays in the browser no backend and it needs a dark mode and it has to work on a phone too and uh no frameworks only plain html css and javascript and when you're done tell me how to run it locally
        label: Written with the Prompt optimizer preset
        written: "Please create a little to-do list web app with the following requirements:"
        list:
          - Add, delete, and check off items.
          - Data stays in the browser (no backend).
          - Include a dark mode.
          - Work on a phone.
          - Use only plain HTML, CSS, and JavaScript (no frameworks).
          - Provide instructions on how to run it locally.
      - said: in src slash main dot rs change the timeout in handle request from thirty seconds to fifteen then run cargo test
        label: Written in the Coding scene
        written: In `src/main.rs` change the timeout in handle request from thirty seconds to fifteen, then run `cargo test`.
    columns:
      - title: Switches with your editor and terminal
        text: With the Coding scene on, code, commands, paths, identifiers and Markdown stay the way you said them.
        apps:
          - { name: VS Code, mark: vscode }
          - { name: Cursor, mark: cursor }
          - { name: Kiro, mark: kiro }
          - { name: JetBrains, mark: jetbrains }
          - { name: iTerm2, mark: iterm2 }
          - { name: Warp, mark: warp }
          - { name: Ghostty, mark: ghostty }
          - { name: Alacritty, mark: alacritty }
          - { name: WezTerm, mark: wezterm }
      - title: AI tools can improve recognition
        text: Over MCP, Claude Code, Codex and other tools can read the history and the dictionary, find the words that keep coming out wrong, and add entries and rules with your permission. Every change can be undone.
        link: /recognition/mcp
        linkText: Connect AI tools
    note: These texts are real output from GPT-OSS 120B with the app's built-in prompts; other models may word them differently.

  ways:
    title: "Three keys,\nthree ways to talk"
    label: Ways to speak
    alt: "The lower right of the keyboard: the black main key with the Voltip mark is Right Alt; next to it are the slash key and Right Shift."
    items:
      - name: Talk
        way: talk
        text: Tap and release Right Alt, then speak. Press it again to insert the tidied text at your cursor.
        done:
          src: /screens/take-daily-done-en-light.webp
          dark: /screens/take-daily-done-en-dark.webp
          width: 1320
          height: 445
          alt: "The final text in the overlay: Let's push Thursday's release to next Monday. Testing still has three issues. I'll let everyone know once they're fixed."
      - name: Translate
        way: translate
        text: Hold Right Alt, press Right Shift, then speak. Only the translation is written; your own words stay in the history. Select text, hold Right Alt and press the period key to translate that text instead.
        done:
          src: /screens/take-translate-done-en-light.webp
          dark: /screens/take-translate-done-en-dark.webp
          width: 1320
          height: 527
          alt: "The final text in the overlay: Por favor, mueve la reunión a las tres de la tarde de mañana. Necesito un poco más de tiempo para preparar el material."
      - name: Assistant
        way: ask
        text: Hold Right Alt, press /, then speak. Ask anything, or select text first to ask about it or have it changed.
        done:
          src: /screens/take-ask-reply-en-light.webp
          dark: /screens/take-ask-reply-en-dark.webp
          width: 1320
          height: 668
          alt: "The assistant's answer in the overlay: The error means port 8080 is already being used by another process; stop that process or run your server on a different port."
    note: On a Mac the main key is Right Option. It can also be Right Ctrl, Fn on a Mac or a mouse button, and you can hold it while you speak instead. On Linux (X11), Ctrl + Alt + Y translates, Ctrl + Alt + U translates the selected text and Ctrl + Alt + Q starts the assistant. See [Shortcuts and recording modes](/dictation/shortcuts).

  presets:
    title: The same words, written four ways
    intro: A preset decides how your words are tidied. You can read every preset's prompt, or copy it and change it.
    label: Presets
    saidLabel: What you said
    said: Um, so, let's, uh, push Thursday's release to next Monday. And, like, testing still has two issues, oh wait, no, three. I'll let everyone know once they're fixed.
    outputs:
      - name: Proofread
        label: "Proofread, the default: fixes typos and punctuation, removes filler words"
        text: Let's push Thursday's release to next Monday. Testing still has three issues. I'll let everyone know once they're fixed.
      - name: Key points
        label: "Key points: several matters as a list"
        text: "- Push Thursday's release to next Monday.\n- Testing still has three issues; will inform everyone once they're fixed."
      - name: Formal
        label: "Formal: complete, formal written language"
        text: Push Thursday’s release to next Monday. Testing still has three issues; I will let everyone know once they are fixed.
      - name: In Spanish
        label: "Formal, with Español as the output language: tidied, then translated"
        text: Pospongamos el lanzamiento del jueves para el próximo lunes. Las pruebas aún presentan tres problemas; informaré a todos una vez que se solucionen.
        lang: es
    scenes:
      - title: Coding
        text: Uses Proofread and keeps code, commands, paths and identifiers as they are.
        apps:
          - { name: VS Code, mark: vscode }
          - { name: Cursor, mark: cursor }
          - { name: Kiro, mark: kiro }
          - { name: JetBrains, mark: jetbrains }
          - { name: iTerm2, mark: iterm2 }
          - { name: Warp, mark: warp }
      - title: Office writing
        text: Uses Formal, with complete sentences, natural paragraphs and no invented greetings or facts.
        apps:
          - { name: Notion, mark: notion }
          - { name: Obsidian, mark: obsidian }
          - { name: Thunderbird, mark: thunderbird }
          - { name: LibreOffice Writer, mark: libreoffice-writer }
      - title: Chat
        text: Uses Casual chat, with short, conversational sentences and no closing full stop.
        apps:
          - { name: WeChat, mark: wechat }
          - { name: QQ, mark: qq }
          - { name: Telegram, mark: telegram }
          - { name: Discord, mark: discord }
    note: With scenes on, the app you are writing in picks the preset. The four texts are real output from GPT-OSS 120B; other models may word them differently.

  modes:
    title: Where your voice goes
    intro: Switch between local recognition, the built-in service and your own cloud provider at any time.
    columns:
      - name: On this computer
      - name: Built-in service
        tag: Default
      - name: Your provider
    rows:
      - name: Where the recording goes
        cells: [It stays on this computer, "Voltip's server, which keeps neither recordings nor text", Only to the provider you choose]
      - name: Cost
        cells: [Free, "Free, with a daily limit per device", "The provider's prices; some have a free allowance"]
      - name: What you need
        cells: ["One model download, 128 MB to 1.7 GB", Nothing, "The provider's API key, kept in the system keychain"]
      - name: Without internet
        cells: [Works as usual, Needs a connection, Needs a connection]
      - name: Models
        cells: ["Qwen3-ASR, SenseVoice Small, Paraformer, MedASR", Qwen3-ASR 1.7B, Your choice]
    vendors:
      title: Speech providers
      items:
        - { name: OpenAI, mark: openai }
        - { name: Groq, mark: groq }
        - { name: xAI Grok, mark: xai }
        - { name: Mistral AI, mark: mistral }
        - { name: SiliconFlow, mark: siliconflow }
        - { name: Alibaba Cloud Model Studio, mark: aliyun }
        - { name: Doubao Speech, mark: volcengine_speech }
        - { name: Tencent Cloud, mark: tencent }
        - { name: iFlytek, mark: iflytek }
        - { name: Baidu AI Cloud, mark: baidu }
        - { name: StepFun, mark: stepfun }
        - { name: Zhipu GLM, mark: glm }
        - { name: Xiaomi MiMo, mark: mimo }
        - { name: OpenAI-compatible, icon: plug }
    note: AI polish, translation and the assistant send text only, never audio. The built-in AI polish closes on January 15, 2027; from then on you need an AI service of your own, or Ollama on your computer. On an NVIDIA L40S, Qwen3-ASR 0.6B recognised 16 seconds of Chinese speech in 0.16 s, and in 2.87 s on 8 processor threads. See [Privacy](/privacy), [Local recognition](/recognition/local) and [Cloud services](/recognition/cloud).

  phone:
    title: Your phone as a microphone and keyboard
    intro: Pair an Android phone with the computer, hold to talk on the phone, and the text appears at the computer's cursor.
    image:
      src: /screens/phone-pair-en-light.webp
      dark: /screens/phone-pair-en-dark.webp
      width: 2283
      height: 666
      alt: The Phone page on the computer shows the pairing QR code and six-digit code.
    narrow:
      src: /screens/phone-live-en-light.webp
      dark: /screens/phone-live-en-dark.webp
      width: 760
      height: 148
      alt: Phone microphone shows that the Pixel 8 is online and ready for hold to talk.
    caption: Pairing and connection status on the computer’s Phone page.
    items:
      - title: Pair once with a QR code
        text: Scan the code and confirm on your phone. You can also enter six digits and compare the security code on both devices.
      - title: Encrypted end to end
        text: The two connect on any network; the relay forwards encrypted data only.
      - title: Send text and the clipboard
        text: What you type or copy on the phone is written on the computer.
      - title: Works on its own
        text: With no computer online, you can dictate on Android and edit transcripts saved on the phone. [How the phone works](/phone/)

  more:
    label: More features
    items:
      - title: Dictionaries and rules
        text: Enable one or more dictionaries, or let each app pick its own set. Rules make the final changes to your text.
        link: /recognition/dictionary
      - title: System audio, long recordings
        text: Record the microphone, the system audio, or both, for up to 2 hours at a time, and export SRT subtitles or text.
        link: /dictation/shortcuts#recording-source
      - title: Fallback models
        text: Recognition and AI polish each keep a list of up to 8 models. When one runs out of quota, Voltip moves on to the next.
        link: /recognition/cloud#when-a-model-s-quota-runs-out
      - title: Local speech service
        text: Other programs send a recording to an OpenAI-compatible API and get back text that went through the same steps. By default only this computer can connect.
        link: /recognition/service

  install:
    title: Install it with one command
    cards:
      - name: Windows 10 and 11
        lines: ["Installer or portable zip, x64", GPU acceleration with Vulkan]
      - name: macOS 11 or later
        lines: [A dmg for Apple silicon and one for Intel, GPU acceleration with Metal]
      - name: Linux
        lines: [".deb or AppImage, x64", "X11 and Wayland, GPU acceleration with Vulkan"]
      - name: Android 8.0 or later
        lines: ["APK, 64-bit Arm", "The paired computer recognises the speech, or the phone does"]
    note: The command picks the right package for the computer, checks it against the release's SHA256SUMS and installs it. Every package and its checksum are on the [releases page](https://github.com/sunerpy/voltip/releases); the [install guide](/guide/install) covers each platform. An iOS app is planned for a later release. Packages for Windows on ARM and Linux on ARM are not planned for now.

  faq:
    title: Questions
    intro: More questions and troubleshooting are on the [Questions](/reference/faq) page.
    items:
      - q: Can I use Voltip without an internet connection?
        a: Yes, with a [local model](/recognition/local). Download it once; recognition then works offline. AI polish needs a service, unless you run Ollama on your computer.
      - q: Does Voltip listen all the time?
        a: No. Voltip uses the microphone only while recording or testing it. Voltip has no wake word and does not stop when it hears silence.
      - q: Where do my recordings and text go?
        a: It depends on the services you choose. Local recognition sends nothing; cloud recognition sends the recording to the built-in service or the provider you set up; AI polish, translation and the assistant send text only, never audio, and only to the AI service in use. See [Privacy](/privacy).
      - q: Does the built-in service cost anything or need a key?
        a: No. The built-in speech recognition is free and needs no key. The Voltip project runs it and all users share it, so each device has a [daily limit](/recognition/cloud#built-in-usage). The built-in AI polish needs no key either and [closes on January 15, 2027](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027).
      - q: What does AI polish need?
        a: "Until January 15, 2027, nothing: the built-in AI polish needs no key. [From then on](/recognition/cloud#built-in-ai-polish-closes-on-january-15-2027), polish, translation and the assistant need an AI service of your own; without one, the recognised text is inserted as it is. We recommend a Groq key, which takes about 3 minutes to set up; see [Free AI polish with Groq](/recognition/groq)."
      - q: Do I have to hold the shortcut the whole time?
        a: No. By default you press once to start and once more to stop. You can also choose Hold to talk, or Hold or press, where a short press locks the recording. A recording stops on its own at the length you set. See [Shortcuts and recording modes](/dictation/shortcuts).
      - q: My network needs a proxy
        a: Choose how Voltip connects under Settings → Connections → Network proxy. It follows the system's proxy settings by default, or uses a proxy server you enter. Recognition, polish, model downloads, updates and the connection to your phone all follow this setting.
      - q: Are the packages signed?
        a: The Windows installer is not code-signed yet, so SmartScreen warns on the first start. The macOS app is signed with the project's own certificate but not notarized by Apple, so you confirm it once on first opening. Every release comes with SHA256SUMS and build attestations, and the one-line install checks the download against SHA256SUMS. See [Install](/guide/install).
      - q: Is there an iPhone app?
        a: An iOS app is planned for a later release. An Android app is available now.

  closer:
    title: Download Voltip
    body: Free for Windows, macOS, Linux and Android, with the source code under AGPL-3.0.
    actions:
      - { text: Download, link: /guide/install, theme: brand }
      - { text: GitHub, link: "https://github.com/sunerpy/voltip", theme: alt }
---

<HomePage>

::: code-group

```powershell [Windows]
irm https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.ps1 | iex
```

```bash [Linux and macOS]
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh
```

:::

</HomePage>
