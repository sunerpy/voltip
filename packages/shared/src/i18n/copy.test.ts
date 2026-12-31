// Interface copy guard (docs/frontend.md §8「界面文案」): no leaf of either dictionary uses the
// internal words the interface used to leak (「核心」「热键后端」「边沿」「注入」「LLM」…), and none
// slips into colloquial wording (「还没」「没能」, "just"): the register is standard, readable product
// text. Three kinds of keys are exempt: the overlay spec sheet's (`/overlay`, loaded in dev builds
// only; this test checks that no release module reads them), the words the settings are searched by
// (matched, never shown: people still type 「热键」; checked below too) and the technical-details
// lines, which alone may name the cryptography.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { LOCALES, MESSAGES, type MessageTree, leafPaths, lookup } from "./index";

/** Words the Chinese interface does not use, each with the word that replaces it. */
const ZH_JARGON: ReadonlyArray<readonly [RegExp, string]> = [
  [/核心/, "（不出现）"],
  [/后端/, "快捷键方式"],
  [/边沿/, "按下 / 松开"],
  [/注入|投递/, "送出 / 粘贴到光标处"],
  [/(?<![A-Za-z])LLM/, "AI"],
  // A model's own name may carry it (Qwen3-ASR; MedASR, user decision 2026-11-30).
  [/(?<!Qwen3-)(?<!Med)ASR/, "语音识别"],
  [/握手/, "建立加密连接"],
  [/对端/, "对方设备"],
  [/票据/, "配对信息"],
  [/枚举/, "查找"],
  [/持久化/, "保存"],
  [/TTL/, "有效期"],
  [/(?<!Silero )VAD/, "静音检测"],
  [/UIPI|提权/, "以管理员身份运行的窗口"],
  [/状态机/, "（不出现）"],
  [/热键/, "快捷键"],
  [/收音/, "录音"],
  [/\.json\b/, "这台电脑上"],
];

/** The same list for the English interface. */
const EN_JARGON: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcore\b/i, "(nothing)"],
  [/\bbackends?\b/i, "shortcut method"],
  [/\bedges?\b/i, "press / release"],
  [/\binject/i, "send / paste at the cursor"],
  [/(?<![A-Za-z])LLMs?\b/, "AI"],
  [/(?<!Qwen3-)\bASR\b/, "speech recognition / transcription"],
  [/handshake/i, "encrypted connection"],
  [/\bpeers?\b/i, "the other device"],
  [/\btickets?\b/i, "pairing info"],
  [/enumerat/i, "look for"],
  [/persist/i, "save"],
  [/\bTTL\b/, "valid for"],
  [/(?<!Silero )\bVAD\b/, "silence detection"],
  [/UIPI|\belevated\b/i, "runs as administrator"],
  [/state machine/i, "(nothing)"],
  [/\bhotkeys?\b/i, "shortcut"],
  [/\bchords?\b/i, "shortcut / key combination"],
  [/\.json\b/, "on this computer"],
];

/** Colloquial wording the standard register avoids (user decision 2026-09-29: 规范、易读，不用
 *  大白话), with the written form to use instead. */
const ZH_COLLOQUIAL: ReadonlyArray<readonly [RegExp, string]> = [
  [/还没/, "尚未 / 未"],
  [/没能/, "未能 / 无法"],
  [/免得/, "以免"],
  [/搭的|咋|啥/, "（书面说法）"],
  // Screenshot check 2026-09-29: 「说说哪里不好用」「换一个范围试试」「试试 主题 / …」.
  [/说说|试试|看看/, "（书面说法：请描述 / 可选择 / 例如）"],
];
const EN_COLLOQUIAL: ReadonlyArray<readonly [RegExp, string]> = [
  // "Just now" is the standard relative-time label.
  [/\bjust\b(?! now)/i, "(cut it)"],
  [/\bgonna\b|\bstuff\b/i, "(written form)"],
];

/** Cipher and protocol names: only in a technical-details line. */
const CRYPTO = /X25519|Ed25519|ChaCha20|Poly1305|HKDF|Noise XX|AES-GCM|SHA-?256/i;

/** The lines the interface shows under 技术细节 / Technical details. */
const TECHNICAL_KEYS: ReadonlySet<string> = new Set(["devices.syncPanel.crypto"]);

/** Keys the overlay spec sheet alone reads (`OverlaySheet.tsx`, `import.meta.env.DEV` only): design
 *  notes and sample values, exempt from the word list. A trailing dot is a whole subtree. */
