// The settings catalogue (docs/frontend.md §4): one entry per setting, naming the only page that
// holds its full control, the anchor of its row there, the words it is found by and its current
// value. The desktop's settings search, the command palette and the phone's search read it; it
// carries no handling logic. The pages mark their rows with the same anchors
// (`data-setting="<anchor>"`), and the tests check that every anchor exists on its page.
import * as values from "./settings-values";
import { type Locale, type MessageKey, type Translator, translate } from "./i18n";
import { type UiState, defaultSettings } from "./schema";

/** The pages of the settings, in display order, on the desktop and the phone: five groups, then
 *  关于与更新, which is no group: the version line below them leads to it. The desktop shell opens
 *  its settings window on one of these by name (`settings_window.rs` reads this list). */
export const SETTINGS_SECTION_IDS = ["speak", "ai", "general", "data", "connect", "about"] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];
export type SettingsGroupId = Exclude<SettingsSectionId, "about">;
export const SETTINGS_GROUP_IDS: readonly SettingsGroupId[] = SETTINGS_SECTION_IDS.filter(
  (id) => id !== "about",
);

/** Where the settings open when nothing says otherwise: `Ctrl+,`, the sidebar and the tray. */
export const DEFAULT_SETTINGS_GROUP: SettingsGroupId = "general";

/** The parts of the pages, in display order, each under a heading of its own. `phone`: what the
 *  phone calls it, where its part holds something else. */
export const SETTINGS_PARTS = {
  keys: { section: "speak", label: "settings.part.keys", phone: "mobile.settings.part.talk" },
  recording: {
    section: "speak",
    label: "settings.part.recording",
    phone: "mobile.settings.part.recording",
  },
  text: { section: "speak", label: "settings.part.text" },
  insert: { section: "speak", label: "settings.part.insert" },
  services: {
    section: "ai",
    label: "settings.part.serviceModels",
    phone: "settings.part.services",
  },
  polish: { section: "ai", label: "settings.part.polish" },
  scenes: { section: "ai", label: "settings.part.scenes" },
  words: { section: "ai", label: "settings.part.words" },
  interface: { section: "general", label: "settings.part.interface" },
  display: { section: "general", label: "settings.part.display" },
  overlay: { section: "general", label: "settings.part.overlay" },
  startup: { section: "general", label: "settings.part.startup" },
  start: { section: "general", label: "settings.part.start" },
  history: { section: "data", label: "settings.part.history" },
  recordings: { section: "data", label: "settings.part.recordings" },
  context: { section: "data", label: "settings.part.context" },
  backup: { section: "data", label: "settings.part.backup" },
  phones: {
    section: "connect",
    label: "settings.part.phones",
    phone: "mobile.settings.part.computers",
  },
  bubble: { section: "connect", label: "mobile.title.bubble" },
  proxy: { section: "connect", label: "settings.part.proxy" },
  integrations: { section: "connect", label: "settings.part.integrations" },
  about: { section: "about", label: "settings.group.about" },
} as const satisfies Record<
  string,
  { section: SettingsSectionId; label: MessageKey; phone?: MessageKey }
>;
export type SettingsPartId = keyof typeof SETTINGS_PARTS;

/** The pages below a part. `settings`: a second-level page inside the settings; `main`: a page of
 *  its own (the desktop's main window), which the part only leads to. */
export const SETTINGS_PAGES = {
  service: { part: "integrations", kind: "settings", label: "settings.page.service" },
  mcp: { part: "integrations", kind: "settings", label: "settings.page.mcp" },
  smart_home: { part: "integrations", kind: "settings", label: "settings.page.smart_home" },
  speech: { part: "services", kind: "main", label: "page.title.speech" },
  speech_local: { part: "services", kind: "main", label: "settings.page.speech_local" },
  ai: { part: "services", kind: "main", label: "page.title.ai" },
  usage: { part: "services", kind: "main", label: "page.title.usage" },
  dictionary: { part: "words", kind: "main", label: "page.title.dictionary" },
  rules: { part: "words", kind: "main", label: "page.title.rules" },
  phones: { part: "phones", kind: "main", label: "page.title.devices" },
} as const satisfies Record<
  string,
  { part: SettingsPartId; kind: "settings" | "main"; label: MessageKey }
>;
export type SettingsPageId = keyof typeof SETTINGS_PAGES;

/** The second-level pages inside the settings (all of them under 连接 today). */
export type SettingsSubpageId = {
  [K in SettingsPageId]: (typeof SETTINGS_PAGES)[K]["kind"] extends "settings" ? K : never;
}[SettingsPageId];
export const SETTINGS_SUBPAGE_IDS: readonly SettingsSubpageId[] = ["service", "mcp", "smart_home"];

export function isSettingsSection(value: string): value is SettingsSectionId {
  return (SETTINGS_SECTION_IDS as readonly string[]).includes(value);
}

export function isSettingsSubpage(value: string): value is SettingsSubpageId {
  return (SETTINGS_SUBPAGE_IDS as readonly string[]).includes(value);
}

/** The page of the settings that shows `page`'s way in, or holds it. */
export function sectionOfPage(page: SettingsPageId): SettingsSectionId {
  return SETTINGS_PARTS[SETTINGS_PAGES[page].part].section;
}

export type SettingPlatform = "desktop" | "phone";

