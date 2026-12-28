// One source dictionary per language. The file name is the public locale tag.
// The sync command validates the platform qualifiers and emits the packaged resources.
export interface LanguageDefinition {
  order: number;
  name: string;
  intl: string;
  aliases: string[];
  /** Language to present to a pre-catalog client. */
  legacy: "zh-cn" | "en";
  guide: "zh" | "en";
  separator: string;
  dateStyle: "long" | "short";
  /** Full Windows display language IDs and an optional primary language fallback. */
  windows: number[];
  primary?: number;
  mac: string;
  android: string;
  native: {
    open: string;
    copyLast: string;
    settings: string;
    checkUpdate: string;
    feedback: string;
    quit: string;
    polish: string;
    polishToggle: string;
    listening: string;
    processing: string;
    macKeychain: [string, string];
    windowsKeychain: [string, string];
    linuxKeychain: [string, string];
    microphone: string;
    audioCapture: string;
    accessibilityLabel: string;
    accessibilityDescription: string;
  };
}

/** Count-sensitive text. Locale-specific CLDR forms fall back to other. */
export interface PluralForms {
  one: string;
  other: string;
  zero?: string;
  two?: string;
  few?: string;
  many?: string;
}

/** Allow additional CLDR forms without requiring them in every dictionary. */
export type Dictionary<T> = T extends PluralForms
  ? PluralForms
  : T extends string
    ? string
    : { [K in keyof T]: Dictionary<T[K]> };
