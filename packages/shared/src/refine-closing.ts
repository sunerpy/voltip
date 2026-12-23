// The built-in AI polish closes on a day the core knows (docs/dictation.md §3.19, `RefineClosing`):
// the words every page of both apps says it with. The core alone says whether the day has come
// (`due`); nothing here compares dates.
import type { Translator } from "./i18n";
import type { ProviderId, RefineClosing } from "./schema";
import type { SettingPlatform } from "./settings-catalog";

const FORMS = {
  /** With the year: the dialog. */
  long: { year: "numeric", month: "long", day: "numeric" },
  /** The card and the tags. */
  short: { month: "short", day: "numeric" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** The closing day in the language of the interface. It is a calendar day (of Beijing time), so
 *  this device's time zone does not move it. */
export function refineClosingDate(
  closing: Pick<RefineClosing, "closes_on">,
  { tag }: Pick<Translator, "tag">,
  form: keyof typeof FORMS,
): string {
  const day = new Intl.DateTimeFormat(tag, { ...FORMS[form], timeZone: "UTC" }).format(
    new Date(`${closing.closes_on}T00:00:00Z`),
  );
  // Numbers stand apart from Chinese characters, as in every other text.
  return day.replace(/(\d)(?=[年月日])/g, "$1 ").replace(/([年月])(?=\d)/g, "$1 ");
}

/** The tag beside `provider`'s name wherever the built-in polish is shown: the day it closes, or
 *  that it stops any time now. `undefined` for the other services, and with nothing announced. */
export function builtinClosingTag(
  closing: RefineClosing | undefined,
  provider: ProviderId | undefined,
  i18n: Translator,
): string | undefined {
  if (closing === undefined || provider !== "builtin") return undefined;
  return closing.due
    ? i18n.t("refineClosing.tagDue")
    : i18n.t("refineClosing.tag", { date: refineClosingDate(closing, i18n, "short") });
}

/** What the dialog (a sheet on the phone) and the card say. */
export interface RefineClosingText {
  /** The dialog's. */
  title: string;
  /** The dialog's paragraphs: why and what it means, what stays, what to do. */
  lines: readonly string[];
  cardTitle: string;
  cardBody: string;
}

/** The phone polishes the text it recognises itself and nothing else, so its first paragraph names
 *  that alone; the rest is the same on both. */
export function refineClosingText(
  closing: RefineClosing,
  i18n: Translator,
  platform: SettingPlatform = "desktop",
): RefineClosingText {
  const { t } = i18n;
  const [date, day] = [
    refineClosingDate(closing, i18n, "long"),
    refineClosingDate(closing, i18n, "short"),
  ];
  const { due } = closing;
  const texts = platform === "phone" ? "mobile.refineClosing" : "refineClosing";
  return {
    title: due ? t("refineClosing.titleDue") : t("refineClosing.title", { date }),
    lines: [
      due ? t(`${texts}.whyDue`) : t(`${texts}.why`, { date }),
      t("refineClosing.recognition"),
      t("refineClosing.groq"),
    ],
    cardTitle: due ? t("refineClosing.titleDue") : t("refineClosing.title", { date: day }),
    cardBody: due ? t("refineClosing.cardBodyDue") : t("refineClosing.cardBody"),
  };
}