/** The app's own shortcuts do not reach every window of this session (Wayland, docs/dictation.md
 *  §14): the settings then say what they can do and give the commands a desktop shortcut can run.
 *  Where they always work there is nothing to say. */
export function shortcutsLimited({ hotkey: { capabilities } }: UiState): boolean {
  return (
    capabilities !== undefined &&
    capabilities.toggle_command.length > 0 &&
    !(capabilities.global && capabilities.everywhere)
  );
}

const DESKTOP: readonly SettingPlatform[] = ["desktop"];
const PHONE: readonly SettingPlatform[] = ["phone"];
const BOTH: readonly SettingPlatform[] = ["desktop", "phone"];

/** The words an entry is found by besides its label: old names and synonyms, one string per entry
 *  (`settingsSearch.keywords.<id>`), never shown. */
type KeywordId =
  Extract<MessageKey, `settingsSearch.keywords.${string}`> extends infer K
    ? K extends `settingsSearch.keywords.${infer Id}`
      ? Id
      : never
    : never;

export interface SettingEntry {
  id: KeywordId;
  part: SettingsPartId;
  /** The page below the part that holds the control; absent when the part itself does. */
  page?: SettingsPageId;
  /** The row's `data-setting` on that page. 用量, 词典, 规则 and 手机 are a setting each as a whole:
   *  their page has no such row. */
  anchor: string;
  label: MessageKey;
  /** A visible subheading, matched as part of the label so its actions stay together. */
  heading?: MessageKey;
  /** What the phone calls it, where that differs. */
  phone?: MessageKey;
  /** Its name before its value in a folded row's line, where the label is a sentence. */
  short?: MessageKey;
  platforms: readonly SettingPlatform[];
  /** The names of its controls on the page, where the label words them differently or covers several
   *  of them: the search finds it by them, too, in the interface's language and in English. */
  names?: readonly MessageKey[];
  /** More words it is found by, from the data rather than the dictionaries: the providers' names. */
  terms?: (i18n: Translator) => string;
  /** Whether the page shows it now; absent = always. */
  available?: (state: UiState) => boolean;
  /** Its value now, short enough for one line; absent or `undefined` = nothing to say. */
  value?: (state: UiState, i18n: Translator, platform?: SettingPlatform) => string | undefined;
}

export function settingKeywords(entry: SettingEntry): MessageKey {
  return `settingsSearch.keywords.${entry.id}`;
}

/** The name of a setting, as `platform` has it. */
export function settingLabel(
  { label, phone }: Pick<SettingEntry, "label" | "phone">,
  platform: SettingPlatform = "desktop",
): MessageKey {
  return platform === "phone" ? (phone ?? label) : label;
}

