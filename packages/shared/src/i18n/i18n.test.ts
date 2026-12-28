import { LOCALE_SETTINGS, localeSettingSchema } from "../schema";
import { dictationFailureText, dictationPhaseLabel } from "../labels";
import {
  DEFAULT_LOCALE,
  LOCALES,
  localeLabel,
  localeFormat,
  MESSAGES,
  type MessageTree,
  createTranslator,
  en,
  format,
  formatDateTime,
  interpolate,
  intlTag,
  joinSentences,
  leafPaths,
  lookup,
  pluralForm,
  resolveLocale,
  translate,
  zhCN,
  zhT,
} from "./index";

const CJK = /[一-鿿]/;

describe("i18n dictionaries", () => {
  it("regression: every locale dictionary has the same key set", () => {
    const reference = leafPaths(zhCN);
    expect(reference.length).toBeGreaterThan(400);
    expect(new Set(reference).size).toBe(reference.length);
    for (const locale of LOCALES) {
      const paths = leafPaths(MESSAGES[locale]);
      expect(paths).toHaveLength(reference.length);
      expect(new Set(paths)).toEqual(new Set(reference));
    }
  });

  it("keeps every interpolation parameter in the Traditional Chinese translation", () => {
    const tokens = (text: string) => {
      const counts = new Map<string, number>();
      for (const [name] of text.matchAll(/\{\w+\}/g)) counts.set(name, (counts.get(name) ?? 0) + 1);
      return counts;
    };
    const params = (tree: MessageTree, path: string) => {
      const message = lookup(tree, path);
      return typeof message === "string"
        ? tokens(message)
        : [tokens(message?.one ?? ""), tokens(message?.other ?? "")];
    };
    for (const path of leafPaths(zhCN)) {
      expect({ path, params: params(MESSAGES["zh-TW"], path) }).toEqual({
        path,
        params: params(zhCN, path),
      });
    }
  });

  it("validates interpolation names for every registered language", () => {
    // A singular can spell out one. The home summary offers the total and remaining
    // counts so languages can choose either when naming a truncated list.
    const tokens = (text: string) => new Set(text.match(/\{\w+\}/g) ?? []);
    for (const path of leafPaths(zhCN)) {
      const source = lookup(zhCN, path);
      const expected = tokens(typeof source === "string" ? source : (source?.other ?? ""));
      for (const locale of LOCALES) {
        const leaf = lookup(MESSAGES[locale], path);
        const forms = typeof leaf === "string" ? { text: leaf } : leaf;
        for (const [form, text] of Object.entries(forms ?? {})) {
          const found = tokens(text);
          if (form === "one" && expected.has("{n}")) found.add("{n}");
          if (path === "dictation.homeTake.more" && found.delete("{more}")) found.add("{n}");
          expect({ locale, path, form, found }).toEqual({ locale, path, form, found: expected });
        }
      }
    }
  });

  it("the English dictionary carries no CJK text except the language names themselves", () => {
    const allowed = new Set(["language.zh", "language.yue", "language.ja", "language.ko"]);
    const tree: MessageTree = en;
    const offenders = leafPaths(tree).filter((path) => {
      if (allowed.has(path)) return false;
      const leaf = lookup(tree, path);
      const text = typeof leaf === "string" ? leaf : `${leaf?.one ?? ""}${leaf?.other ?? ""}`;
      return CJK.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("every plural leaf has both non-empty forms in both locales", () => {
    for (const locale of LOCALES) {
      const tree: MessageTree = MESSAGES[locale];
      const leaves = leafPaths(tree).map((path) => lookup(tree, path));
      expect(leaves.filter((leaf) => leaf === undefined)).toEqual([]);
      const plurals = leaves.filter((leaf) => leaf !== undefined && typeof leaf !== "string");
      expect(plurals.length).toBeGreaterThan(3);
      expect(
        plurals.filter(
          (leaf) => typeof leaf === "string" || leaf?.one.length === 0 || leaf?.other.length === 0,
        ),
      ).toEqual([]);
    }
  });
});

// PR #301 originally required editing every dictionary, consumer and native language switch.
describe("the language catalog", () => {
  it("regression: every dictionary registers one setting and one stable endonym", () => {
    expect(LOCALE_SETTINGS).toEqual(["system", ...LOCALES.map((tag) => tag.toLowerCase())]);
    for (const tag of LOCALES) {
      const setting = localeSettingSchema.parse(tag.toLowerCase());
      expect(resolveLocale(setting, "und")).toBe(tag);
      expect(resolveLocale("system", tag)).toBe(tag);
      expect(localeLabel(setting, createTranslator("en").t)).toBe(localeLabel(setting, zhT.t));
      expect(localeLabel(setting, zhT.t)).not.toBe("");
    }
    expect(localeLabel("zh-cn", createTranslator("zh-TW").t)).toBe("简体中文");
    expect(localeLabel("zh-tw", zhT.t)).toBe("繁體中文");
    expect(localeLabel("system", createTranslator("zh-TW").t)).toBe("跟隨系統");
    expect(localeFormat("zh-TW").separator).toBe("、");
    expect(localeFormat("en").separator).toBe(", ");
  });
});

describe("resolveLocale", () => {
  // PR #301 matched HK even with an explicit Hans script, and tags in private use.
  it("regression: the Chinese script takes precedence over region and extensions", () => {
    expect(resolveLocale("system", "zh-Hans-HK")).toBe("zh-CN");
    expect(resolveLocale("system", "zh-Hant-CN")).toBe("zh-TW");
    expect(resolveLocale("system", "zh_TW.UTF-8")).toBe("zh-TW");
    expect(resolveLocale("system", " zh-MO ")).toBe("zh-TW");
    expect(resolveLocale("system", "zh-CN-x-tw")).toBe("zh-CN");
    expect(resolveLocale("system", "zh-SG")).toBe("zh-CN");
    expect(resolveLocale("system", "en-TW")).toBe("en");
  });

  it("follows the explicit setting and the browser language for system", () => {
    expect(resolveLocale("zh-cn", "en-US")).toBe("zh-CN");
    expect(resolveLocale("en", "zh-CN")).toBe("en");
    expect(resolveLocale("system", "zh-CN")).toBe("zh-CN");
    expect(resolveLocale("zh-tw", "en-US")).toBe("zh-TW");
    expect(resolveLocale("system", "ZH-Hant-TW")).toBe("zh-TW");
    expect(resolveLocale("system", "zh-HK")).toBe("zh-TW");
    expect(resolveLocale("system", "zh-Hans-CN")).toBe("zh-CN");
    expect(resolveLocale("system", "en-GB")).toBe("en");
    expect(resolveLocale("system", "")).toBe("en");
    expect(intlTag("zh-CN")).toBe("zh-CN");
    expect(intlTag("zh-TW")).toBe("zh-TW");
    expect(intlTag("en")).toBe("en-US");
  });
});

describe("format", () => {
  it("interpolates named parameters and leaves unknown ones visible", () => {
    expect(interpolate("{n} 条 · {name}", { n: 3, name: "x" })).toBe("3 条 · x");
    expect(interpolate("{n} 条", undefined)).toBe("{n} 条");
    expect(interpolate("{missing}", { n: 1 })).toBe("{missing}");
  });

  // The provider page read 「OpenAI的语音识别与 AI 润色共用此密钥」 and 「文本发送到api.groq.com」.
  it("regression: a Latin name put into Chinese text is set off by a space, a Chinese one is not", () => {
    expect(interpolate("{name}的语音识别", { name: "OpenAI" })).toBe("OpenAI 的语音识别");
    expect(interpolate("文本发送到{host}", { host: "api.groq.com" })).toBe(
      "文本发送到 api.groq.com",
    );
    expect(interpolate("由{name}润色", { name: "Groq" })).toBe("由 Groq 润色");
    expect(interpolate("由{name}润色", { name: "硅基流动" })).toBe("由硅基流动润色");
    // Where the template has a space or a mark already, nothing is added.
    expect(interpolate("由 {name} 润色", { name: "Groq" })).toBe("由 Groq 润色");
    expect(interpolate("「{name}」已删除", { name: "Groq" })).toBe("「Groq」已删除");
    expect(interpolate("共{n}条", { n: 3 })).toBe("共3条");
    expect(interpolate("Sent to {name}.", { name: "Groq" })).toBe("Sent to Groq.");
  });

  // The setup guide read 「每次听写的文字会发送到127.0.0.1:11434整理」 for a model on this computer.
  it("regression: an address in digits is set off by a space as a host name is, a count is not", () => {
    expect(interpolate("发送到{target}整理", { target: "127.0.0.1:11434" })).toBe(
      "发送到 127.0.0.1:11434 整理",
    );
    expect(interpolate("文本发送到{host}", { host: "192.168.1.20" })).toBe(
      "文本发送到 192.168.1.20",
    );
    expect(interpolate("第{n}步", { n: 3 })).toBe("第3步");
    expect(interpolate("已用{size}空间", { size: "1.5" })).toBe("已用1.5空间");
  });

  // The pairing page read 「已建立加密连接。 两台设备会显示同一组安全码。」.
  it("regression: sentences are joined with a space only where the language has one", () => {
    expect(joinSentences("已建立加密连接。", "两台设备会显示同一组安全码。")).toBe(
      "已建立加密连接。两台设备会显示同一组安全码。",
    );
    expect(joinSentences("Connected.", "Compare the code.")).toBe("Connected. Compare the code.");
    expect(joinSentences("只有一句。")).toBe("只有一句。");
  });

  // Android candidate 50729976041 crashed on the first count in TalkUsageLine.
  it("regression: every locale can render counts when the runtime lacks Intl.PluralRules", () => {
    const saved = Object.getOwnPropertyDescriptor(Intl, "PluralRules");
    const counts = [-1, 0, 1, 2, 3, 5, 10, 11, 12, 21, 60, 101, 1_000_000, 1.5];
    const expected = LOCALES.map((locale) => {
      const native = new Intl.PluralRules(intlTag(locale));
      return counts.map((n) => native.select(n));
    });
    Reflect.deleteProperty(Intl, "PluralRules");
    try {
      expect(LOCALES.map((locale) => counts.map((n) => pluralForm(locale, n)))).toEqual(expected);
      expect(translate("en", "usage.amount.llm", { n: 1 })).toBe("1 use");
      expect(translate("en", "usage.amount.llm", { n: 2 })).toBe("2 uses");
      expect(translate("zh-CN", "usage.amount.asr", { n: 60 })).toBe("60 分钟");
      expect(translate("zh-TW", "usage.amount.asr", { n: 60 })).toBe("60 分鐘");
    } finally {
      if (saved) Object.defineProperty(Intl, "PluralRules", saved);
    }
  });

  it("picks the plural form by locale and count", () => {
    expect(pluralForm("zh-CN", 1)).toBe("other");
    expect(pluralForm("zh-TW", 1)).toBe("other");
    expect(pluralForm("en", 1)).toBe("one");
    expect(pluralForm("en", 2)).toBe("other");
    expect(translate("en", "count.entries", { n: 1 })).toBe("1 entry");
    expect(translate("en", "count.entries", { n: 2 })).toBe("2 entries");
    expect(translate("zh-CN", "count.entries", { n: 1 })).toBe("1 条");
    expect(translate("zh-TW", "count.entries", { n: 1 })).toBe("1 條");
    // A plural key without a count falls back to `other`.
    expect(translate("en", "count.entries")).toBe("{n} entries");
  });

  it("returns the key itself for a missing or non-leaf path", () => {
    const tree: MessageTree = zhCN;
    expect(format("zh-CN", tree, "nope.nothing", undefined)).toBe("nope.nothing");
    expect(format("zh-CN", tree, "shell.nav", undefined)).toBe("shell.nav");
    expect(lookup(tree, "shell.nav.home.deeper")).toBeUndefined();
    expect(lookup(tree, "count.entries.one")).toBeUndefined();
  });

  it("createTranslator caches per locale and exposes the Intl tag", () => {
    const a = createTranslator("en");
    expect(createTranslator("en")).toBe(a);
    expect(a.tag).toBe("en-US");
    expect(a.messages).toBe(en);
    expect(a.t("shell.nav.home")).toBe("Home");
    expect(zhT.locale).toBe(DEFAULT_LOCALE);
    expect(zhT.t("shell.nav.home")).toBe("首页");
  });

  it("formatDateTime uses the locale's Intl formatter", () => {
    const ms = Date.UTC(2026, 8, 24, 12, 0, 0);
    expect(formatDateTime("en", ms, { month: "short", timeZone: "UTC" })).toBe("Sep");
    expect(formatDateTime("zh-CN", ms, { month: "numeric", timeZone: "UTC" })).toBe("9月");
  });
});

describe("dictation failure codes", () => {
  it("regression: dictation failure codes are localized", () => {
    const failed = { phase: "failed" as const, message: "asr: 503", code: "no_speech" as const };
    expect(dictationFailureText(failed, "zh-CN")).toBe("没有听到声音");
    expect(dictationFailureText(failed, "en")).toBe("No speech detected");
    expect(dictationPhaseLabel(failed, 0, "en").text).toBe("Failed · No speech detected");
    expect(dictationPhaseLabel({ ...failed, text: "kept" }, 0, "zh-CN").text).toBe(
      "未写入 · 没有听到声音",
    );
    for (const code of ["audio", "asr", "refine", "inject"] as const) {
      expect(dictationFailureText({ ...failed, code }, "en")).not.toMatch(CJK);
      expect(dictationFailureText({ ...failed, code }, "zh-CN")).toMatch(CJK);
    }
    // `unknown` and a missing code fall back to the core's own message.
    expect(dictationFailureText({ ...failed, code: "unknown" }, "en")).toBe("asr: 503");
    expect(dictationFailureText({ phase: "failed", message: "boom" }, "en")).toBe("boom");
  });
});
