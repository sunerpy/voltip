# docs/site — the pages of voltip.firlab.app

This directory holds the words of the Voltip website: English at `docs/site/`, Chinese at
`docs/site/zh/`, one file per page and the same path in both languages. Everything else
(the VitePress configuration, the theme, the components and the deployment) lives in
[`sunerpy/firlab`](https://github.com/sunerpy/firlab) under `voltip/`.

| Path | Published at |
| --- | --- |
| `index.md`, `zh/index.md` | `/`, `/zh/` (home pages) |
| `guide/`, `dictation/`, `recognition/`, `phone/`, `reference/` | the user guide |
| `privacy.md`, `roadmap.md`, `developers.md` | reference pages |
| `docs/{architecture,dictation,frontend,pairing,protocol,threat-model,state-machines,feedback}.md` | `/zh/dev/*`, as they are; `/dev/*` is a generated English pointer |
| `public/` | site root (`/voltip-logo.svg`, `/screens/*.webp`, `/community/*`) |
| `tools/` | helpers for authors; not published |

## How a change reaches the site

1. A pull request that touches these files runs `.github/workflows/docs-site.yml`: it
   checks out the public firlab repository, syncs this directory into it and builds the
   site. A dead link, an unknown component or a malformed home page fails the check.
2. After the merge, `.github/workflows/publish-site.yml` runs firlab's
   `voltip/scripts/sync-voltip-docs.sh` and commits the result to firlab's `main` as
   `docs(voltip): sync from voltip@<sha>`.
3. firlab's `deploy-voltip.yml` builds the site and deploys it to Cloudflare Pages.

The footer of every page names the Voltip commit its content came from.

## Preview

```bash
git clone https://github.com/sunerpy/firlab ../firlab    # once
../firlab/voltip/scripts/sync-voltip-docs.sh "$PWD"
cd ../firlab/voltip && pnpm install --frozen-lockfile && pnpm dev
```

Run the sync again after each edit. It stops with a message when a page has no
counterpart in the other language, uses a component the site does not register, or uses
a word from the lists below.

## Writing

- Say what the reader does, sees and gets. User pages never name the internals: no
  crate or file names, no `§`, IPC, `UiState` or `voltip-core`. `developers.md` is the
  exception.
- Use standard, readable written language, the register of Apple's and Microsoft's
  Chinese documentation: 「未设置」「尚未下载」「无法连接」「仅保存在本机」. No colloquial
  words (还没、没能、免得、搭的、咋、啥; just, gonna, stuff), no stacked explanations, no
  promises in the voice of a person. The sync script rejects the colloquial words and
  the internal terms of `packages/shared/src/i18n/copy.test.ts`; keep its lists in step
  with that test.
- One word per concept, the word the app uses: 首页, 历史记录, 词典, 规则, 语音模型,
  润色与问答模型, AI 服务, 润色预设, 备用模型, 手机, 悬浮窗, 快捷键, 系统音频, 写入 (the text
  goes to the cursor), 说话 / 翻译 / AI 助手 (the three ways to speak), 语音提问 /
  语音编辑 (the assistant's two uses). 「本地」 is processing on this computer (本地模型,
  本地识别), 「本机」 is this device.
- Chinese pages keep English only for product names, model names and keys, with a space
  between Chinese and Latin text. Headings end without a full stop.
- The first sentence of a page says what the page helps with.
- Every number has a source: model sizes come from the model catalogue, measured
  timings name the hardware.
- Both languages have the same sections in the same order.
- A feature that is not released goes in its own section with
  `<StatusTag status="building" />` and is never described as available.
- No real host name, token or key, in the text or in a screenshot (`AGENTS.md`,
  "Secrets and hosts").

## Components

Pages may use these components and no others:

| Component | Use |
| --- | --- |
| `<StatusTag status="available \| building \| planned" />` | release state, shown as text |
| `<ScreenFigure src dark? width height alt caption? />` | a screenshot; `dark` is the same screen in the dark theme |
| `<VideoFigure src poster width height title caption? />` | a video with its poster; nothing loads until it plays |
| `<QrCode src alt caption? size? />` | a QR code on a white plate in both themes |
| `<Badge>` | VitePress's own badge |
| `<TryVoltip />` | the online try page (`guide/try.md`) only, a `layout: page` with `pageClass: vt-try-page` and `sidebar: false`, so no sidebar or outline competes with it; its API is firlab's `voltip/functions/`, and its own words (buttons, the line on what is kept, the link to the app) are firlab's `try/strings.ts` |
| `<HomePage>` | Home pages only. Keep the Markdown code group with the two install commands inside this component. |

## The home pages

Edit `index.md` and `zh/index.md` together. Both set `layout: home` and `markdownStyles: false`.
`hero` holds the heading, introduction and links to Install and Try. `home` follows `HomeV3` in
FirLab's `voltip/src/.vitepress/theme/data/home-schema.ts`. The build checks the fields and links.
Deploy support for new components and assets in FirLab before merging the pages that use them.

| Key in `home` | Shown on the page |
| --- | --- |
| `take` | The black key's dictation example, with a still, timed frames, hints and caption |
| `film` | An optional inline player in the first screen, with wide and portrait files, posters, play label, caption and error text |
| `polish` | What was said, what was written, and examples of corrections |
| `scenes` | Questions and edits, translation, coding prompts and the ten theme images |
| `prompts` | Spoken requests, the resulting prompts and links to guides |
| `ways` | Key combinations and results for dictation, translation and the assistant |
| `presets` | One utterance with several outputs and the apps that use them |
| `modes` | A comparison of recognition options and their providers |
| `phone` | A pairing screenshot (`image`), an optional crop for small displays (`narrow`), a caption and features |
| `more` | Links to additional features |
| `install` | Platform cards and links below the install commands |
| `faq`, `closer` | Questions, answers and the closing actions |

Images carry `src`, `width`, `height` and `alt`, with an optional `dark` source. The first two
images in `scenes.themes.items` are the light and dark desktop previews in the film cover.
Keep them in that order. Use the app and vendor marks listed in `home-schema.ts`. Where an
official mark is unavailable or its terms rule out this use, write the name in the text.

In a title, `|` marks a possible line break. A quoted `\n` forces one. Fields marked `inline` in
the schema support `~~removed words~~` and `[links](/path)`, including fragments and HTTPS links.
Use the recording's exact words and results in demonstrations. Label examples as such and
name the model used for real results. Keep version numbers off the home pages and link to
the releases page from the install section.

## Screenshots

Screenshots are WebP files in `public/screens/`, named `<page>-<lang>-<theme>.webp`. They come
from the desktop front end running on the mock backend, which shows no real host:

```bash
pnpm -C apps/desktop dev --host 127.0.0.1 --port 1430
```

1. Open it at 1440 × 900 as `/?refine=retired&keys=groq&llm=groq` — Groq polishes and the
   built-in AI polish has closed — and navigate inside the app: a full reload resets the mock.
   Until the closing, the Groq page's card and key pictures are taken at
   `/?refine=announced&reminder=dismissed` instead; retake those two after it.
   Switch the theme with the sidebar's theme button — 明亮 (Light) for the `light` captures,
   暗黑 (Dark) for the `dark` ones, the pair a new install starts with — and the language in
   设置 › 通用与外观. The
   overlay sheet has no sidebar: go back home to switch, then return to `/overlay`. For the
   dictionary's learning suggestions, add `&history=suggestions`: the sample history
   then has older polished takes, so some pairs are seen twice or more, and takes the user
   corrected, two with Learn from selection and one tracked in the input field, so all three
   sources show. The home page's captures show a longer history, with several kinds of takes
   and applications. Use `setHistory` on the mock backend, apply the recommended keys with
   `settings_apply_recommended_keys` and check that Home shows Right Alt and press to start.
   Keep the README screenshots and the theme previews on this same setup.
2. Page captures are viewport screenshots at device pixel ratio 1, saved as WebP at
   quality 85.
   The updates page's What's new dialog, `whats-new-<lang>-light.webp`, opens by itself at
   `/?refine=retired&keys=groq&llm=groq&prompt=whats_new&since=0.4.0` with the lists the app
   carries. Once closed it takes the day and does not come back. For English, open
   `/?refine=retired&keys=groq&llm=groq` instead, switch the language in the app, go back home,
   and call `setPrompts({ whats_new: { since: "0.4.0", running: "<newest list>" } })` on the mock
   backend (found as in step 3). The dialog's own screenshots are the app's, not the
   site's: `docs/frontend.md` §7.3 says how they are taken.
3. The overlay pills, `overlay-<state>-<lang>-<theme>.webp`, come from `/overlay` at device
   pixel ratio 2. The result card of
   the output page, `overlay-card-<lang>-<theme>.webp`, is the sheet's result-card tile. For
   each language and theme, save a viewport screenshot as `<dir>/overlay-<lang>-<theme>.png`
   (scroll the card into view first if the viewport ends above it), and the pills' surfaces as
   `<dir>/overlay-<lang>-<theme>.json` from the page. A pill is one surface or two, the box of
   text and the capsule: `[data-pill-surface]` marks each, and each has a corner radius of its
   own.

   ```js
   JSON.stringify({
     dpr: devicePixelRatio,
     surfaces: Object.fromEntries([
       ...['listening', 'processing', 'inserted'].map((state) => [state, `[data-layout][data-state="${state}"]`]),
       ['card', '[data-testid="overlay-card"]'],
     ].map(([state, selector]) => [
       state,
       [...document.querySelector(selector).querySelectorAll('[data-pill-surface]')].map((surface) => {
         const r = surface.getBoundingClientRect();
         return { x: r.x, y: r.y, w: r.width, h: r.height, r: parseFloat(getComputedStyle(surface).borderTopLeftRadius) };
       }),
     ])),
   })
   ```

   Then cut the pills out onto a canvas at least as wide as the widest pill, and check
   `og.svg` after a new cut, since it gives the image a fixed size. A `ScreenFigure` fills
   the text column, so the card goes in the middle of a canvas as wide as the column
   (688 px) with 20 px above and below, where it shows at its real size; set the printed
   size as `width` and `height` of its `ScreenFigure` on both languages'
   `dictation/output.md`:

   ```bash
   python3 docs/site/tools/crop-overlay.py --width 440 --out docs/site/public/screens <dir>/overlay-*-*.png
   python3 docs/site/tools/crop-overlay.py --states card --width 688 --pad 20 --out docs/site/public/screens <dir>/overlay-*-*.png
   ```

   The shortcuts page's pill with live text, `overlay-live-<lang>-<theme>.webp`, is a
   listening pill with its caption and preview tag, cut like the card. Open
   `/overlay?state=live`, find the mock backend from the devtools console (the
   `memoizedProps.backend` of a fiber under `#root`), call `invoke("dictation_start")`, and
   once the caption reads 把这段逻辑抽成一个 helper call `clearLiveTimers()` so it stays.
   For English, first replace the caption through
   `emitPhase({ ...phase, live: { ...phase.live, current: "Pull this logic out into a helper" } })`.
   Save the surfaces of `[data-testid="overlay-window"]` as `live`, then:

   ```bash
   python3 docs/site/tools/crop-overlay.py --states live --width 688 --pad 20 --out docs/site/public/screens <dir>/overlay-*-*.png
   ```

   The smart home page's answer card, `overlay-answer-<lang>-<theme>.webp`, is the sheet's first
   answer tile (`[data-testid="overlay-answer-card"][data-sample="done"]`: a corrected command
   whose three targets were all done). It sits below the result card, so save its own viewport
   screenshot with the tile in view, in another `<dir>`, and the surfaces of that tile as
   `answer`; cut it like the card and set the printed size on both languages'
   `dictation/smart-home.md`:

   ```bash
   python3 docs/site/tools/crop-overlay.py --states answer --width 688 --pad 20 --out docs/site/public/screens <dir>/overlay-*-*.png
   ```

4. The home pages' phone panels, `phone-pair-<lang>-<theme>.webp` and
   `phone-mic-<lang>-<theme>.webp`, show the open pairing card (`.pairing-open`) and the
   connection panel (`.device-connection`) on the 手机 page. Use a paired mock phone online. Capture the page at device pixel
   ratio 2 as `<dir>/phone-<lang>-<theme>.png`, read each card's `getBoundingClientRect()`,
   double it, and crop with twice the computed corner radius. Both the light and dark
   themes use a 14 px radius for these cards.

   ```bash
   python3 docs/site/tools/crop-card.py --rect <x,y,width,height> --radius 28 \
       <dir>/phone-zh-light.png docs/site/public/screens/phone-pair-zh-light.webp
   ```

   Use the pairing card for `phone.image`. For `phone.narrow`, crop the first row from the
   top left of `phone-mic-<lang>-<theme>.webp` at 760 px wide, twice the row's CSS height and
   a 28 px corner radius. Save it as `phone-live-<lang>-<theme>.webp`. Update the dimensions
   and alt text of both images in the matching home page.
5. For the keyboard demonstration and result examples, use the actual recording's words and
   the live overlay from step 3 at 1002 CSS pixels wide and device pixel ratio 3. Export both
   themes as `take-<example>-<lang>-<theme>.webp`. For a live frame set `live.current`
   on the `listening` phase. For a final frame use `done` with `via: "paste"` or `replied`
   for an answer. Hide the waveform canvas where `wave` is set. The page draws it in the
   colour of `talk`, `translate` or `ask`.

   For `take.frames` use the same canvas as `take.still`, 1100 × 371 px. Align the frames
   along the bottom and stack them with 12 px of padding after each, including the last.
   `take.frames.at` gives each live frame's start time in seconds. Match the timer in the
   image to the elapsed whole seconds in both themes. The final frame shows the inserted
   text and has no timestamp.

   For `scenes.themes.items`, capture the same Home view at 1440 × 900 and device pixel
   ratio 2 in each theme. Resize the 2880 × 1800 images to 960 × 600 with Lanczos, then
   encode `theme-<theme>-<lang>.webp` at quality 91. Check both languages.
6. Look at every image before committing it. The host guard does not read images.

Capture again when the interface's text or layout changes. The READMEs show
`home-en-light.webp` and `home-zh-light.webp` too, and the `dark` ones to a reader whose GitHub
is dark: a new capture updates them as well, and a rename has to change both READMEs.

## Videos and QR codes

FirLab serves the films from `voltip/src/public/media/`. For each of `en` and `zh`, the wide
file is `voltip-film-<lang>.mp4` and the phone cut is `voltip-film-<lang>-portrait.mp4`.
Replace `.mp4` with `-poster.webp` for each poster. Keep each MP4 under 25 MiB for Cloudflare
Pages and encode H.264 with `-movflags +faststart`. Captions are part of the picture.
Update `home.film` in both home pages and the wide video and chapter times in both
`guide/what-is-voltip.md` pages. Keep the previous tutorial anchors for existing links.
Check that a click starts playback in place, a portrait phone gets the upright cut and
the keyboard example remains available when the film is missing.

The READMEs embed 720p copies uploaded as GitHub attachments (GitHub plays only those, up to
10 MB). Upload a new copy by dropping it into a comment box of this repository and posting the
comment, then replace the `https://github.com/user-attachments/assets/…` line in both READMEs.
Check that the link opens without logging in: `curl -sI <link>` answers 302, while 404 means
the file is visible to signed-in users only.

`public/community/` holds the three codes of the community page, which the READMEs use too:
`telegram-group.png`, `wechat-group.png` and `wechat-official-account.jpg`. Check that a code
still scans after every edit.

- The Telegram code holds the same invite link as the text link beside it: if the link
  changes, replace the code and the link in both community pages and both READMEs together.
  Telegram's own export leaves less than one module of margin, so pad it with white to a
  quiet zone of four modules.
- The WeChat group's code expires after seven days, so replace `wechat-group.png` every week,
  under the same name: crop WeChat's share card to the code with a quiet zone of four
  modules, and drop the members' avatars.

## Reviews

- **2026-09-29, copy (Sepia refactor: professional pass and style pass).** Author and executor:
  Claude, release not in Sepia's tables, so its Claude prose layers applied as priors. Venue
  corpus: the app's own interface copy (`packages/shared/src/i18n/`) and this file's rules. The
  vocabulary scan over every user page found two technical uses (a silent install, UAC
  elevation), no cluster. The checklist failed three things, all fixed: a "Not X / Not Y / Not Z"
  list on *What is Voltip* (now two plain paragraphs), an idiom on the home page ("at a glance"),
  and three pages without an opening sentence that says what they help with (quick start,
  updates, FAQ). Two measured timings were missing their hardware (SenseVoice's CPU timing, the
  first run on a graphics card in the FAQ); both now name it. The same review also stopped the
  pages from presenting two unfinished things as done: permissions kept across macOS updates
  between fixed-certificate releases (not yet checked on a real Mac, see
  `docs/acceptance/macos/manual-checklist.md` item 15) and iOS, which is now listed as planned.