/** Every setting, in the order of the parts, and in each part as its page lists them. */
export const SETTINGS_CATALOG: readonly SettingEntry[] = [
  // ---- 说话 › 按键 ----
  // The page has the lone key first; here the shortcut leads, since it is what 「hotkey」 asks for.
  {
    id: "hotkey",
    part: "keys",
    anchor: "hotkey",
    label: "settings.hotkey.shortcut",
    platforms: DESKTOP,
    value: (s) => s.settings.hotkey,
  },
  {
    id: "solo_key",
    part: "keys",
    anchor: "solo_key",
    label: "settings.hotkey.solo.label",
    platforms: DESKTOP,
    names: ["settings.hotkey.solo.select"],
    value: values.soloKey,
  },
  {
    id: "activation",
    part: "keys",
    anchor: "activation",
    label: "settings.hotkey.activation",
    platforms: DESKTOP,
    value: values.activation,
  },
  {
    id: "translate_combo",
    part: "keys",
    anchor: "translate_combo",
    label: "settings.hotkey.modes.translateCombo",
    heading: "home.modes.translate.name",
    platforms: DESKTOP,
    value: values.soloCombo((s) => s.settings.translate_combo),
  },
  {
    id: "translate_hotkey",
    part: "keys",
    anchor: "translate_hotkey",
    label: "settings.hotkey.modes.translateShortcut",
    heading: "home.modes.translate.name",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.translate_hotkey),
  },
  {
    id: "translate_selection_combo",
    part: "keys",
    anchor: "translate_selection_combo",
    label: "settings.hotkey.modes.translateSelectionCombo",
    heading: "home.modes.translate.name",
    platforms: DESKTOP,
    value: values.soloCombo((s) => s.settings.translate_selection_combo),
  },
  {
    id: "translate_selection_hotkey",
    part: "keys",
    anchor: "translate_selection_hotkey",
    label: "settings.hotkey.modes.translateSelectionShortcut",
    heading: "home.modes.translate.name",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.translate_selection_hotkey),
  },
  {
    id: "translate_targets",
    part: "keys",
    anchor: "translate_targets",
    label: "settings.hotkey.modes.targets",
    heading: "home.modes.translate.name",
    platforms: DESKTOP,
    names: ["settings.hotkey.modes.targetAdd"],
    value: values.translateTarget,
  },
  {
    id: "ask_combo",
    part: "keys",
    anchor: "ask_combo",
    label: "settings.hotkey.modes.askCombo",
    platforms: DESKTOP,
    value: values.soloCombo((s) => s.settings.ask_combo),
  },
  {
    id: "ask_hotkey",
    part: "keys",
    anchor: "ask_hotkey",
    label: "settings.hotkey.modes.askShortcut",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.ask_hotkey),
  },
  {
    id: "edit_hotkey",
    part: "keys",
    anchor: "edit_hotkey",
    label: "settings.hotkey.editShortcut",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.edit_hotkey),
  },
  {
    id: "recommended_keys",
    part: "keys",
    anchor: "recommended_keys",
    label: "settings.hotkey.modes.recommended",
    platforms: DESKTOP,
    value: values.recommendedKeys,
  },
  {
    id: "phone_talk",
    part: "keys",
    anchor: "phone_talk",
    label: "mobile.bubble.mode",
    platforms: PHONE,
    value: values.phoneTalk,
  },
  {
    id: "copy_last_hotkey",
    part: "keys",
    anchor: "copy_last_hotkey",
    label: "insertCheck.settings.copyLast",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.copy_last_hotkey),
  },
  {
    id: "learn_hotkey",
    part: "keys",
    anchor: "learn_hotkey",
    label: "learn.settings.label",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.learn_hotkey),
  },
  {
    id: "home_hotkey",
    part: "keys",
    anchor: "home_hotkey",
    label: "settings.smartHome.shortcut",
    platforms: DESKTOP,
    value: values.shortcut((s) => s.settings.home_hotkey),
  },
  {
    id: "extra_recording",
    part: "keys",
    anchor: "extra_recording",
    label: "settings.hotkey.extraRecording",
    platforms: DESKTOP,
    value: values.milliseconds((s) => s.settings.extra_recording_ms),
  },
  {
    id: "hold_threshold",
    part: "keys",
    anchor: "hold_threshold",
    label: "settings.hotkey.holdThreshold",
    platforms: DESKTOP,
    available: (s) => s.settings.activation === "hold_or_toggle",
    value: values.milliseconds((s) => s.settings.hold_threshold_ms),
  },
  {
    id: "shortcut_support",
    part: "keys",
    anchor: "shortcut_support",
    label: "settings.hotkey.capabilities.title",
    platforms: DESKTOP,
    available: shortcutsLimited,
  },
  // ---- 说话 › 麦克风与录音 ----
  {
    id: "source",
    part: "recording",
    anchor: "source",
    label: "settings.microphone.source",
    platforms: DESKTOP,
    value: values.recordingSource,
  },
  {
    id: "microphone",
    part: "recording",
    anchor: "microphone",
    label: "settings.microphone.device",
    platforms: DESKTOP,
    available: (s) => s.settings.recording.source !== "system",
    value: values.microphone,
  },
  {
    id: "microphone_test",
    part: "recording",
    anchor: "microphone",
    label: "settings.microphone.test",
    platforms: DESKTOP,
    available: (s) => s.settings.recording.source !== "system",
  },
  {
    id: "output_device",
    part: "recording",
    anchor: "output_device",
    label: "settings.microphone.output",
    platforms: DESKTOP,
    available: (s) => s.settings.recording.source !== "microphone",
    value: values.outputDevice,
  },
  {
    id: "echo_cancel",
    part: "recording",
    anchor: "echo_cancel",
    label: "settings.microphone.echoCancel",
    platforms: DESKTOP,
    available: (s) => s.settings.recording.source === "mixed",
    value: values.onOff((s) => s.settings.recording.echo_cancel),
  },
  {
    id: "max_minutes",
    part: "recording",
    anchor: "max_minutes",
    label: "settings.dictation.maxLabel",
    platforms: BOTH,
    value: values.maxMinutes,
  },
  {
    id: "ready_sound",
    part: "recording",
    anchor: "ready_sound",
    label: "settings.microphone.readySound",
    platforms: DESKTOP,
    available: (s) => s.settings.recording.source !== "system",
    value: (s, { t }) =>
      t(`settings.microphone.readySoundOption.${s.settings.recording.ready_sound}`),
  },
  // ---- 说话 › 识别语言与文字 ----
  {
    id: "language",
    part: "text",
    anchor: "language",
    label: "engines.languageLabel",
    platforms: BOTH,
    value: values.recognitionLanguage,
  },
  {
    id: "chinese_script",
    part: "text",
    anchor: "chinese_script",
    label: "engines.chineseScript.title",
    platforms: BOTH,
    value: values.chineseScript,
  },
  {
    id: "provider_preview",
    part: "text",
    anchor: "provider_preview",
    label: "engines.livePreview.provider",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.engines.provider_preview),
  },
  {
    id: "local_preview",
    part: "text",
    anchor: "local_preview",
    label: "engines.livePreview.local",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.engines.local_preview),
  },
  // ---- 说话 › 写入方式 ----
  {
    id: "output_mode",
    part: "insert",
    anchor: "output_mode",
    label: "engines.outputMode.title",
    platforms: DESKTOP,
    value: values.outputMode,
  },
  {
    id: "inject",
    part: "insert",
    anchor: "inject",
    label: "engines.injectLabel",
    platforms: DESKTOP,
    value: values.inject,
  },
  {
    id: "clipboard_after",
    part: "insert",
    anchor: "clipboard_after",
    label: "settings.dictation.clipboardAfterLabel",
    platforms: DESKTOP,
    value: values.clipboardAfter,
  },
  {
    id: "switched_window",
    part: "insert",
    anchor: "switched_window",
    label: "settings.dictation.switchedLabel",
    platforms: DESKTOP,
    value: values.switchedWindow,
  },
  {
    id: "insert_check",
    part: "insert",
    anchor: "insert_check",
    label: "insertCheck.settings.check",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.engines.insert_check),
  },
  {
    id: "follow_edits",
    part: "insert",
    anchor: "follow_edits",
    label: "insertCheck.settings.follow",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.engines.follow_edits),
  },
  {
    id: "result_cards_stay",
    part: "insert",
    anchor: "result_cards_stay",
    label: "insertCheck.settings.stay",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.engines.result_cards_stay),
  },
  {
    id: "done_dwell",
    part: "insert",
    anchor: "done_dwell",
    label: "settings.dictation.doneDwellLabel",
    platforms: DESKTOP,
    value: values.doneDwell,
  },
  // ---- AI 与模型 › 服务商与模型 ----
  {
    id: "refine_service",
    part: "services",
    anchor: "refine_service",
    label: "settings.part.serviceModels",
    phone: "settings.polish.service",
    platforms: BOTH,
    // The computer has both services in the row, the phone a row for each.
    value: (s, i18n, platform) =>
      platform === "phone" ? values.refineService(s, i18n) : values.services(s, i18n),
  },
  {
    id: "speech_providers",
    part: "services",
    page: "speech",
    anchor: "providers",
    label: "page.title.speech",
    platforms: BOTH,
    names: ["engines.asrSection.title", "engines.field.site", "engines.credential.setLabel"],
    terms: values.providerNames("asr"),
    value: values.speechService,
  },
  {
    id: "ai_providers",
    part: "services",
    page: "ai",
    anchor: "providers",
    label: "page.title.ai",
    platforms: BOTH,
    names: [
      "engines.llmSection.title",
      "engines.field.api",
      "engines.field.reasoning",
      "engines.field.site",
      "engines.chat.thinking",
      "engines.chat.maxTokens",
    ],
    terms: values.providerNames("llm"),
    value: values.refineService,
  },
  {
    id: "asr_fallback",
    part: "services",
    page: "speech",
    anchor: "fallback",
    label: "settingsSearch.label.asrFallback",
    platforms: BOTH,
    names: ["engines.fallback.title", "engines.fallback.toggle", "fallbackOutage.toggle"],
    value: values.fallback("asr_fallback"),
  },
  {
    id: "llm_fallback",
    part: "services",
    page: "ai",
    anchor: "fallback",
    label: "settingsSearch.label.llmFallback",
    platforms: BOTH,
    names: ["engines.fallback.title", "engines.fallback.toggle", "fallbackOutage.toggle"],
    value: values.fallback("llm_fallback"),
  },
  {
    id: "recognition_trial",
    part: "services",
    page: "speech",
    anchor: "recognition_trial",
    label: "engines.trial.title",
    platforms: DESKTOP,
    available: (s) => s.audio_cache.available,
  },
  {
    id: "local_models",
    part: "services",
    page: "speech_local",
    anchor: "local_models",
    label: "engines.modelLibrary",
    platforms: DESKTOP,
    available: values.modelsWithChoice,
    value: values.localModel,
  },
  {
    id: "compute_device",
    part: "services",
    page: "speech_local",
    anchor: "compute_device",
    label: "engines.compute.title",
    platforms: DESKTOP,
    names: ["engines.compute.whichGpu"],
    available: values.modelsWithChoice,
    value: values.computeDevice,
  },
  {
    id: "compute_threads",
    part: "services",
    page: "speech_local",
    anchor: "compute_threads",
    label: "engines.compute.threads",
    platforms: DESKTOP,
    available: values.modelsWithChoice,
    value: values.threads,
  },
  {
    id: "vad_trim",
    part: "services",
    page: "speech_local",
    anchor: "vad_trim",
    label: "engines.vadTrim.title",
    platforms: DESKTOP,
    available: values.modelsWithChoice,
    value: values.onOff((s) => s.settings.engines.vad_trim),
  },
  {
    id: "models_location",
    part: "services",
    page: "speech_local",
    anchor: "models_location",
    label: "settingsSearch.label.modelsLocation",
    platforms: DESKTOP,
    available: (s) => values.modelsWithChoice(s) && s.models_location.available,
    value: (s) => s.models_location.dir,
  },
  {
    id: "usage",
    part: "services",
    page: "usage",
    anchor: "usage",
    label: "page.title.usage",
    platforms: BOTH,
    available: (s) => s.usage.builtin,
  },
  // ---- AI 与模型 › AI 润色 ----
  {
    id: "refine",
    part: "polish",
    anchor: "refine",
    label: "engines.refineToggle",
    names: ["settings.polishDictation"],
    platforms: BOTH,
    value: values.polish,
  },
  {
    id: "output_language",
    part: "polish",
    anchor: "output_language",
    label: "engines.outputLanguage.label",
    platforms: BOTH,
    value: values.outputLanguage,
  },
  {
    id: "presets",
    part: "polish",
    anchor: "presets",
    label: "presets.section.title",
    platforms: BOTH,
    names: ["presets.section.builtin"],
    value: values.preset,
  },
  // ---- AI 与模型 › 场景 ----
  {
    id: "scenes",
    part: "scenes",
    anchor: "scenes",
    label: "settings.scenes.title",
    platforms: BOTH,
    names: ["mobile.settings.manageScenes"],
    value: values.scenes,
  },
  // ---- AI 与模型 › 词典与规则 ----
  {
    id: "dictionary",
    part: "words",
    page: "dictionary",
    anchor: "dictionary",
    label: "page.title.dictionary",
    platforms: BOTH,
    value: (s, i18n) => values.enabledOf(s.dictionary, i18n),
  },
  {
    id: "rules",
    part: "words",
    page: "rules",
    anchor: "rules",
    label: "settings.words.rules",
    platforms: BOTH,
    value: (s, i18n) => values.enabledOf(s.rules, i18n),
  },
  // ---- 通用与外观 › 界面语言与主题 ----
  {
    id: "locale",
    part: "interface",
    anchor: "locale",
    label: "settings.general.language",
    platforms: BOTH,
    value: values.interfaceLanguage,
  },
  {
    id: "theme",
    part: "interface",
    anchor: "theme",
    label: "settings.appearance.themeGroup",
    platforms: BOTH,
    value: values.theme,
  },
  {
    id: "follow_system",
    part: "interface",
    anchor: "follow_system",
    label: "settings.appearance.followSystem",
    platforms: BOTH,
    value: values.onOff((s) => s.settings.follow_system_theme),
  },
  {
    id: "system_pair",
    part: "interface",
    anchor: "system_pair",
    label: "settings.appearance.systemPair",
    platforms: BOTH,
    value: values.systemThemePair,
  },
  {
    id: "glass_transparency",
    part: "interface",
    anchor: "glass_transparency",
    label: "settings.appearance.glass",
    platforms: DESKTOP,
  },
  {
    id: "accent",
    part: "interface",
    anchor: "accent",
    label: "settings.appearance.accent",
    platforms: DESKTOP,
  },
  // ---- 通用与外观 › 窗口显示 ----
  {
    id: "density",
    part: "display",
    anchor: "density",
    label: "settings.appearance.density",
    platforms: DESKTOP,
  },
  {
    id: "font_size",
    part: "display",
    anchor: "font_size",
    label: "settings.appearance.fontSize",
    platforms: DESKTOP,
  },
  {
    id: "title_bar_switches",
    part: "display",
    anchor: "title_bar_switches",
    label: "settings.appearance.titleBarSwitches",
    platforms: DESKTOP,
  },
  {
    id: "reduce_motion",
    part: "display",
    anchor: "reduce_motion",
    label: "settings.appearance.reduceMotion",
    platforms: DESKTOP,
  },
  // ---- 通用与外观 › 悬浮窗 ----
  {
    id: "overlay",
    part: "overlay",
    anchor: "overlay",
    label: "settings.appearance.overlay",
    platforms: DESKTOP,
    value: values.overlay,
  },
  {
    id: "overlay_layout",
    part: "overlay",
    anchor: "overlay_layout",
    label: "settings.appearance.overlayStyle.layout",
    platforms: DESKTOP,
    value: values.overlayStyle("layout"),
  },
  {
    id: "overlay_wave",
    part: "overlay",
    anchor: "overlay_wave",
    label: "settings.appearance.overlayStyle.wave",
    platforms: DESKTOP,
    value: values.overlayStyle("wave"),
  },
  {
    id: "overlay_color",
    part: "overlay",
    anchor: "overlay_color",
    label: "settings.appearance.overlayStyle.color",
    platforms: DESKTOP,
    available: values.overlayUses("color"),
    value: values.overlayStyle("color"),
  },
  {
    id: "overlay_surface",
    part: "overlay",
    anchor: "overlay_surface",
    label: "settings.appearance.overlayStyle.surface",
    platforms: DESKTOP,
    value: values.overlayStyle("surface"),
  },
  {
    id: "overlay_size",
    part: "overlay",
    anchor: "overlay_size",
    label: "settings.appearance.overlayStyle.size",
    platforms: DESKTOP,
    value: values.overlayStyle("size"),
  },
  {
    id: "overlay_text",
    part: "overlay",
    anchor: "overlay_text",
    label: "settings.appearance.overlayStyle.text",
    platforms: DESKTOP,
    available: values.overlayUses("text"),
    value: values.overlayStyle("text"),
  },
  // ---- 通用与外观 › 启动与关闭，向导与还原 ----
  {
    id: "login_start",
    part: "startup",
    anchor: "login_start",
    label: "settings.startup.login",
    names: ["settings.startup.hidden"],
    platforms: DESKTOP,
    available: (state) =>
      state.identity?.platform === "linux" || state.identity?.platform === "windows",
  },
  {
    id: "close_window",
    part: "startup",
    anchor: "close_window",
    label: "settings.startup.close",
    names: ["settings.startup.background", "settings.startup.exit", "settings.startup.quit"],
    platforms: DESKTOP,
    available: (state) =>
      state.identity?.platform === "linux" || state.identity?.platform === "windows",
  },
  {
    id: "guide",
    part: "start",
    anchor: "guide",
    label: "settings.general.guide",
    platforms: DESKTOP,
  },
  {
    id: "restore_appearance",
    part: "start",
    anchor: "restore_appearance",
    label: "settings.appearance.restoreTitle",
    platforms: DESKTOP,
  },
  // ---- 隐私与数据 › 历史 ----
  {
    id: "history_record",
    part: "history",
    anchor: "history_record",
    label: "settings.brief.privacy.record",
    platforms: BOTH,
    value: values.onOff((s) => s.settings.history.enabled),
  },
  {
    id: "history_keep",
    part: "history",
    anchor: "history_keep",
    label: "settingsSearch.label.historyKeep",
    platforms: BOTH,
    names: ["settings.brief.privacy.keep"],
    value: values.historyKeep,
  },
  {
    id: "history_clear",
    part: "history",
    anchor: "history_clear",
    label: "settings.brief.privacy.clear",
    platforms: BOTH,
  },
  // ---- 隐私与数据 › 录音 ----
  {
    id: "recordings_keep",
    part: "recordings",
    anchor: "recordings_keep",
    label: "settings.brief.privacy.recordings.keep",
    platforms: DESKTOP,
    available: (s) => s.audio_cache.available,
    value: values.onOff((s) => s.settings.audio_cache.enabled && s.settings.history.enabled),
  },
  {
    id: "recordings_limit",
    part: "recordings",
    anchor: "recordings_limit",
    label: "settingsSearch.label.recordingsLimit",
    platforms: DESKTOP,
    names: ["settings.brief.privacy.recordings.limit"],
    available: (s) => s.audio_cache.available && values.keepsRecordings(s),
    value: values.recordingsLimit,
  },
  {
    id: "recordings_size",
    part: "recordings",
    anchor: "recordings_size",
    label: "settingsSearch.label.recordingsSize",
    platforms: DESKTOP,
    names: ["settings.brief.privacy.recordings.size"],
    available: (s) => s.audio_cache.available && values.keepsRecordings(s),
    value: values.recordingsSize,
  },
  {
    id: "recordings_clear",
    part: "recordings",
    anchor: "recordings_clear",
    label: "settings.brief.privacy.recordings.clear",
    platforms: DESKTOP,
    available: (s) => s.audio_cache.available,
  },
  // ---- 隐私与数据 › 发送给 AI 的上下文 ----
  {
    id: "context_app",
    part: "context",
    anchor: "context_app",
    label: "settings.scenes.context.appName",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.context_sharing.app_name),
  },
  {
    id: "context_title",
    part: "context",
    anchor: "context_title",
    label: "settings.scenes.context.windowTitle",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.context_sharing.window_title),
  },
  {
    id: "data_sent",
    part: "context",
    anchor: "data_sent",
    label: "settings.brief.privacy.sentTitle",
    platforms: DESKTOP,
  },
  // ---- 隐私与数据 › 备份 ----
  {
    id: "backup_export",
    part: "backup",
    anchor: "backup_export",
    label: "settings.brief.privacy.backup.export",
    platforms: DESKTOP,
  },
  {
    id: "backup_import",
    part: "backup",
    anchor: "backup_import",
    label: "settings.brief.privacy.backup.import",
    platforms: DESKTOP,
  },
  {
    id: "auto_backup",
    part: "backup",
    anchor: "auto_backup",
    label: "settings.brief.privacy.backup.auto.weekly",
    platforms: DESKTOP,
    names: ["settings.brief.privacy.backup.auto.title"],
    available: (s) => s.auto_backup.available,
    value: values.onOff((s) => s.settings.backup.weekly),
  },
  {
    id: "auto_backup_folder",
    part: "backup",
    anchor: "auto_backup_folder",
    label: "settings.brief.privacy.backup.auto.folder",
    platforms: DESKTOP,
    available: (s) => s.auto_backup.available,
    value: (s) => s.auto_backup.folder,
  },
  {
    id: "keys",
    part: "backup",
    anchor: "keys",
    label: "settings.brief.privacy.keys",
    platforms: DESKTOP,
    value: values.keyStore,
  },
  // ---- 连接 › 手机（手机上：本机与电脑） ----
  {
    id: "phones",
    part: "phones",
    page: "phones",
    anchor: "phones",
    label: "settings.devices.phones",
    platforms: DESKTOP,
    value: values.phones,
  },
  {
    id: "computers",
    part: "phones",
    anchor: "computers",
    label: "settingsSearch.label.computers",
    platforms: PHONE,
  },
  {
    id: "device_name",
    part: "phones",
    anchor: "device_name",
    label: "settings.devices.name",
    platforms: BOTH,
    names: ["mobile.settings.device"],
    value: (s) => s.identity?.name,
  },
  {
    id: "relay",
    part: "phones",
    anchor: "relay",
    label: "settings.devices.relay",
    short: "settings.devices.relayShort",
    platforms: DESKTOP,
    value: values.relay,
  },
  {
    id: "pairing_always_on",
    part: "phones",
    anchor: "pairing_always_on",
    label: "settings.devices.alwaysOn",
    platforms: DESKTOP,
    value: values.onOff((s) => s.settings.pairing_always_on),
  },
  // ---- 连接 › 悬浮球 ----
  {
    id: "bubble",
    part: "bubble",
    anchor: "bubble",
    label: "mobile.title.bubble",
    platforms: PHONE,
    names: [
      "mobile.bubble.show",
      "mobile.bubble.gestures",
      "mobile.bubble.pasteEnabled",
      "mobile.bubble.directPasteEnabled",
      "mobile.bubble.autoStow",
      "mobile.bubble.showResult",
      "mobile.bubble.showDiscard",
    ],
  },
  // ---- 连接 › 网络代理 ----
  {
    id: "proxy",
    part: "proxy",
    anchor: "proxy",
    label: "settings.part.proxy",
    platforms: BOTH,
    names: [
      "settings.network.mode",
      "settings.network.systemProxy",
      "settings.network.server",
      "settings.network.username",
      "settings.network.password",
      "settings.network.noProxy",
    ],
    value: values.proxy,
  },
  // ---- 连接 › 服务与集成 ----
  {
    id: "service",
    part: "integrations",
    page: "service",
    anchor: "service",
    label: "settings.page.service",
    platforms: DESKTOP,
    names: [
      "settings.service.enable",
      "settings.service.address",
      "settings.service.port",
      "settings.service.preset",
      "settings.service.scene",
    ],
    available: (s) => s.serve.available,
    value: values.serve,
  },
  {
    id: "service_token",
    part: "integrations",
    page: "service",
    anchor: "service_token",
    label: "settingsSearch.label.serviceToken",
    platforms: DESKTOP,
    available: (s) => s.serve.available,
  },
  {
    id: "mcp",
    part: "integrations",
    page: "mcp",
    anchor: "mcp",
    label: "settings.page.mcp",
    platforms: DESKTOP,
    names: ["settings.mcp.enable", "settings.mcp.port", "settings.mcp.token"],
    available: (s) => s.mcp.available,
    value: values.mcp,
  },
  {
    id: "mcp_access",
    part: "integrations",
    page: "mcp",
    anchor: "mcp_access",
    label: "settingsSearch.label.mcpAccess",
    platforms: DESKTOP,
    available: (s) => s.mcp.available,
    value: values.mcpAccess,
  },
  {
    id: "smart_home",
    part: "integrations",
    page: "smart_home",
    anchor: "smart_home",
    label: "settings.page.smart_home",
    platforms: DESKTOP,
    names: [
      "settings.smartHome.url",
      "settings.smartHome.pipeline",
      "settings.smartHome.token",
      "settings.smartHome.names",
    ],
    value: values.smartHome,
  },
  // ---- 关于与更新 ----
  {
    id: "version",
    part: "about",
    anchor: "version",
    label: "settings.brief.about.version",
    platforms: BOTH,
    value: (s) => (s.app_version.length > 0 ? s.app_version : undefined),
  },
  {
    id: "auto_update",
    part: "about",
    anchor: "auto_update",
    label: "settings.general.autoUpdate",
    phone: "mobile.about.update.auto",
    platforms: BOTH,
    names: ["settings.general.autoUpdate"],
    value: values.onOff((s) => s.settings.auto_update),
  },
  {
    id: "update_check",
    part: "about",
    anchor: "update_check",
    label: "settings.general.checkUpdate",
    platforms: BOTH,
    names: ["mobile.about.update.title"],
  },
  // docs/dictation.md §40: the new features of the last versions, whenever the user wants them.
  {
    id: "whats_new",
    part: "about",
    anchor: "whats_new",
    label: "prompts.about.whatsNew",
    platforms: BOTH,
  },
  {
    id: "feedback",
    part: "about",
    anchor: "feedback",
    label: "settings.brief.about.feedback",
    platforms: BOTH,
  },
  {
    id: "logs",
    part: "about",
    anchor: "logs",
    label: "settings.brief.about.logs",
    platforms: BOTH,
  },
  {
    id: "source_code",
    part: "about",
    anchor: "source_code",
    label: "settings.brief.about.source",
    platforms: BOTH,
  },
  // docs/dictation.md §40: what the prompts offer now and then, here whenever the user wants it.
  {
    id: "support_star",
    part: "about",
    anchor: "support_star",
    label: "prompts.about.star",
    platforms: BOTH,
    names: ["prompts.about.starOpen"],
  },
  {
    id: "wechat_account",
    part: "about",
    anchor: "wechat_account",
    label: "prompts.about.wechat",
    platforms: BOTH,
  },
  {
    id: "licence",
    part: "about",
    anchor: "licence",
    label: "settings.brief.about.licence",
    platforms: BOTH,
  },
  {
    id: "model_sources",
    part: "about",
    anchor: "model_sources",
    label: "settings.brief.about.models",
    platforms: DESKTOP,
  },
];