const SPEC_SHEET_ONLY: readonly string[] = [
  "overlay.heading",
  "overlay.label.",
  "overlay.fallbackText",
  "overlay.captionEngine",
  "overlay.captionCommitted",
  "overlay.captionTail",
  "overlay.expanded",
  "overlay.anatomy",
  "overlay.anatomyBody",
  "overlay.toastTitle",
  "overlay.toast.",
  "overlay.fallback.",
  "overlay.failures.",
  "overlay.causes.",
  // docs/dictation.md §36: the sample answers of the home take's answer cards.
  "overlay.answer.",
];

/** What the settings search matches besides the labels (docs/frontend.md §4): old names and the
 *  words other programs use. Only the catalogue reads them, and only to compare. */
const SEARCH_KEYWORDS = "settingsSearch.keywords.";

/** What may speak of holding and releasing: the ways to start and stop a take that hold the key, the
 *  notice after an update that says where to choose them, a key held for its second key, the
 *  recorder and the check of the keys, the pill dragged by hand, and the phone's button. Everything
 *  else is read under every way (按一下开始，再按一下结束 is the default), where a release ends
 *  nothing: it says 录音结束后. */
const ABOUT_HOLDING: readonly string[] = [
  "activation.",
  "home.guide.title.hold",
  "home.guide.how.hold",
  "home.guide.finish.release",
  "home.keysNotice.body.press",
  "onboarding.lede.trial.hold",
  "onboarding.trial.placeholder.hold",
  "onboarding.hotkey.edge",
  "settings.hotkey.capabilities.hold",
  "settings.hotkey.recording",
  "settings.hotkey.activationHelp",
  "settings.hotkey.holdThresholdHelp",
  "settings.hotkey.modes.lede",
  "settings.hotkey.solo.help",
  "settings.hotkey.solo.otherKeys",
  "settings.appearance.overlayHelpMovable",
  "ui.pill.label.cancel-armed",
  "ui.pill.caption.cancel-armed",
  "devices.live.",
  "mobile.welcome.intro",
  "mobile.mic.",
  "mobile.bubble.",
  "mobile.feedback.pasteReady",
];
/** Where the English "release" is a version. */
const EN_RELEASES: readonly string[] = [
  "settings.brief.about.",
  "update.",
  "mobile.about.",
  "whatsNew.",
];

/** The help under each row of 设置 › 说话. */
const SPEAK_HELP: readonly string[] = [
  "settings.hotkey.shortcutHelp",
  "settings.hotkey.solo.help",
  "settings.hotkey.modes.lede",
  "settings.hotkey.modes.ledeSelected",
  "settings.hotkey.modes.askComboHelp",
  "settings.hotkey.modes.translateSelectionComboHelp",
  "settings.hotkey.modes.translateSelectionShortcutHelp",
  "settings.hotkey.modes.targetsHelp",
  "settings.hotkey.modes.recommendedHelp",
  "settings.hotkey.editShortcutHelp",
  "insertCheck.settings.copyLastHelp",
  "learn.settings.help",
  "settings.hotkey.homeShortcutHelp",
  "settings.hotkey.extraRecordingHelp",
  "settings.hotkey.holdThresholdHelp",
  "settings.microphone.sourceHelp",
  "settings.microphone.deviceHelp",
  "settings.microphone.outputHelp",
  "settings.microphone.echoCancelHelp",
  "settings.microphone.readySoundHelp",
  "settings.dictation.maxHelp",
  "engines.languageHelp",
  "engines.chineseScript.note",
  "engines.livePreview.note",
  "engines.livePreview.providerHelp",
  "engines.livePreview.localHelp",
  "engines.outputMode.note",
  "engines.injectHelp",
  "settings.dictation.clipboardAfterHelp",
  "settings.dictation.switchedHelp",
  "insertCheck.settings.checkHelp",
  "insertCheck.settings.followHelp",
  "insertCheck.settings.stayHelp",
  "settings.dictation.doneDwellHelp",
];

function specSheetOnly(path: string): boolean {
  return SPEC_SHEET_ONLY.some((key) => (key.endsWith(".") ? path.startsWith(key) : path === key));
}

function leafText(tree: MessageTree, path: string): string {
  const leaf = lookup(tree, path);
  return typeof leaf === "string" ? leaf : Object.values(leaf ?? {}).join(" ");
}

/** The words a reader sees: `{hotkey}` is filled in by the code, not read as the word. */
function shownWords(text: string): string {
  return text.replaceAll(/\{\w+\}/g, "");
}