/** The entries `platform` shows now, in catalogue order. */
export function settingsFor(platform: SettingPlatform, state: UiState): SettingEntry[] {
  return SETTINGS_CATALOG.filter(
    (entry) => entry.platforms.includes(platform) && (entry.available?.(state) ?? true),
  );
}

/** The heading of a part, as `platform` has it. */
export function partLabel(part: SettingsPartId, platform: SettingPlatform = "desktop"): MessageKey {
  const { label, phone }: { label: MessageKey; phone?: MessageKey } = SETTINGS_PARTS[part];
  return platform === "phone" ? (phone ?? label) : label;
}

/** 「说话 › 麦克风与录音」, 「AI 与模型 › 语音模型」: the page of the settings, then the part of it or
 *  the page below that. 关于与更新 has no parts. */
export function settingLocation(
  entry: Pick<SettingEntry, "part" | "page">,
  locale: Locale,
  platform: SettingPlatform = "desktop",
): string {
  const section = translate(locale, `settings.group.${SETTINGS_PARTS[entry.part].section}`);
  if (entry.part === "about") return section;
  const below =
    entry.page === undefined
      ? partLabel(entry.part, platform)
      : settingLabel(SETTINGS_PAGES[entry.page], platform);
  return `${section} › ${translate(locale, below)}`;
}

export interface SettingHit {
  entry: SettingEntry;
  label: string;
  location: string;
  value: string | undefined;
}

export function settingHit(
  entry: SettingEntry,
  state: UiState,
  i18n: Translator,
  platform: SettingPlatform = "desktop",
): SettingHit {
  return {
    entry,
    label: i18n.t(settingLabel(entry, platform)),
    location: settingLocation(entry, i18n.locale, platform),
    value: entry.value?.(state, i18n, platform),
  };
}

/** One setting in a summary: its name and what it is set to. */
export interface SettingsSummaryItem {
  label: string;
  value: string;
}

function summaryItems(
  ids: readonly SettingEntry["id"][],
  state: UiState,
  i18n: Translator,
): (SettingsSummaryItem & { id: SettingEntry["id"]; changed: boolean })[] {
  const untouched: UiState = { ...state, settings: defaultSettings() };
  return ids.flatMap((id) => {
    const entry = SETTINGS_CATALOG.find((e) => e.id === id);
    if (entry === undefined || entry.available?.(state) === false) return [];
    const { label: name, value } = settingHit(entry, state, i18n);
    if (value === undefined) return [];
    const label = entry.short === undefined ? name : i18n.t(entry.short);
    return [{ id, label, value, changed: value !== entry.value?.(untouched, i18n, "desktop") }];
  });
}