const repo = resolve(import.meta.dirname, "../../../..");

/** Every TypeScript module that ships: the web sources minus tests, the spec sheet and the
 *  dictionaries themselves. */
function releaseSources(): string[] {
  const roots = ["apps/desktop/src", "apps/mobile/src", "packages/ui/src", "packages/shared/src"];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "node_modules" && name !== "fixtures") walk(path);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        out.push(path);
      }
    }
  };
  for (const root of roots) walk(resolve(repo, root));
  return out.filter(
    (path) =>
      !path.endsWith("OverlaySheet.tsx") &&
      !LOCALES.some((tag) => path.endsWith(join("i18n", tag + ".ts"))),
  );
}

describe("interface copy", () => {
  it("regression: user-facing strings use standard, readable words, not internal jargon or colloquial speech", () => {
    const offenders: string[] = [];
    for (const locale of LOCALES) {
      const tree: MessageTree = MESSAGES[locale];
      const words = locale.startsWith("zh-")
        ? [...ZH_JARGON, ...ZH_COLLOQUIAL]
        : locale === "en"
          ? [...EN_JARGON, ...EN_COLLOQUIAL]
          : [];
      for (const path of leafPaths(tree)) {
        if (specSheetOnly(path) || path.startsWith(SEARCH_KEYWORDS)) continue;
        const text = shownWords(leafText(tree, path));
        for (const [word, instead] of words) {
          if (word.test(text)) offenders.push(`${locale} ${path}: ${word.source} → ${instead}`);
        }
        if (CRYPTO.test(text) && !TECHNICAL_KEYS.has(path)) {
          offenders.push(`${locale} ${path}: cipher names belong in a technical-details line`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("regression: one result and one action have one name each in Chinese: 写入, 备用模型, 润色预设, 新建规则, 试运行", () => {
    // 「没有写进去」「未插入」「未送出」 and 「失败」 all stood for text that did not reach the window,
    // 「AI 预设」「润色预设」 for one list, 「候补」「其他模型」 for one kind of model, 「AI 模型」 for the
    // page the computer calls 润色与问答模型, and 「忘记」 for unpairing on the phone.
    const words: ReadonlyArray<readonly [RegExp, string]> = [
      // In Traditional Chinese a report and a request are 送出 too.
      [/插入|写进|寫進|(?<![发傳])送出(?!貼上要求|，謝謝)/, "写入"],
      [/候补|候補/, "备用模型"],
      [/AI 预设|AI 預設/, "润色预设"],
      [/^新规则$|^新規則$/, "新建规则"],
      [/试一试|試一試/, "试运行"],
      [/^音频时长$|^音訊時長$/, "录音时长"],
      [/AI 模型/, "润色与问答模型"],
      [/忘记|忘記/, "解除配对"],
    ];
    const offenders: string[] = [];
    for (const locale of LOCALES) {
      if (!locale.startsWith("zh-")) continue;
      const tree: MessageTree = MESSAGES[locale];
      for (const path of leafPaths(tree)) {
        if (path.startsWith(SEARCH_KEYWORDS)) continue;
        const text = leafText(tree, path);
        for (const [word, instead] of words) {
          if (word.test(text)) offenders.push(`${locale} ${path}: ${text} → ${instead}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("regression: the help of a row under 设置 › 说话 is one short sentence", () => {
    const tree: MessageTree = MESSAGES["zh-CN"];
    const long = SPEAK_HELP.map((path) => ({ path, text: leafText(tree, path) })).filter(
      ({ text }) => text.length === 0 || text.length > 40 || /。./.test(text),
    );
    expect(long).toEqual([]);
  });

  it("regression: only the texts about holding a key speak of holding and releasing it", () => {
    const offenders: string[] = [];
    for (const locale of LOCALES) {
      const chinese = locale.startsWith("zh-");
      if (!chinese && locale !== "en") continue;
      const holding = chinese
        ? /按住|松开|松手|放开|鬆開|鬆手|放開/
        : /\b(?:hold|holding|release|releasing|let go|letting go)\b/i;
      const exempt = chinese ? ABOUT_HOLDING : [...ABOUT_HOLDING, ...EN_RELEASES];
      const tree: MessageTree = MESSAGES[locale];
      for (const path of leafPaths(tree)) {
        if (specSheetOnly(path) || path.startsWith(SEARCH_KEYWORDS)) continue;
        if (exempt.some((key) => path.startsWith(key))) continue;
        const text = leafText(tree, path);
        if (holding.test(text)) offenders.push(`${locale} ${path}: ${text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("regression: the headings that share the English home page are names, and no two are the same", () => {
    const headings = [
      "home.stats.title",
      "usage.card.title",
      "home.hero.source",
      "home.services.title",
      "home.recent.title",
    ].map((path) => leafText(MESSAGES.en, path));
    expect(new Set(headings).size).toBe(headings.length);
    // 「Record」 beside the recording's source read as a button.
    expect(headings).not.toContain("Record");
  });

  it("regression: the updates and the setup guide say what they do, not what changed between versions", () => {
    for (const locale of LOCALES) {
      const update = leafText(MESSAGES[locale], "settings.general.autoUpdateHelp");
      const guide = leafText(MESSAGES[locale], "settings.general.guideHelp");
      // Off, the app still talks to the services it recognises with: 「联网」 said otherwise.
      expect(update).not.toMatch(/联网|連網|online|10 |4 /);
      expect(guide).not.toMatch(/首次|不再|first launch|no longer/);
    }
  });

  it("regression: the official account's texts promise nothing and ask for nothing", () => {
    // WeChat's rules for official accounts (运营规范 3.3.2): no reward, unlock or condition for
    // following; the card says that following changes nothing in the app.
    const zh = /奖励|獎勵|解锁|解鎖|激活|啟用|获取|獲取|必须|必須|才能|福利/;
    const en = /\b(?:rewards?|unlock|activate|must|only if|required|bonus)\b/i;
    for (const locale of LOCALES) {
      const tree: MessageTree = MESSAGES[locale];
      const paths = leafPaths(tree).filter(
        (path) =>
          path.startsWith("prompts.wechat.") ||
          path.startsWith("prompts.about.wechat") ||
          path.startsWith("mobile.prompts.wechat.") ||
          // A new feature that introduces the account is held to the same words.
          /^whatsNew\.entries\.\w*[Ww]echat/.test(path),
      );
      expect(paths.length).toBeGreaterThan(5);
      const offenders = paths.filter((path) =>
        (locale === "en" ? en : zh).test(leafText(tree, path)),
      );
      expect(offenders).toEqual([]);
    }
    expect(leafText(MESSAGES["zh-CN"], "prompts.wechat.scan")).toBe("建议用微信扫码关注");
    expect(leafText(MESSAGES["zh-CN"], "prompts.wechat.search")).toBe(
      "也可以在微信里搜索「FirLab」",
    );
    expect(leafText(MESSAGES["zh-CN"], "prompts.wechat.free")).toBe(
      "关注与否不影响 Voltip 的任何功能",
    );
  });

  it("the technical-details lines say so", () => {
    for (const path of TECHNICAL_KEYS) {
      expect(leafText(MESSAGES["zh-CN"], path)).toMatch(/^技术细节：/);
      expect(leafText(MESSAGES["zh-TW"], path)).toMatch(/^技術細節：/);
      expect(leafText(MESSAGES.en, path)).toMatch(/^Technical details: /);
    }
  });

  it("only the settings catalogue reads the search keywords", () => {
    expect(leafPaths(MESSAGES["zh-CN"]).some((path) => path.startsWith(SEARCH_KEYWORDS))).toBe(
      true,
    );
    const readers = releaseSources()
      .filter((file) => /settingsSearch\.keywords|settingKeywords/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(repo.length + 1));
    expect(readers).toEqual(["packages/shared/src/settings-catalog.ts"]);
  });

  it("the exempt spec-sheet keys exist and no release module reads them", () => {
    const paths = leafPaths(MESSAGES["zh-CN"]);
    for (const key of SPEC_SHEET_ONLY) {
      expect(paths.some((path) => (key.endsWith(".") ? path.startsWith(key) : path === key))).toBe(
        true,
      );
    }
    const readers: string[] = [];
    for (const file of releaseSources()) {
      const source = readFileSync(file, "utf8");
      for (const key of SPEC_SHEET_ONLY) {
        // `overlay.anatomy` is a prefix of `overlay.anatomyBody`: match a whole quoted key.
        const pattern = key.endsWith(".")
          ? new RegExp(`["'\`]${key.replaceAll(".", "\\.")}`)
          : new RegExp(`["'\`]${key.replaceAll(".", "\\.")}["'\`]`);
        if (pattern.test(source)) readers.push(`${file.slice(repo.length + 1)} reads ${key}`);
      }
    }
    expect(readers).toEqual([]);
  });
});