/** The settings of `ids` that are not at their defaults, for the row of a folded 更多选项 or of a
 *  link (docs/frontend.md §4); `always` are named whatever they are set to (a connection's state). */
export function changedSettings(
  ids: readonly SettingEntry["id"][],
  state: UiState,
  i18n: Translator,
  always: readonly SettingEntry["id"][] = [],
): SettingsSummaryItem[] {
  return summaryItems(ids, state, i18n)
    .filter((item) => item.changed || always.includes(item.id))
    .map(({ label, value }) => ({ label, value }));
}

/** `AI 润色：开 · 输出语言：跟随原文`: the settings named and their values now, in one line. */
export function settingsSummary(
  ids: readonly SettingEntry["id"][],
  state: UiState,
  i18n: Translator,
): string {
  return summaryText(summaryItems(ids, state, i18n), i18n);
}

/** The items of a summary as one string. */
export function summaryText(items: readonly SettingsSummaryItem[], { t }: Translator): string {
  return items
    .map(({ label, value }) => t("settings.summaryItem", { name: label, value }))
    .join(" · ");
}

/** Full-width and case differences out, runs of blanks to one. */
function normalise(text: string): string {
  return text.normalize("NFKC").toLowerCase().replaceAll(/\s+/g, " ").trim();
}

/** Whether `text` has `token`; Chinese is often typed without the blanks the interface sets
 *  around Latin words (「AI润色」 for 「AI 润色」). */
function has(text: string, token: string): boolean {
  return text.includes(token) || text.replaceAll(" ", "").includes(token);
}

/** How well one typed word fits an entry: 0 a word of the label starts with it, 1 the label has it, 3 a
 *  keyword is it, 4 a keyword has it, 5 its location has it, 6 the English words have it (a
 *  Chinese interface is searched with 「hotkey」 or 「theme」 too); `undefined` = not at all.
 *  2 is [`IN_NAMED_PART`]. */
function rank(
  words: { label: string; keywords: string; location: string; english: string },
  token: string,
): number | undefined {
  if (` ${words.label}`.includes(` ${token}`)) return 0;
  if (has(words.label, token)) return 1;
  if (words.keywords.split(" ").includes(token)) return 3;
  if (has(words.keywords, token)) return 4;
  if (has(words.location, token)) return 5;
  if (has(words.english, token)) return 6;
  return undefined;
}

/** The rank of a setting in the part whose whole name was typed: after the labels that have the words,
 *  before the settings elsewhere that only mention them. */
const IN_NAMED_PART = 2;

/** Every word of `query` has to fit; the entry ranks by its worst word, ties in catalogue order.
 *  A blank query finds nothing. */
export function searchSettings(
  query: string,
  { platform, state, i18n }: { platform: SettingPlatform; state: UiState; i18n: Translator },
): SettingHit[] {
  const tokens = normalise(query)
    .split(" ")
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return [];
  const found: { hit: SettingHit; rank: number }[] = [];
  for (const entry of settingsFor(platform, state)) {
    const hit = settingHit(entry, state, i18n, platform);
    const unseen = [settingKeywords(entry), ...(entry.names ?? [])];
    const words = {
      label: normalise(entry.heading ? i18n.t(entry.heading) + " " + hit.label : hit.label),
      keywords: normalise(
        [...unseen.map((key) => i18n.t(key)), entry.terms?.(i18n) ?? ""].join(" "),
      ),
      location: normalise(hit.location),
      english: normalise(
        [settingLabel(entry, platform), ...unseen].map((key) => translate("en", key)).join(" "),
      ),
    };
    let worst = 0;
    for (const token of tokens) {
      const r = rank(words, token);
      if (r === undefined) {
        worst = -1;
        break;
      }
      worst = Math.max(worst, r);
    }
    if (worst < 0) continue;
    const part = words.location.split("›").at(-1)?.trim();
    const named = part === tokens.join(" ");
    found.push({ hit, rank: named ? Math.min(worst, IN_NAMED_PART) : worst });
  }
  // The sort is stable: equal ranks keep the catalogue's order.
  found.sort((a, b) => a.rank - b.rank);
  return found.map((f) => f.hit);
}
