// Cross-language IPC contract: the JSON under fixtures/ipc/ is written by the Rust side
// (crates/voltip-tauri-bridge/tests/contract.rs, serde output of UiState / UiEvent / UiCommand).
// This side proves the zod schemas accept exactly that output and that TauriBackend sends the
// command payloads the Rust side parses.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { type EngineSettingsPatch, applyEnginePatch } from "./engine-patch";
import { MOCK_REFINE_CLOSES_ON } from "./mock-backend";
import { takePolishPairs } from "./quick-fix";

import {
  ACTIVATIONS,
  type CommandArgs,
  type EngineStatus,
  EDGE_SOURCES,
  HOME_FAILURES,
  HOME_PROBE_FAILURES,
  type MutationCommand,
  OUTPUT_MODES,
  PROVIDER_IDS,
  TAKE_KINDS,
  type UiEventType,
  activationSchema,
  applyEvent,
  backtestDraftSchema,
  builtinSceneSchema,
  dictationPhaseSchema,
  dictionaryDraftSchema,
  dictionaryCatalogSchema,
  dictionaryTargetSchema,
  entryEditsSchema,
  defaultEngineSettings,
  engineSettingsSchema,
  hexKeySchema,
  appIconsSchema,
  historyEntrySchema,
  mirrorEntrySchema,
  mirrorProfileSchema,
  historyHitsSchema,
  historyPageSchema,
  historyStatsBucketSchema,
  historyStatsSchema,
  importModeSchema,
  ruleDraftSchema,
  localeSettingSchema,
  mcpHistoryRangeSchema,
  mcpReadSchema,
  mcpSetupClientSchema,
  mcpWriteSchema,
  overlayPlacementSchema,
  overlayPositionSchema,
  polishChoiceSchema,
  polishModelSchema,
  presetDraftSchema,
  presetIdSchema,
  proxyModeSchema,
  recognitionChoiceSchema,
  sceneDraftSchema,
  providerIdSchema,
  serviceKindSchema,
  settingsSchema,
  recordingSettingsSchema,
  soloKeySchema,
  PHONE_TALK_MODES,
  PHONE_TEXT_SOURCES,
  systemThemePairSchema,
  themeIdSchema,
  uiEventSchema,
  uiStateSchema,
  vocabularyBacktestSchema,
  refineReminderSchema,
  starMomentSchema,
  usageNoticeSchema,
  acceptOutcomeSchema,
  batchAcceptOutcomeSchema,
  batchIgnoreOutcomeSchema,
  batchUndoOutcomeSchema,
  ruleWarningSchema,
  suggestionsAnswerSchema,
  undoOutcomeSchema,
  overlayStyleSchema,
  soloComboSchema,
  SOLO_COMBOS,
  SWITCH_REFUSALS,
  defaultOverlayStyle,
} from "./schema";
import { LOCALES, translate } from "./i18n";
import { type EngineResolveInput, PROVIDER_CATALOGUE, resolveEngineStatus } from "./providers";
import { TauriBackend } from "./tauri-backend";

const FIXTURES = new URL("./fixtures/ipc/", import.meta.url);

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8"));
}

/** Every event tag the Rust enum has (the `Record` makes a new `UiEventType` a compile error). */
const EVENT_TYPE_SET: Record<UiEventType, null> = {
  state: null,
  recognition_trial: null,
  serve: null,
  network: null,
  home: null,
  home_probe: null,
  mcp: null,
  mirrors: null,
  phone_outbox: null,
  refine_notice: null,
  refine_retired: null,
  refine_closing: null,
  prompts: null,
  usage: null,
  identity: null,
  settings: null,
  relay: null,
  pairing: null,
  devices: null,
  trusted: null,
  unpaired: null,
  identity_changed: null,
  message: null,
  error: null,
  hotkey: null,
  recommended_keys: null,
  dictation: null,
  history: null,
  engines: null,
  update: null,
  models: null,
  models_location: null,
  dictionary: null,
  rules: null,
  vocabulary_ignored: null,
  learn_notice: null,
  scenes: null,
  presets: null,
  preset_try: null,
  history_process: null,
  audio_cache: null,
  imports: null,
  auto_backup: null,
  provider_probe: null,
  phone_take: null,
  sent_texts: null,
  hardware: null,
  connectivity: null,
  paste_result: null,
};
const EVENT_TYPES = Object.keys(EVENT_TYPE_SET);

/** Every command the UI can dispatch (a new `CommandArgs` key is a compile error here). */
const MUTATION_COMMAND_SET: Record<MutationCommand, null> = {
  pairing_start: null,
  pairing_join_code: null,
  pairing_join_ticket: null,
  pairing_confirm: null,
  pairing_reject: null,
  pairing_cancel: null,
  pairing_reset: null,
  device_forget: null,
  device_sync_set: null,
  device_rename: null,
  send_text: null,
  phone_take_start: null,
  phone_take_stop: null,
  phone_take_cancel: null,
  phone_text_send: null,
  sent_texts_clear: null,
  phone_share_text: null,
  settings_set_pairing_always_on: null,
  relay_reconnect: null,
  settings_set_relay: null,
  settings_set_theme: null,
  settings_set_system_theme_pair: null,
  settings_set_hotkey: null,
  settings_set_edit_hotkey: null,
  settings_set_copy_last_hotkey: null,
  settings_set_learn_hotkey: null,
  settings_set_home_hotkey: null,
  settings_set_solo_key: null,
  settings_set_mode_keys: null,
  settings_apply_recommended_keys: null,
  settings_set_translate_targets: null,
  translate_target_set: null,
  take_switch_kind: null,
  settings_set_overlay_style: null,
  settings_set_microphone: null,
  settings_set_recording: null,
  hotkey_capture: null,
  devices_refresh: null,
  connectivity_check: null,
  dictation_start: null,
  dictation_stop: null,
  dictation_cancel: null,
  dictation_dismiss: null,
  learn_notice_accept: null,
  learn_notice_undo: null,
  learn_notice_dismiss: null,
  learn_notice_keep: null,
  settings_set_engines: null,
  settings_patch_engines: null,
  provider_key_set: null,
  engines_quota_reset: null,
  provider_probe: null,
  provider_models_refresh: null,
  history_delete: null,
  history_clear: null,
  history_star: null,
  history_clear_corrected: null,
  history_process: null,
  history_process_cancel: null,
  settings_set_audio_cache: null,
  audio_cache_clear: null,
  audio_cache_delete: null,
  audio_retake: null,
  recognition_trial: null,
  import_add: null,
  import_cancel: null,
  import_retry: null,
  import_remove: null,
  settings_set_backup: null,
  backup_folder_reset: null,
  backup_notice_dismiss: null,
  settings_set_locale: null,
  settings_set_auto_update: null,
  settings_set_history: null,
  settings_set_overlay: null,
  hotkey_edge: null,
  settings_set_activation: null,
  update_check: null,
  update_install: null,
  model_download: null,
  model_cancel: null,
  model_remove: null,
  model_import: null,
  model_terms_accept: null,
  models_location_reset: null,
  models_location_cancel: null,
  dictionary_add: null,
  dictionary_update: null,
  dictionary_remove: null,
  dictionary_reorder: null,
  vocabulary_suggestion_ignore: null,
  vocabulary_suggestion_unignore: null,
  rules_add: null,
  rules_update: null,
  rules_remove: null,
  rules_reorder: null,
  rules_import: null,
  scenes_add: null,
  scenes_update: null,
  scenes_remove: null,
  scenes_reorder: null,
  scenes_restore: null,
  presets_add: null,
  presets_update: null,
  presets_remove: null,
  presets_try: null,
  settings_set_context_sharing: null,
  settings_set_pinned_scene: null,
  settings_set_phone_talk: null,
  settings_set_serve: null,
  serve_copy_token: null,
  serve_rotate_token: null,
  settings_set_mcp: null,
  mcp_copy_token: null,
  mcp_rotate_token: null,
  mcp_copy_setup: null,
  mcp_undo: null,
  settings_set_proxy: null,
  network_refresh: null,
  settings_set_home: null,
  home_probe: null,
  home_sync_names: null,
  refine_notice_close: null,
  refine_retired_close: null,
  refine_reminder: null,
  setup_guide_close: null,
  prompt_shown: null,
  star_opened: null,
  wechat_followed: null,
  keys_notice_dismiss: null,
  core_commit: null,
  usage_refresh: null,
  usage_notice_dismiss: null,
};
const MUTATION_COMMANDS = Object.keys(MUTATION_COMMAND_SET);

function isMutationCommand(name: string): name is MutationCommand {
  return Object.hasOwn(MUTATION_COMMAND_SET, name);
}

const commandEntrySchema = z.object({
  name: z.string().refine(isMutationCommand, "not a mutation command"),
  args: z.record(z.string(), z.unknown()).nullable(),
});
const commandsFileSchema = z.array(commandEntrySchema);

/** The two commands a provider's form saves with, on their own and inside `core_commit`. */
const patchEnginesArgs = z.object({
  patch: z.custom<EngineSettingsPatch>((value) => {
    // What the core takes, the mock takes too: the sample is applied to the defaults.
    applyEnginePatch(defaultEngineSettings(), value as EngineSettingsPatch);
    return true;
  }),
});
const providerKeyArgs = z
  .object({
    provider: providerIdSchema,
    kind: serviceKindSchema,
    value: z.string().nullable(),
  })
  .strict();

/** Argument shapes as `CommandArgs` declares them (camelCase, the Tauri wire form). */
const argSchemas = {
  pairing_join_code: z.object({ code: z.string() }),
  pairing_join_ticket: z.object({ uri: z.string() }),
  device_forget: z.object({ publicKey: hexKeySchema }),
  device_sync_set: z.object({ publicKey: hexKeySchema, on: z.boolean() }).strict(),
  device_rename: z.object({ name: z.string() }),
  send_text: z.object({ publicKey: hexKeySchema, body: z.string() }),
  phone_take_start: z.object({ publicKey: hexKeySchema }).strict(),
  phone_text_send: z
    .object({
      publicKey: hexKeySchema,
      body: z.string(),
      source: z.enum(PHONE_TEXT_SOURCES),
    })
    .strict(),
  phone_share_text: z.object({ text: z.string() }).strict(),
  settings_set_pairing_always_on: z.object({ enabled: z.boolean() }).strict(),
  settings_set_relay: z.object({
    url: z.string().nullable(),
    enabled: z.boolean(),
  }),
  settings_set_theme: z.object({
    theme: themeIdSchema,
    followSystem: z.boolean(),
  }),
  settings_set_system_theme_pair: z.object({ pair: systemThemePairSchema }).strict(),
  settings_set_hotkey: z.object({ hotkey: z.string() }),
  settings_set_edit_hotkey: z.object({ hotkey: z.string().nullable() }).strict(),
  settings_set_copy_last_hotkey: z.object({ hotkey: z.string().nullable() }).strict(),
  settings_set_learn_hotkey: z.object({ hotkey: z.string().nullable() }).strict(),
  settings_set_home_hotkey: z.object({ hotkey: z.string().nullable() }).strict(),
  settings_set_solo_key: z.object({ key: soloKeySchema.nullable() }).strict(),
  settings_set_microphone: z.object({ device: z.string().nullable() }).strict(),
  settings_set_recording: z.object({ recording: recordingSettingsSchema.strict() }).strict(),
  hotkey_capture: z.object({ active: z.boolean() }),
  settings_set_engines: z.object({ engines: engineSettingsSchema }),
  settings_patch_engines: patchEnginesArgs,
  provider_key_set: providerKeyArgs,
  core_commit: z
    .object({
      command: z.discriminatedUnion("command", [
        patchEnginesArgs.extend({ command: z.literal("settings_patch_engines") }),
        providerKeyArgs.extend({ command: z.literal("provider_key_set") }),
      ]),
    })
    .strict(),
  engines_quota_reset: z.object({ kind: serviceKindSchema }).strict(),
  provider_probe: z
    .object({
      provider: providerIdSchema,
      kind: serviceKindSchema,
      baseUrl: z.string().nullable().optional(),
      key: z.string().nullable().optional(),
    })
    .strict(),
  provider_models_refresh: z
    .object({ provider: providerIdSchema, kind: serviceKindSchema })
    .strict(),
  history_delete: z.object({ id: z.string() }),
  history_star: z.object({ id: z.string(), starred: z.boolean() }),
  history_clear_corrected: z.object({ id: z.string() }).strict(),
  history_process: z
    .object({
      requestId: z.number().int().nonnegative(),
      id: z.string(),
      preset: presetIdSchema,
    })
    .strict(),
  history_process_cancel: z.object({ requestId: z.number().int().nonnegative() }).strict(),
  settings_set_locale: z.object({ locale: localeSettingSchema }),
  settings_set_auto_update: z.object({ enabled: z.boolean() }),
  settings_set_history: z.object({ enabled: z.boolean(), keep: z.number().int() }).strict(),
  settings_set_audio_cache: z
    .object({ enabled: z.boolean(), keep: z.number().int(), maxMb: z.number().int() })
    .strict(),
  audio_cache_delete: z.object({ id: z.string() }).strict(),
  settings_set_backup: z.object({ weekly: z.boolean() }).strict(),
  audio_retake: z
    .object({
      id: z.string(),
      asr: recognitionChoiceSchema.optional(),
      refine: polishChoiceSchema.optional(),
      vadTrim: z.boolean().optional(),
    })
    .strict(),
  import_add: z
    .object({
      paths: z.array(z.string()),
      asr: recognitionChoiceSchema,
      refine: polishModelSchema.optional(),
      language: z.string().optional(),
    })
    .strict(),
  import_cancel: z.object({ id: z.string() }).strict(),
  import_retry: z.object({ id: z.string() }).strict(),
  import_remove: z.object({ id: z.string() }).strict(),
  settings_set_overlay: z
    .object({ placement: overlayPlacementSchema, position: overlayPositionSchema.optional() })
    .strict(),
  hotkey_edge: z.object({
    pressed: z.boolean(),
    atMs: z.number().int().nonnegative().optional(),
    source: z.enum(EDGE_SOURCES).optional(),
    purpose: z.enum(TAKE_KINDS).optional(),
    chorded: z.boolean().optional(),
    joined: z.enum(TAKE_KINDS).nullable().optional(),
  }),
  settings_set_mode_keys: z
    .object({
      translateCombo: soloComboSchema.nullable(),
      askCombo: soloComboSchema.nullable(),
      translateSelectionCombo: soloComboSchema.nullable(),
      translateHotkey: z.string().nullable(),
      askHotkey: z.string().nullable(),
      translateSelectionHotkey: z.string().nullable(),
    })
    .strict(),
  settings_set_translate_targets: z
    .object({ targets: z.array(z.string()), current: z.string() })
    .strict(),
  translate_target_set: z.object({ target: z.string() }).strict(),
  take_switch_kind: z.object({ kind: z.enum(TAKE_KINDS) }).strict(),
  settings_set_overlay_style: z.object({ style: overlayStyleSchema.strict() }).strict(),
  settings_set_activation: z.object({
    activation: activationSchema,
    holdThresholdMs: z.number().int().nonnegative(),
    extraRecordingMs: z.number().int().nonnegative(),
  }),
  model_download: z.object({ id: z.string() }),
  model_cancel: z.object({ id: z.string() }),
  model_remove: z.object({ id: z.string() }),
  model_import: z.object({ id: z.string() }),
  model_terms_accept: z.object({ id: z.string() }),
  dictionary_add: z
    .object({
      entry: dictionaryDraftSchema,
      historyId: z.string().nullable().optional(),
    })
    .strict(),
  dictionary_update: z.object({ id: z.string(), entry: dictionaryDraftSchema.strict() }).strict(),
  dictionary_remove: z.object({ id: z.string() }).strict(),
  dictionary_reorder: z.object({ ids: z.array(z.string()) }).strict(),
  vocabulary_suggestion_ignore: z
    .object({ heard: z.string(), polished: z.string(), target: dictionaryTargetSchema.optional() })
    .strict(),
  vocabulary_suggestion_unignore: z
    .object({ heard: z.string(), polished: z.string(), target: dictionaryTargetSchema.optional() })
    .strict(),
  rules_add: z.object({ rule: ruleDraftSchema.strict() }).strict(),
  rules_update: z.object({ id: z.string(), rule: ruleDraftSchema.strict() }).strict(),
  rules_remove: z.object({ id: z.string() }).strict(),
  rules_reorder: z.object({ ids: z.array(z.string()) }).strict(),
  rules_import: z.object({ toml: z.string(), mode: importModeSchema }).strict(),
  scenes_add: z.object({ scene: sceneDraftSchema.strict() }).strict(),
  scenes_update: z.object({ id: z.string(), scene: sceneDraftSchema.strict() }).strict(),
  scenes_remove: z.object({ id: z.string() }).strict(),
  scenes_reorder: z.object({ ids: z.array(z.string()) }).strict(),
  scenes_restore: z.object({ id: z.string() }).strict(),
  presets_add: z.object({ preset: presetDraftSchema.strict() }).strict(),
  presets_update: z.object({ id: z.string(), preset: presetDraftSchema.strict() }).strict(),
  presets_remove: z.object({ id: z.string() }).strict(),
  presets_try: z
    .object({
      id: z.number().int().nonnegative(),
      preset: presetIdSchema.nullable(),
      prompt: z.string().nullable(),
      text: z.string(),
    })
    .strict(),
  settings_set_context_sharing: z
    .object({ appName: z.boolean(), windowTitle: z.boolean() })
    .strict(),
  settings_set_pinned_scene: z.object({ id: z.string().nullable() }).strict(),
  settings_set_phone_talk: z.object({ mode: z.enum(PHONE_TALK_MODES) }).strict(),
  settings_set_serve: z
    .object({
      enabled: z.boolean(),
      port: z.number().int(),
      preset: z.string().nullable(),
      scene: z.string().nullable(),
    })
    .strict(),
  settings_set_proxy: z
    .object({
      mode: proxyModeSchema,
      server: z.string().nullable(),
      username: z.string().nullable(),
      noProxy: z.string(),
      password: z.string().nullable(),
    })
    .strict(),
  settings_set_home: z
    .object({
      url: z.string().nullable(),
      pipeline: z.string().nullable(),
      token: z.string().nullable(),
    })
    .strict(),
  home_probe: z
    .object({
      url: z.string().nullable(),
      token: z.string().nullable(),
      pipeline: z.string().nullable(),
    })
    .strict(),
  settings_set_mcp: z
    .object({
      enabled: z.boolean(),
      port: z.number().int(),
      read: mcpReadSchema,
      historyRange: mcpHistoryRangeSchema,
      write: mcpWriteSchema,
    })
    .strict(),
  mcp_copy_setup: z.object({ client: mcpSetupClientSchema }).strict(),
  mcp_undo: z.object({ id: z.string() }).strict(),
  usage_notice_dismiss: z.object({ notice: usageNoticeSchema }).strict(),
  refine_reminder: z.object({ reminder: refineReminderSchema }).strict(),
  prompt_shown: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("whats_new"), silent: z.boolean().optional() }).strict(),
    z.object({ kind: z.literal("star"), moment: starMomentSchema }).strict(),
    z.object({ kind: z.literal("wechat") }).strict(),
  ]),
  dictation_dismiss: z.object({ session: z.number().int().nonnegative() }).strict(),
  learn_notice_accept: z.object({ id: z.number().int().nonnegative() }).strict(),
  learn_notice_undo: z.object({ id: z.number().int().nonnegative() }).strict(),
  learn_notice_dismiss: z.object({ id: z.number().int().nonnegative() }).strict(),
  learn_notice_keep: z.object({ id: z.number().int().nonnegative() }).strict(),
} satisfies {
  [C in MutationCommand as CommandArgs[C] extends undefined ? never : C]: z.ZodType<CommandArgs[C]>;
};

/** Replay one fixture entry through the typed `Backend.invoke`, validating its args on the way. */
function replay(backend: TauriBackend, name: MutationCommand, args: unknown): Promise<void> {
  switch (name) {
    case "pairing_start":
    case "pairing_confirm":
    case "pairing_reject":
    case "pairing_cancel":
    case "pairing_reset":
    case "devices_refresh":
    case "connectivity_check":
    case "dictation_start":
    case "dictation_stop":
    case "dictation_cancel":
    case "history_clear":
    case "audio_cache_clear":
    case "recognition_trial":
    case "backup_folder_reset":
    case "backup_notice_dismiss":
    case "models_location_reset":
    case "models_location_cancel":
    case "update_check":
    case "update_install":
    case "serve_copy_token":
    case "serve_rotate_token":
    case "mcp_copy_token":
    case "mcp_rotate_token":
    case "network_refresh":
    case "home_sync_names":
    case "refine_notice_close":
    case "refine_retired_close":
    case "setup_guide_close":
    case "star_opened":
    case "wechat_followed":
    case "keys_notice_dismiss":
    case "usage_refresh":
    case "settings_apply_recommended_keys":
      if (args !== null)
        throw new Error(`${name} takes no args, fixture has ${JSON.stringify(args)}`);
      return backend.invoke(name);
    case "dictation_dismiss":
      return backend.invoke(name, argSchemas.dictation_dismiss.parse(args));
    case "learn_notice_accept":
      return backend.invoke(name, argSchemas.learn_notice_accept.parse(args));
    case "learn_notice_undo":
      return backend.invoke(name, argSchemas.learn_notice_undo.parse(args));
    case "learn_notice_dismiss":
      return backend.invoke(name, argSchemas.learn_notice_dismiss.parse(args));
    case "learn_notice_keep":
      return backend.invoke(name, argSchemas.learn_notice_keep.parse(args));
    case "pairing_join_code":
      return backend.invoke(name, argSchemas.pairing_join_code.parse(args));
    case "pairing_join_ticket":
      return backend.invoke(name, argSchemas.pairing_join_ticket.parse(args));
    case "device_forget":
      return backend.invoke(name, argSchemas.device_forget.parse(args));
    case "device_sync_set":
      return backend.invoke(name, argSchemas.device_sync_set.parse(args));
    case "device_rename":
      return backend.invoke(name, argSchemas.device_rename.parse(args));
    case "send_text":
      return backend.invoke(name, argSchemas.send_text.parse(args));
    case "phone_take_start":
      return backend.invoke(name, argSchemas.phone_take_start.parse(args));
    case "phone_text_send":
      return backend.invoke(name, argSchemas.phone_text_send.parse(args));
    case "phone_share_text":
      return backend.invoke(name, argSchemas.phone_share_text.parse(args));
    case "settings_set_pairing_always_on":
      return backend.invoke(name, argSchemas.settings_set_pairing_always_on.parse(args));
    case "phone_take_stop":
    case "phone_take_cancel":
    case "sent_texts_clear":
    case "relay_reconnect":
      return backend.invoke(name);
    case "settings_set_relay":
      return backend.invoke(name, argSchemas.settings_set_relay.parse(args));
    case "settings_set_theme":
      return backend.invoke(name, argSchemas.settings_set_theme.parse(args));
    case "settings_set_system_theme_pair":
      return backend.invoke(name, argSchemas.settings_set_system_theme_pair.parse(args));
    case "settings_set_hotkey":
      return backend.invoke(name, argSchemas.settings_set_hotkey.parse(args));
    case "settings_set_edit_hotkey":
      return backend.invoke(name, argSchemas.settings_set_edit_hotkey.parse(args));
    case "settings_set_copy_last_hotkey":
      return backend.invoke(name, argSchemas.settings_set_copy_last_hotkey.parse(args));
    case "settings_set_learn_hotkey":
      return backend.invoke(name, argSchemas.settings_set_learn_hotkey.parse(args));
    case "settings_set_home_hotkey":
      return backend.invoke(name, argSchemas.settings_set_home_hotkey.parse(args));
    case "settings_set_solo_key":
      return backend.invoke(name, argSchemas.settings_set_solo_key.parse(args));
    case "settings_set_mode_keys":
      return backend.invoke(name, argSchemas.settings_set_mode_keys.parse(args));
    case "settings_set_translate_targets":
      return backend.invoke(name, argSchemas.settings_set_translate_targets.parse(args));
    case "translate_target_set":
      return backend.invoke(name, argSchemas.translate_target_set.parse(args));
    case "take_switch_kind":
      return backend.invoke(name, argSchemas.take_switch_kind.parse(args));
    case "settings_set_overlay_style":
      return backend.invoke(name, argSchemas.settings_set_overlay_style.parse(args));
    case "settings_set_microphone":
      return backend.invoke(name, argSchemas.settings_set_microphone.parse(args));
    case "settings_set_recording":
      return backend.invoke(name, argSchemas.settings_set_recording.parse(args));
    case "hotkey_capture":
      return backend.invoke(name, argSchemas.hotkey_capture.parse(args));
    case "settings_set_engines":
      return backend.invoke(name, argSchemas.settings_set_engines.parse(args));
    case "settings_patch_engines":
      return backend.invoke(name, argSchemas.settings_patch_engines.parse(args));
    case "provider_key_set":
      return backend.invoke(name, argSchemas.provider_key_set.parse(args));
    case "engines_quota_reset":
      return backend.invoke(name, argSchemas.engines_quota_reset.parse(args));
    case "provider_probe":
      return backend.invoke(name, argSchemas.provider_probe.parse(args));
    case "provider_models_refresh":
      return backend.invoke(name, argSchemas.provider_models_refresh.parse(args));
    case "history_delete":
      return backend.invoke(name, argSchemas.history_delete.parse(args));
    case "history_star":
      return backend.invoke(name, argSchemas.history_star.parse(args));
    case "history_clear_corrected":
      return backend.invoke(name, argSchemas.history_clear_corrected.parse(args));
    case "settings_set_locale":
      return backend.invoke(name, argSchemas.settings_set_locale.parse(args));
    case "settings_set_auto_update":
      return backend.invoke(name, argSchemas.settings_set_auto_update.parse(args));
    case "settings_set_history":
      return backend.invoke(name, argSchemas.settings_set_history.parse(args));
    case "settings_set_audio_cache":
      return backend.invoke(name, argSchemas.settings_set_audio_cache.parse(args));
    case "audio_cache_delete":
      return backend.invoke(name, argSchemas.audio_cache_delete.parse(args));
    case "settings_set_backup":
      return backend.invoke(name, argSchemas.settings_set_backup.parse(args));
    case "audio_retake":
      return backend.invoke(name, argSchemas.audio_retake.parse(args));
    case "import_add":
      return backend.invoke(name, argSchemas.import_add.parse(args));
    case "import_cancel":
      return backend.invoke(name, argSchemas.import_cancel.parse(args));
    case "import_retry":
      return backend.invoke(name, argSchemas.import_retry.parse(args));
    case "import_remove":
      return backend.invoke(name, argSchemas.import_remove.parse(args));
    case "settings_set_overlay":
      return backend.invoke(name, argSchemas.settings_set_overlay.parse(args));
    case "hotkey_edge":
      return backend.invoke(name, argSchemas.hotkey_edge.parse(args));
    case "settings_set_activation":
      return backend.invoke(name, argSchemas.settings_set_activation.parse(args));
    case "model_download":
      return backend.invoke(name, argSchemas.model_download.parse(args));
    case "model_cancel":
      return backend.invoke(name, argSchemas.model_cancel.parse(args));
    case "model_remove":
      return backend.invoke(name, argSchemas.model_remove.parse(args));
    case "model_import":
      return backend.invoke(name, argSchemas.model_import.parse(args));
    case "model_terms_accept":
      return backend.invoke(name, argSchemas.model_terms_accept.parse(args));
    case "dictionary_add":
      return backend.invoke(name, argSchemas.dictionary_add.parse(args));
    case "dictionary_update":
      return backend.invoke(name, argSchemas.dictionary_update.parse(args));
    case "dictionary_remove":
      return backend.invoke(name, argSchemas.dictionary_remove.parse(args));
    case "dictionary_reorder":
      return backend.invoke(name, argSchemas.dictionary_reorder.parse(args));
    case "vocabulary_suggestion_ignore":
      return backend.invoke(name, argSchemas.vocabulary_suggestion_ignore.parse(args));
    case "vocabulary_suggestion_unignore":
      return backend.invoke(name, argSchemas.vocabulary_suggestion_unignore.parse(args));
    case "rules_add":
      return backend.invoke(name, argSchemas.rules_add.parse(args));
    case "rules_update":
      return backend.invoke(name, argSchemas.rules_update.parse(args));
    case "rules_remove":
      return backend.invoke(name, argSchemas.rules_remove.parse(args));
    case "rules_reorder":
      return backend.invoke(name, argSchemas.rules_reorder.parse(args));
    case "rules_import":
      return backend.invoke(name, argSchemas.rules_import.parse(args));
    case "scenes_add":
      return backend.invoke(name, argSchemas.scenes_add.parse(args));
    case "scenes_update":
      return backend.invoke(name, argSchemas.scenes_update.parse(args));
    case "scenes_remove":
      return backend.invoke(name, argSchemas.scenes_remove.parse(args));
    case "scenes_reorder":
      return backend.invoke(name, argSchemas.scenes_reorder.parse(args));
    case "scenes_restore":
      return backend.invoke(name, argSchemas.scenes_restore.parse(args));
    case "presets_add":
      return backend.invoke(name, argSchemas.presets_add.parse(args));
    case "presets_update":
      return backend.invoke(name, argSchemas.presets_update.parse(args));
    case "presets_remove":
      return backend.invoke(name, argSchemas.presets_remove.parse(args));
    case "presets_try":
      return backend.invoke(name, argSchemas.presets_try.parse(args));
    case "history_process":
      return backend.invoke(name, argSchemas.history_process.parse(args));
    case "history_process_cancel":
      return backend.invoke(name, argSchemas.history_process_cancel.parse(args));
    case "settings_set_context_sharing":
      return backend.invoke(name, argSchemas.settings_set_context_sharing.parse(args));
    case "settings_set_pinned_scene":
      return backend.invoke(name, argSchemas.settings_set_pinned_scene.parse(args));
    case "settings_set_phone_talk":
      return backend.invoke(name, argSchemas.settings_set_phone_talk.parse(args));
    case "settings_set_serve":
      return backend.invoke(name, argSchemas.settings_set_serve.parse(args));
    case "settings_set_proxy":
      return backend.invoke(name, argSchemas.settings_set_proxy.parse(args));
    case "settings_set_home":
      return backend.invoke(name, argSchemas.settings_set_home.parse(args));
    case "home_probe":
      return backend.invoke(name, argSchemas.home_probe.parse(args));
    case "settings_set_mcp":
      return backend.invoke(name, argSchemas.settings_set_mcp.parse(args));
    case "mcp_copy_setup":
      return backend.invoke(name, argSchemas.mcp_copy_setup.parse(args));
    case "mcp_undo":
      return backend.invoke(name, argSchemas.mcp_undo.parse(args));
    case "refine_reminder":
      return backend.invoke(name, argSchemas.refine_reminder.parse(args));
    case "prompt_shown":
      return backend.invoke(name, argSchemas.prompt_shown.parse(args));
    case "usage_notice_dismiss":
      return backend.invoke(name, argSchemas.usage_notice_dismiss.parse(args));
    case "core_commit":
      return backend.invoke(name, argSchemas.core_commit.parse(args));
  }
}

/** Deep copy with `path` replaced by `value` (or removed when `value` is `undefined`). */
function mutate(input: unknown, path: readonly string[], value: unknown): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(input));
  let cursor: unknown = copy;
  for (const key of path.slice(0, -1)) {
    if (typeof cursor !== "object" || cursor === null) throw new Error(`no ${key} in fixture`);
    cursor = Reflect.get(cursor, key);
  }
  const last = path.at(-1);
  if (typeof cursor !== "object" || cursor === null || last === undefined) {
    throw new Error(`bad path ${path.join(".")}`);
  }
  if (value === undefined) Reflect.deleteProperty(cursor, last);
  else Reflect.set(cursor, last, value);
  return copy;
}

describe("IPC contract fixtures (written by the Rust side)", () => {
  const state = loadFixture("state.json");
  const events = z.array(z.unknown()).parse(loadFixture("events.json"));
  const commands = commandsFileSchema.parse(loadFixture("commands.json"));

  it("state.json is a UiState and every field the UI renders survives parsing", () => {
    const parsed = uiStateSchema.parse(state);
    expect(parsed.identity?.name).toBe("Surface-Laptop");
    expect(parsed.identity?.public_key).toMatch(/^[0-9a-f]{64}$/);
    const { engines, ...settings } = parsed.settings;
    expect(settings).toEqual({
      schema: 1,
      theme: "dawn",
      follow_system_theme: true,
      system_theme_pair: "mint",
      relay_url: "wss://relay.example.test/ws",
      relay_enabled: true,
      hotkey: "Ctrl+Alt+Space",
      locale: "zh-cn",
      auto_update: true,
      activation: "hold_or_toggle",
      hold_threshold_ms: 300,
      extra_recording_ms: 150,
      edit_hotkey: "Ctrl+Alt+E",
      solo_key: "right_ctrl",
      // docs/dictation.md §28: a 复制上一条结果 chord, none by default.
      copy_last_hotkey: "Ctrl+Shift+V",
      // docs/dictation.md §36: a home chord, none by default.
      home_hotkey: "Ctrl+Alt+H",
      pairing_always_on: true,
      context_sharing: { app_name: false, window_title: true },
      history: { enabled: true, keep: 200 },
      overlay: "top",
      overlay_position: { monitor: "\\\\.\\DISPLAY2", x: 2500, y: 9000 },
      microphone: "wasapi:{0.0.1.00000000}.{c2}",
      recording: {
        source: "mixed",
        output_device: "wasapi:{0.0.0.00000000}.{a1}",
        max_minutes: 60,
        echo_cancel: false,
        ready_sound: "silent",
      },
      serve: {
        enabled: true,
        port: 47840,
        preset: "prompt",
        scene: "5c0ffee0-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
      },
      // docs/dictation.md §24: a manual proxy that signs in; its password is not here.
      proxy: {
        mode: "manual",
        server: "http://proxy.example.com:3128",
        username: "alice",
        no_proxy: "corp.example.com,10.0.0.0/8",
      },
      // docs/dictation.md §25: the MCP service on, sharing the full history of the last 7 days.
      mcp: {
        enabled: true,
        port: 47841,
        read: "full",
        history_range: "last_7_days",
        write: "dictionary",
      },
      // docs/dictation.md §20.11: the phone's talk button tapped, away from holding.
      phone_talk: "tap",
      // docs/dictation.md §26: the recording cache keeps more, in more space, than by default.
      audio_cache: { enabled: true, keep: 50, max_mb: 500 },
      // docs/dictation.md §4.6.1: no weekly backup, into a folder of the user's.
      backup: { weekly: false, folder: "D:\\同步盘\\Voltip 备份" },
      // docs/dictation.md §36: a Home Assistant on the local network and its pipeline; no token.
      home: { url: "http://192.168.1.20:8123", pipeline: "01jdg7xw5q2m9v4k8t3r6n1c0z" },
      // docs/dictation.md §39.2, §39.4, §39.11: the target languages with the one in use, a second
      // key for the translation, for the question and for the selected text's translation, and a
      // chord of the last two's own.
      translate_targets: ["en", "zh", "ja"],
      translate_target: "ja",
      translate_combo: "right_shift",
      ask_combo: "space",
      ask_hotkey: "Ctrl+Alt+Q",
      translate_selection_combo: "period",
      translate_selection_hotkey: "Ctrl+Alt+U",
      // docs/dictation.md §39.6: the pill the way the user likes it.
      overlay_style: {
        layout: "minimal",
        wave: "prism",
        color: "#0a84ff",
        surface: "ink",
        size: "small",
        text: "line",
      },
    });
    expect(parsed.app_version).toBe("0.3.0");
    // docs/dictation.md §4.6.1: the automatic backups in a folder of the user's, the newest a
    // weekly one, and the backup before an update that failed named until closed.
    expect(parsed.auto_backup).toEqual({
      available: true,
      // User decision D23: this computer's tag, the start of the sample desktop key's fingerprint.
      device: "02d449a3",
      folder: "D:\\同步盘\\Voltip 备份",
      default_folder: "C:\\Users\\me\\AppData\\Roaming\\voltip\\Voltip\\data\\backups",
      custom: true,
      last: {
        name: "voltip-auto-20261030-152000-weekly-02d449a3.voltip-backup",
        at_ms: 1758700600000,
        kind: "weekly",
      },
      failure: { kind: "update", at_ms: 1758700540000, detail: "Access is denied. (os error 5)" },
      notice: { kind: "update", at_ms: 1758700540000, detail: "Access is denied. (os error 5)" },
    });
    // docs/dictation.md §23.6: the app's local speech service, running.
    expect(parsed.serve).toEqual({
      available: true,
      phase: "running",
      address: "http://127.0.0.1:47840/v1",
    });
    // docs/dictation.md §24: the password saved (not its value), the system's proxy.
    expect(parsed.network).toEqual({ proxy_password: true, system_proxy: "http://127.0.0.1:7890" });
    // docs/dictation.md §25: the MCP service running, a client, a write to undo, a waiting rule.
    expect(parsed.mcp.address).toBe("http://127.0.0.1:47841/mcp");
    expect(parsed.mcp.clients).toEqual([{ name: "claude-code", last_seen_ms: 1_758_700_600_000 }]);
    expect(parsed.mcp.activity.map((a) => [a.action, a.undoable, a.pending])).toEqual([
      ["add_entry", true, false],
      ["add_rule", true, true],
      ["search_history", false, false],
    ]);
    expect(parsed.dictionary.at(-1)?.source).toEqual({ kind: "mcp", client: "claude-code" });
    expect(parsed.rules.map((r) => [r.source.kind, r.pending])).toEqual([
      ["manual", false],
      ["manual", false],
      ["mcp", true],
    ]);
    // docs/dictation.md §10.6: what the local models can run on, a discrete and an integrated GPU.
    expect(parsed.hardware.cpu_threads).toBe(16);
    expect(parsed.hardware.gpus.map((g) => [g.name, g.integrated])).toEqual([
      ["Vulkan0", false],
      ["Vulkan1", true],
    ]);
    expect(parsed.models.every((m) => m.repo.includes("/"))).toBe(true);
    // `Settings.engines` is `#[serde(default)]` on the Rust side: whatever the fixture carries must
    // be an EngineSettings, and a fixture without it parses to the defaults.
    expect(engineSettingsSchema.safeParse(engines).success).toBe(true);
    // docs/dictation.md §3 / §10: the provider fields ride along in settings and status.
    expect(PROVIDER_IDS).toContain(engines.asr_provider);
    expect(PROVIDER_IDS).toContain(parsed.engines.asr_provider);
    expect(typeof parsed.engines.local_ready).toBe("boolean");
    expect(Array.isArray(parsed.models)).toBe(true);
    // docs/dictation.md §12 / §13: the output mode rides in settings and status, the activation in
    // settings; Rust serialises all of them unconditionally (`#[serde(default)]` without a skip),
    // so the raw fixture carries the keys — the defaults in the schema are for older cores only.
    expect(OUTPUT_MODES).toContain(engines.output_mode);
    expect(typeof engines.vad_trim).toBe("boolean");
    // docs/dictation.md §28: both switches off in the fixture, so Rust sends them (it omits `true`).
    expect([engines.insert_check, engines.result_cards_stay]).toEqual([false, false]);
    // §35.10: the experiment on in the fixture, so Rust sends it (it omits `false`).
    expect(engines.follow_edits).toBe(true);
    expect(engineSettingsSchema.parse({}).follow_edits).toBe(false);
    expect(engines.done_dwell_ms).toBe(500);
    expect(OUTPUT_MODES).toContain(parsed.engines.effective_output_mode);
    expect(ACTIVATIONS).toContain(parsed.settings.activation);
    const rawSettings = z
      .record(z.string(), z.unknown())
      .parse(Reflect.get(Object(state), "settings"));
    for (const key of ["activation", "hold_threshold_ms", "extra_recording_ms"])
      expect(Object.hasOwn(rawSettings, key)).toBe(true);
    const rawEngines = z.record(z.string(), z.unknown()).parse(rawSettings.engines);
    for (const key of ["output_mode", "vad_trim"])
      expect(Object.hasOwn(rawEngines, key)).toBe(true);
    const rawStatus = z
      .record(z.string(), z.unknown())
      .parse(Reflect.get(Object(state), "engines"));
    expect(Object.hasOwn(rawStatus, "effective_output_mode")).toBe(true);
    // Every history row names its output mode (§12); the fixture's are whole takes.
    expect(parsed.history_recent.map((e) => e.mode)).toEqual(
      parsed.history_recent.map(() => "whole_take"),
    );
    expect(parsed.dictation.phase.phase === "done" && parsed.dictation.phase.mode).toBe(
      "whole_take",
    );
    expect(parsed.relay).toEqual({
      endpoint: "wss://relay.example.test/ws",
      source: "user",
      state: "connected",
      attempts: 2,
    });
    expect(parsed.pairing.state).toEqual({ state: "awaiting_verification" });
    expect(parsed.pairing.safety_code?.words).toEqual(["amber", "canyon", "lantern", "orbit"]);
    expect(parsed.pairing.peer?.platform).toBe("android");
    expect(parsed.devices.map((d) => d.connection)).toEqual([
      { state: "online" },
      {
        state: "identity_changed",
        presented_fingerprint: "DE:B0:E3:8C · ED:1E:41:DE",
      },
    ]);
    expect(parsed.devices[0]?.device.last_seen).toBeGreaterThan(0);
    expect(parsed.devices[1]?.device.last_seen).toBeUndefined();
  });

  it("state.json is not accepted once a field is wrong or missing", () => {
    const broken: [string, unknown][] = [
      ["bad key", mutate(state, ["identity", "public_key"], "not-hex")],
      ["unknown pairing phase", mutate(state, ["pairing", "state", "state"], "dancing")],
      ["future settings schema", mutate(state, ["settings", "schema"], 2)],
      ["unknown theme", mutate(state, ["settings", "theme"], "neon")],
      ["missing relay", mutate(state, ["relay"], undefined)],
      ["negative attempts", mutate(state, ["relay", "attempts"], -1)],
      ["devices not a list", mutate(state, ["devices"], "none")],
      [
        "safety code with three words",
        mutate(state, ["pairing", "safety_code", "words"], ["a", "b", "c"]),
      ],
    ];
    const verdicts = broken.map(([label, value]) => [
      label,
      uiStateSchema.safeParse(value).success,
    ]);
    expect(verdicts).toEqual(broken.map(([label]) => [label, false]));
  });

  it("events.json parses with the UiEvent schema and covers every variant", () => {
    const results = events.map((raw) => uiEventSchema.safeParse(raw));
    expect(results.map((r) => r.error?.issues ?? "ok")).toEqual(events.map(() => "ok"));
    const parsed = results.map((r) => r.data);
    const seen = new Set<string>(parsed.flatMap((e) => (e ? [e.type] : [])));
    expect(EVENT_TYPES.filter((type) => !seen.has(type))).toEqual([]);
    const failed = parsed.find((e) => e?.type === "pairing" && e.state.state === "failed");
    expect(
      failed && failed.type === "pairing" && failed.state.state === "failed" && failed.state.reason,
    ).toEqual({
      kind: "relay",
      code: "session_expired",
    });
    const devices = parsed.find((e) => e?.type === "devices");
    expect(devices?.type === "devices" && devices.devices.map((d) => d.connection.state)).toEqual([
      "offline",
      "connecting",
      "online",
      "identity_changed",
    ]);
  });

  it("regression: section 12 and 13 dictation fields survive parsing: locked, live.injected, finalizing, done.mode / segments / live_error, cancelled.injected_chars, history.mode, engines.effective_output_mode", () => {
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    const dictation = parsed.flatMap((e) => (e.type === "dictation" ? [e.phase] : []));
    const listening = dictation.flatMap((p) => (p.phase === "listening" ? [p] : []));
    // `locked` is always on the wire: both values appear, none is defaulted.
    expect(listening.map((p) => p.locked)).toContain(true);
    expect(listening.map((p) => p.locked)).toContain(false);
    const rawListening = events.filter(
      (raw) =>
        z.object({ phase: z.object({ phase: z.string() }) }).safeParse(raw).data?.phase.phase ===
        "listening",
    );
    for (const raw of rawListening)
      expect(
        Object.hasOwn(
          z.object({ phase: z.record(z.string(), z.unknown()) }).parse(raw).phase,
          "locked",
        ),
      ).toBe(true);
    // `live.injected` counts pasted sentences (0 and 1 in the fixture).
    const injected = listening.flatMap((p) => (p.live === undefined ? [] : [p.live.injected]));
    expect(injected).toContain(0);
    expect(injected).toContain(1);
    // The streaming modes' `finalizing` stage carries the preview.
    const finalizing = dictation.find((p) => p.phase === "processing" && p.stage === "finalizing");
    expect(finalizing?.phase === "processing" && finalizing.preview).toBe(
      "把 fetchUser 改成 async，然后加上错误",
    );
    // `done` names its mode; a streaming take carries the sentences, a degraded one the reason.
    // The fixtures gained a 边说边输入 take after a window switch on purpose (2026-11-23, `rest`),
    // so `live_inject` is among the modes, one more `check` is absent and one more
    // `target_changed` is on the list below.
    const done = dictation.flatMap((p) => (p.phase === "done" ? [p] : []));
    expect(new Set(done.map((p) => p.mode))).toEqual(
      new Set(["whole_take", "streaming_final", "live_inject"]),
    );
    const streamed = done.find((p) => p.mode === "streaming_final");
    expect(streamed?.segments?.map((s) => s.text)).toEqual([
      "把 fetchUser 改成 async，",
      "然后加上错误处理",
    ]);
    expect(done.find((p) => p.live_error !== undefined)?.live_error).toBe(
      "open: asr: 实时识别模型未下载：实时预览",
    );
    // docs/dictation.md §28: the insert check rides on `done` (absent when none ran); an unknown
    // value is refused.
    expect(done.map((p) => p.check)).toEqual([
      "written",
      undefined,
      undefined,
      "not_written",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    // §14.3 and §14.9: why a requested paste left the text on the clipboard; an unknown code is
    // refused.
    expect(done.flatMap((p) => (p.clipboard_code === undefined ? [] : [p.clipboard_code]))).toEqual(
      ["target_changed", "remote_denied", "remote_unavailable", "target_changed"],
    );
    const refused = events.find((raw) =>
      JSON.stringify(raw).includes('"clipboard_code":"remote_denied"'),
    );
    expect(
      uiEventSchema.safeParse(mutate(refused, ["phase", "clipboard_code"], "refused")).success,
    ).toBe(false);
    const notWritten = events.find((raw) => JSON.stringify(raw).includes('"check":"not_written"'));
    expect(uiEventSchema.safeParse(mutate(notWritten, ["phase", "check"], "maybe")).success).toBe(
      false,
    );
    // `cancelled.injected_chars`: 0 for every other mode, the pasted count under live_inject.
    const cancelled = dictation.flatMap((p) => (p.phase === "cancelled" ? [p.injected_chars] : []));
    expect(cancelled).toEqual([0, 21]);
    // History rows carry the same three fields.
    const rows = parsed.flatMap((e) => (e.type === "history" ? e.recent : []));
    // …and the insert check on an inserted outcome (§28).
    expect(
      rows.flatMap((r) =>
        r.outcome.kind === "inserted" && r.outcome.check !== undefined ? [r.outcome.check] : [],
      ),
    ).toEqual(expect.arrayContaining(["unconfirmed", "not_written"]));
    const live = rows.find((r) => r.mode === "live_inject");
    expect(live?.segments).toHaveLength(2);
    expect(live?.live_error).toBe("live tap overrun: the decoder fell behind the microphone");
    expect(rows.every((r) => OUTPUT_MODES.includes(r.mode))).toBe(true);
    // `engines.effective_output_mode`: every value the core can report.
    const effective = parsed.flatMap((e) =>
      e.type === "engines" ? [e.effective_output_mode] : [],
    );
    expect(new Set(effective)).toEqual(new Set(["whole_take", "streaming_final", "live_inject"]));
    // Mutations of the new fields are refused.
    const cancelledRaw = events.find(
      (raw) =>
        uiEventSchema.safeParse(raw).data?.type === "dictation" &&
        JSON.stringify(raw).includes('"injected_chars":21'),
    );
    expect(
      uiEventSchema.safeParse(mutate(cancelledRaw, ["phase", "injected_chars"], -1)).success,
    ).toBe(false);
    const finalizingRaw = events.find((raw) => JSON.stringify(raw).includes('"finalizing"'));
    expect(
      uiEventSchema.safeParse(mutate(finalizingRaw, ["phase", "stage"], "thinking")).success,
    ).toBe(false);
    const enginesRaw = events.find((raw) => uiEventSchema.safeParse(raw).data?.type === "engines");
    expect(
      uiEventSchema.safeParse(mutate(enginesRaw, ["effective_output_mode"], "batch")).success,
    ).toBe(false);
    const settingsRaw = events.find(
      (raw) => uiEventSchema.safeParse(raw).data?.type === "settings",
    );
    expect(uiEventSchema.safeParse(mutate(settingsRaw, ["activation"], "press")).success).toBe(
      false,
    );
    expect(uiEventSchema.safeParse(mutate(settingsRaw, ["hold_threshold_ms"], -5)).success).toBe(
      false,
    );
  });

  it("regression: 边说边输入's copied rest and the live text's streaming and switched flags survive parsing (docs/dictation.md §12, §14.3)", () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: after a window switch the result
    // card pasted and copied `done.text`, the whole take, whose start was typed already; the core
    // now sends what went to the clipboard as `rest`, and tells the pill that a take streams
    // (`live.streaming`) and that the window changed (`live.switched`).
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    const dictation = parsed.flatMap((e) => (e.type === "dictation" ? [e.phase] : []));
    const done = dictation.flatMap((p) => (p.phase === "done" ? [p] : []));
    const copied = done.filter((p) => p.rest !== undefined);
    expect(copied.map((p) => [p.mode, p.clipboard_code, p.text, p.rest])).toEqual([
      ["live_inject", "target_changed", "你好，世界。今天天气很好。", "今天天气很好。"],
    ]);
    // Every streaming take's live text says so; `switched` is omitted while false. A voice edit is
    // one whole take, and its sample's live text says it does not stream: the fixtures changed on
    // purpose in the review of 2026-11-24 (`streaming` only where the pill shows the take's text),
    // so the dictation takes, the fixtures' streaming takes, are the ones that count here.
    const lives = (kind: "dictation" | "edit") =>
      parsed.flatMap((e) =>
        e.type === "dictation" &&
        e.kind === kind &&
        e.phase.phase === "listening" &&
        e.phase.live !== undefined
          ? [e.phase.live]
          : [],
      );
    const live = lives("dictation");
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((l) => l.streaming && !l.switched)).toBe(true);
    expect(lives("edit").map((l) => l.streaming)).toEqual([false]);
    const flagged = dictationPhaseSchema.parse({
      phase: "listening",
      started_at: 1,
      live: { committed: [], current: "", injected: 1, streaming: true, switched: true },
    });
    expect(
      flagged.phase === "listening" && [flagged.live?.streaming, flagged.live?.switched],
    ).toEqual([true, true]);
    const older = dictationPhaseSchema.parse({
      phase: "listening",
      started_at: 1,
      live: { committed: [], current: "a" },
    });
    expect(older.phase === "listening" && [older.live?.streaming, older.live?.switched]).toEqual([
      false,
      false,
    ]);
    const restRaw = events.find((raw) => JSON.stringify(raw).includes('"rest":'));
    expect(uiEventSchema.safeParse(restRaw).success).toBe(true);
    expect(uiEventSchema.safeParse(mutate(restRaw, ["phase", "rest"], 7)).success).toBe(false);
    const streamingRaw = events.find((raw) => JSON.stringify(raw).includes('"streaming":true'));
    expect(
      uiEventSchema.safeParse(mutate(streamingRaw, ["phase", "live", "streaming"], "yes")).success,
    ).toBe(false);
  });

  it("regression: the dictionary and rules events and the history hits and chinese_script survive parsing from the Rust fixtures", () => {
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    const dictionaries = parsed.flatMap((e) => (e.type === "dictionary" ? [e.entries] : []));
    expect(dictionaries.map((d) => d.length)).toEqual([3, 0]);
    const [manual, fromHistory, fromTool] = dictionaries[0] ?? [];
    // docs/dictation.md §25: written by an AI tool, which it names.
    expect(fromTool?.source).toEqual({ kind: "mcp", client: "claude-code" });
    expect(manual?.source).toEqual({ kind: "manual" });
    expect(manual?.heard_as).toEqual(["fetch user", "费驰优瑟"]);
    expect(fromHistory?.source.kind === "history" && fromHistory.source.history_id).toBe(
      "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    );
    expect(fromHistory?.enabled).toBe(false);
    const ruleLists = parsed.flatMap((e) => (e.type === "rules" ? [e.rules] : []));
    expect(ruleLists.map((r) => r.map((x) => `${x.kind}:${x.name}`))).toEqual([
      ["literal:git push", "regex:PR 编号", "literal:非书 → 飞书"],
      [],
    ]);
    // docs/dictation.md §25: an AI tool's rule waits for approval, off; the others are the user's.
    expect(ruleLists[0]?.map((x) => [x.source.kind, x.pending, x.enabled])).toEqual([
      ["manual", false, true],
      ["manual", false, false],
      ["mcp", true, false],
    ]);
    expect(ruleLists[0]?.[1]?.pattern).toBe("\\bpr (\\d+)");
    // History rows name what fired; a row where nothing fired has no key at all.
    const rows = parsed.flatMap((e) => (e.type === "history" ? e.recent : []));
    expect(rows.find((r) => r.vocabulary !== undefined)?.vocabulary).toEqual({
      corrections: [{ id: "3b241101-e2bb-4255-8caf-4136c566a962", count: 1 }],
      rules: [{ id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", count: 2 }],
    });
    const rawRows = events.flatMap((raw) => {
      const r = z
        .object({
          type: z.literal("history"),
          recent: z.array(z.record(z.string(), z.unknown())),
        })
        .safeParse(raw);
      return r.success ? r.data.recent : [];
    });
    expect(rawRows.some((r) => !Object.hasOwn(r, "vocabulary"))).toBe(true);
    // `chinese_script` is always serialised in settings (§17).
    const settings = parsed.find((e) => e.type === "settings");
    expect(settings?.type === "settings" && settings.engines.chinese_script).toBe("simplified");
    const rawSettings = z
      .object({ engines: z.record(z.string(), z.unknown()) })
      .parse(events.find((raw) => uiEventSchema.safeParse(raw).data?.type === "settings"));
    expect(rawSettings.engines.chinese_script).toBe("simplified");
    const setEngines = commands.find((c) => c.name === "settings_set_engines");
    expect(argSchemas.settings_set_engines.parse(setEngines?.args).engines.chinese_script).toBe(
      "traditional",
    );
    const dictionaryRaw = events.find(
      (raw) => uiEventSchema.safeParse(raw).data?.type === "dictionary",
    );
    expect(
      uiEventSchema.safeParse(mutate(dictionaryRaw, ["entries", "0", "source", "kind"], "learned"))
        .success,
    ).toBe(false);
  });

  it("regression: the hotkey status carries what the session's hotkey can do", () => {
    const hotkeys = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success && r.data.type === "hotkey" && r.data.capturing !== true ? [r.data] : [];
    });
    expect(
      hotkeys.map((h) => [
        h.backend.split(" · ").at(-1),
        h.capabilities?.global,
        h.capabilities?.everywhere,
        h.capabilities?.hold,
      ]),
    ).toEqual([
      ["RegisterHotKey", true, true, true],
      ["XWayland", true, false, true],
      ["Wayland", false, false, false],
    ]);
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.hotkey.capabilities?.toggle_command).toBe("voltip-desktop --toggle");
    expect(parsedState.hotkey.capabilities?.edit_toggle_command).toBe(
      "voltip-desktop --edit-toggle",
    );
    const raw = events.find((e) => uiEventSchema.safeParse(e).data?.type === "hotkey");
    expect(uiEventSchema.safeParse(mutate(raw, ["capabilities", "hold"], "yes")).success).toBe(
      false,
    );
  });

  it("regression: only the relay is left (docs/pairing.md 「只走中继」): no LAN command, list or report part, and the relay check takes no arguments", () => {
    const names = commands.map((c) => c.name);
    expect(names).toContain("relay_reconnect");
    expect(names).not.toContain("pairing_join_nearby");
    expect(names).not.toContain("settings_set_lan_discovery");
    expect(commands.find((c) => c.name === "relay_reconnect")?.args ?? null).toBeNull();
    expect(JSON.stringify(state)).not.toMatch(/nearby|lan_discovery|direct_hints|last_connection/);
    const reports = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success && r.data.type === "connectivity" && r.data.report !== undefined
        ? [r.data.report]
        : [];
    });
    expect(reports.map((r) => r.relay.result?.result ?? "none")).toEqual([
      "ok",
      "timeout",
      "refused",
      "failed",
      "none",
    ]);
    expect(reports[0]?.peers.map((p) => [p.name, p.online, p.rtt_ms])).toEqual([
      ["Surface-Laptop", true, 61],
      ["iPad", false, undefined],
    ]);
  });

  it("the place the pill was dragged to survives parsing, and an older core has none (docs/dictation.md section 38)", () => {
    expect(uiStateSchema.parse(state).settings.overlay_position).toEqual({
      monitor: "\\\\.\\DISPLAY2",
      x: 2500,
      y: 9000,
    });
    const settings = z.record(z.string(), z.unknown()).parse(uiStateSchema.parse(state).settings);
    const { overlay_position: _gone, ...older } = settings;
    expect(settingsSchema.parse(older).overlay_position).toBeUndefined();
    expect(() => settingsSchema.parse({ ...older, overlay_position: { x: 10_001, y: 0 } })).toThrow(
      /10000/,
    );
  });

  it("regression: always-on pairing survives parsing, and an older settings file reads it off", () => {
    expect(uiStateSchema.parse(state).settings.pairing_always_on).toBe(true);
    const settings = z.record(z.string(), z.unknown()).parse(uiStateSchema.parse(state).settings);
    const { pairing_always_on: _gone, ...older } = settings;
    expect(settingsSchema.parse(older).pairing_always_on).toBe(false);
    const on = commands.find((c) => c.name === "settings_set_pairing_always_on");
    expect(argSchemas.settings_set_pairing_always_on.parse(on?.args).enabled).toBe(true);
  });

  it("regression: section 20.6 the phone's sent texts and a history entry's origin survive parsing", () => {
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.sent_texts.map((t) => [t.id, t.source, t.state.state])).toEqual([
      [5, "clipboard", "sending"],
      [4, "typed", "queued"],
      [3, "typed", "delivered"],
      [2, "clipboard", "delivered"],
      [1, "typed", "failed"],
    ]);
    const failed = parsedState.sent_texts.at(-1)?.state;
    expect(failed?.state === "failed" ? failed.code : undefined).toBe("no_answer");
    expect(parsedState.history_recent.at(-1)?.origin).toEqual({
      device: "Pixel 8",
      kind: "typed",
    });
    expect(parsedState.history_recent[0]?.origin).toBeUndefined();
    const lists = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success && r.data.type === "sent_texts" ? [r.data.texts.length] : [];
    });
    expect(lists).toEqual([0, 5]);
    // A state without the list (the desktop, an older phone) reads as empty.
    const { sent_texts: _gone, ...older } = z.record(z.string(), z.unknown()).parse(state);
    expect(uiStateSchema.parse(older).sent_texts).toEqual([]);
    const raw = events.find(
      (e) =>
        uiEventSchema.safeParse(e).data?.type === "sent_texts" &&
        JSON.stringify(e).includes("no_answer"),
    );
    expect(uiEventSchema.safeParse(mutate(raw, ["texts", "0", "source"], "voice")).success).toBe(
      false,
    );
    const send = commands.find((c) => c.name === "phone_text_send");
    expect(argSchemas.phone_text_send.parse(send?.args).source).toBe("typed");
  });

  it("regression: section 29.12 a model that comes as a package survives parsing: the package to download by hand and why it could not be used", () => {
    const lists = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success && r.data.type === "models" ? [r.data.models] : [];
    });
    const streaming = lists.flat().filter((m) => m.id === "zipformer-stream-zh-en");
    expect(streaming.length).toBeGreaterThan(0);
    for (const m of streaming) {
      expect(m.package?.name).toBe(
        "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2",
      );
      expect(m.package?.urls).toEqual([
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2",
      ]);
      expect(m.files.every((f) => f.urls.length === 0)).toBe(true);
    }
    expect(
      lists
        .flat()
        .filter((m) => m.id !== "zipformer-stream-zh-en")
        .every((m) => m.package === undefined),
    ).toBe(true);
    expect(streaming.flatMap((m) => (m.state.kind === "failed" ? [m.state.package] : []))).toEqual([
      { kind: "broken" },
      { kind: "missing", files: ["tokens.txt"] },
      { kind: "mismatched", files: ["decoder.onnx", "bpe.model"] },
    ]);
    const failed = events.find((e) => JSON.stringify(e).includes('"kind":"mismatched"'));
    const index = z
      .object({
        models: z.array(z.object({ state: z.object({ package: z.unknown().optional() }) })),
      })
      .parse(failed)
      .models.findIndex((m) => m.state.package !== undefined);
    expect(
      uiEventSchema.safeParse(
        mutate(failed, ["models", String(index), "state", "package", "kind"], "corrupt"),
      ).success,
    ).toBe(false);
  });

  it("regression: section 13.1 the lone-key trigger survives parsing: the setting, what the hook watches and why not, and the session's keys", () => {
    const hotkeys = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success && r.data.type === "hotkey" && r.data.capturing !== true ? [r.data] : [];
    });
    expect(
      hotkeys.map((h) => [
        h.solo_registered,
        h.solo_error !== undefined,
        h.solo_loss,
        h.solo_pressed,
        h.capabilities?.solo_keys.length,
      ]),
    ).toEqual([
      ["mouse_back", false, undefined, true, 7],
      // docs/dictation.md §29: the hook's X connection went away; the page words why.
      ["right_alt", false, "display", false, 7],
      [undefined, true, undefined, false, 0],
    ]);
    const lost = events.find((e) => JSON.stringify(e).includes('"solo_loss"'));
    expect(uiEventSchema.safeParse(mutate(lost, ["solo_loss"], "permission")).success).toBe(false);
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.settings.solo_key).toBe("right_ctrl");
    expect(parsedState.hotkey.solo_registered).toBe("right_ctrl");
    expect(parsedState.hotkey.capabilities?.solo_keys).not.toContain("fn");
    // An older core sends neither the setting nor the status fields: off, nothing watched.
    const { solo_key: _dropped, ...olderSettings } = z
      .record(z.string(), z.unknown())
      .parse(z.record(z.string(), z.unknown()).parse(state).settings);
    const older = uiStateSchema.parse({
      ...z.record(z.string(), z.unknown()).parse(state),
      settings: olderSettings,
    });
    expect(older.settings.solo_key).toBeNull();
    const raw = events.find((e) => uiEventSchema.safeParse(e).data?.type === "hotkey");
    expect(uiEventSchema.safeParse(mutate(raw, ["solo_registered"], "caps_lock")).success).toBe(
      false,
    );
    const setSolo = commands.find((c) => c.name === "settings_set_solo_key");
    expect(argSchemas.settings_set_solo_key.parse(setSolo?.args)).toEqual({
      key: "mouse_back",
    });
    expect(argSchemas.hotkey_edge.parse({ pressed: false, chorded: true }).chorded).toBe(true);
  });

  // docs/dictation.md §39: translating and asking with the dictation key.
  it("docs/dictation.md §39: the translation and the question survive parsing: their keys, the answer, the refusals, the history rows and their commands", () => {
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.recommended_keys).toBe(false);
    expect(parsed.flatMap((e) => (e.type === "recommended_keys" ? [e.in_force] : []))).toEqual([
      true,
    ]);
    const settings = parsed.flatMap((e) => (e.type === "settings" ? [e] : []));
    // The Rust side leaves out what nobody set; the pill's look falls back to the default one.
    expect(settings.at(-1)).not.toHaveProperty("translate_combo");
    expect(settings.at(-1)?.overlay_style ?? defaultOverlayStyle()).toEqual(defaultOverlayStyle());
    // The keyboard hook sees every second key; the X11 one sees none and tells of its AltGr.
    const hotkeys = parsed.flatMap((e) => (e.type === "hotkey" ? [e] : []));
    expect(hotkeys[0]?.capabilities?.solo_combos).toEqual([...SOLO_COMBOS]);
    expect(hotkeys[1]?.capabilities?.solo_combos).toEqual([]);
    expect(hotkeys[1]?.capabilities?.altgr).toBe(true);
    expect(hotkeys[0]?.capabilities?.translate_toggle_command).toBe(
      "voltip-desktop --translate-toggle",
    );
    // §39.9: the recorder's hook tells the three kinds of keys apart; nothing is heard at first.
    const recording = hotkeys.filter((h) => h.capture_hook === true);
    expect(recording.every((h) => h.capturing === true && h.registered === undefined)).toBe(true);
    expect(recording.map((h) => h.captured)).toEqual([
      undefined,
      { kind: "solo", key: "right_alt" },
      { kind: "solo_combo", key: "right_alt", combo: "space" },
      { kind: "chord", hotkey: "Ctrl+Alt+Comma" },
    ]);
    // §39.4: every reason a recording take stays what it is, by name.
    expect(
      parsed.flatMap((e) =>
        e.type === "error" && e.switch_refused !== undefined ? [e.switch_refused] : [],
      ),
    ).toEqual([...SWITCH_REFUSALS]);
    const takes = parsed.flatMap((e) =>
      e.type === "dictation" && (e.kind === "translate" || e.kind === "ask") ? [e] : [],
    );
    expect(
      takes.flatMap(({ phase }) =>
        phase.phase === "replied" ? [[phase.question, phase.truncated, phase.replacement]] : [],
      ),
    ).toEqual([
      ["听写和语音编辑有什么区别", false, false],
      ["听写和语音编辑有什么区别", true, false],
      ["听写和语音编辑有什么区别", false, true],
    ]);
    expect(takes.filter((d) => d.has_selection)).toHaveLength(1);
    expect(takes.flatMap(({ phase }) => (phase.phase === "failed" ? [phase.code] : []))).toEqual([
      "translate",
      "translate_unavailable",
      "ask_unavailable",
    ]);
    const rows = parsed
      .flatMap((e) => (e.type === "history" ? e.recent : []))
      .filter((r) => r.kind === "translate" || r.kind === "ask");
    expect(rows.map((r) => [r.kind, r.outcome.kind])).toEqual([
      ["translate", "inserted"],
      ["ask", "answered"],
      ["ask", "inserted"],
    ]);
    expect(rows[0]?.output_language).toBe("en");
    // docs/dictation.md §39.11: the translation of the selected text: what it was made from, the
    // language it is in, and a record without a recording or a speech model.
    const selected = parsed.flatMap((e) =>
      e.type === "dictation" && e.kind === "translate_selection" ? [e.phase] : [],
    );
    expect(
      selected.flatMap((phase) =>
        phase.phase === "replied" ? [[phase.question, phase.language, phase.replacement]] : [],
      ),
    ).toEqual([["Ship it once the test is fixed.", "zh", true]]);
    const [record] = parsed
      .flatMap((e) => (e.type === "history" ? e.recent : []))
      .filter((r) => r.kind === "translate_selection");
    expect(record).toMatchObject({
      raw_text: "Ship it once the test is fixed.",
      output_language: "zh",
      outcome: { kind: "answered" },
      asr_model: "",
      duration_ms: 0,
    });
    // The commands, and what a page must not send.
    const args = (name: string) => commands.find((c) => c.name === name)?.args;
    expect(argSchemas.settings_set_mode_keys.parse(args("settings_set_mode_keys"))).toEqual({
      translateCombo: "right_shift",
      askCombo: "space",
      translateHotkey: null,
      askHotkey: "Ctrl+Alt+Q",
      translateSelectionCombo: "period",
      translateSelectionHotkey: "Ctrl+Alt+U",
    });
    expect(argSchemas.take_switch_kind.parse(args("take_switch_kind"))).toEqual({ kind: "ask" });
    expect(argSchemas.hotkey_edge.parse({ pressed: true, joined: "translate" }).joined).toBe(
      "translate",
    );
    expect(argSchemas.take_switch_kind.safeParse({ kind: "rewrite" }).success).toBe(false);
  });

  // docs/dictation.md §3.19: what the pages read about the built-in clean-up that stopped.
  it("the notice of the built-in clean-up, its reason and the commands of a waiting form survive parsing", () => {
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    expect(uiStateSchema.parse(state).refine_retired).toEqual({ scenes: 1 });
    expect(uiStateSchema.parse(state).usage.builtin_refine).toBe(true);
    const notices = parsed.flatMap((e) => (e.type === "refine_retired" ? [e.notice] : []));
    expect(notices).toEqual([{ scenes: 0 }, null]);
    const engines = parsed.flatMap((e) =>
      e.type === "engines" && e.refine_issue === "builtin_retired" ? [e] : [],
    );
    expect(engines).toHaveLength(1);
    expect(engines[0]?.llm_provider).toBeUndefined();
    expect(engines[0]?.llm_fallback?.models[0]?.issue).toBe("builtin_retired");
    const seen = parsed.flatMap((e) => (e.type === "settings" ? [e.refine_retired_seen] : []));
    expect(seen.slice(0, 2)).toEqual([undefined, true]);
    // Its closing, with the day; whether that has come is the core's to say.
    expect(uiStateSchema.parse(state).refine_closing).toEqual({
      closes_on: MOCK_REFINE_CLOSES_ON,
      due: false,
      reminder: "dialog",
    });
    const closings = parsed.flatMap((e) => (e.type === "refine_closing" ? [e.closing] : []));
    expect(closings).toEqual([
      { closes_on: MOCK_REFINE_CLOSES_ON, due: true, reminder: "card" },
      { closes_on: MOCK_REFINE_CLOSES_ON, due: false },
      null,
    ]);
    const reminders = parsed.flatMap((e) => (e.type === "settings" ? [e.refine_reminder] : []));
    expect(reminders.slice(0, 2)).toEqual([undefined, "reminded"]);
    const failures = parsed.flatMap((e) =>
      e.type === "recognition_trial" && e.trial.state === "done" ? [e.trial.refine_failure] : [],
    );
    expect(failures).toContain("closed");
    const reminder = commands.find((c) => c.name === "refine_reminder");
    expect(argSchemas.refine_reminder.parse(reminder?.args)).toEqual({ reminder: "dismissed" });
    // docs/dictation.md §40: what's new due since the baseline, the Star's page opened; the events'
    // views, from nothing due to a Star invitation after a while of use; each prompt as shown.
    expect(uiStateSchema.parse(state).prompts).toEqual({
      whats_new: { since: "0.4.0", running: "0.4.2" },
      wechat: false,
      stats: { days: 3, takes: 12, saved_ms: 91_200 },
      star_opened: true,
      wechat_followed: false,
    });
    const views = parsed.flatMap((e) => (e.type === "prompts" ? [e.prompts] : []));
    expect(views.map((v) => [v.whats_new, v.star, v.wechat])).toEqual([
      [undefined, undefined, false],
      [undefined, "long_use", true],
    ]);
    const first = parsed.find((e) => e.type === "prompts") ?? parsed[0];
    expect(first?.type).toBe("prompts");
    expect(first && applyEvent(uiStateSchema.parse(state), first).prompts).toEqual(views[0]);
    const shown = commands.find((c) => c.name === "prompt_shown");
    expect(argSchemas.prompt_shown.parse(shown?.args)).toEqual({
      kind: "star",
      moment: "long_use",
    });
    expect(argSchemas.prompt_shown.parse({ kind: "whats_new", silent: true })).toEqual({
      kind: "whats_new",
      silent: true,
    });
    expect(argSchemas.prompt_shown.safeParse({ kind: "star" }).success).toBe(false);
    expect(argSchemas.prompt_shown.safeParse({ kind: "wechat", moment: "long_use" }).success).toBe(
      false,
    );
    // docs/dictation.md §15.1: a new install's setup guide, still to open; not written otherwise.
    const guide = parsed.flatMap((e) => (e.type === "settings" ? [e.setup_guide_pending] : []));
    expect(guide.slice(0, 2)).toEqual([undefined, true]);
    const commit = commands.find((c) => c.name === "core_commit");
    expect(argSchemas.core_commit.parse(commit?.args).command).toEqual({
      command: "provider_key_set",
      provider: "groq",
      kind: "llm",
      value: "gsk_example_not_a_real_key",
    });
    // Its settings go the same way as the fields it changes, never as the whole block.
    const patch = { command: "settings_patch_engines", patch: { llm_provider: "groq" } };
    expect(argSchemas.core_commit.parse({ command: patch }).command).toEqual(patch);
    const whole = { command: "settings_set_engines", engines: defaultEngineSettings() };
    expect(argSchemas.core_commit.safeParse({ command: whole }).success).toBe(false);
  });

  it("regression: section 19 voice edit fields survive parsing: the edit hotkey and the take kind and the edit record and the four failure codes and the edit registration and the edge purpose", () => {
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    // `edit_hotkey` is always serialised: the chord, and `null` once switched off. (The third
    // settings event is the home take's sample of docs/dictation.md §36, with nothing set up.)
    const editHotkeys = parsed.flatMap((e) => (e.type === "settings" ? [e.edit_hotkey] : []));
    expect(editHotkeys).toEqual(["Ctrl+Alt+E", null, "Ctrl+Alt+E"]);
    const rawSettings = events.filter(
      (raw) => uiEventSchema.safeParse(raw).data?.type === "settings",
    );
    for (const raw of rawSettings)
      expect(Object.hasOwn(z.record(z.string(), z.unknown()).parse(raw), "edit_hotkey")).toBe(true);
    // `kind` rides on every dictation event (never defaulted) and names every kind (the home take
    // of docs/dictation.md §36 joined dictation and edit, the translation and the question of §39
    // after it).
    const kinds = parsed.flatMap((e) => (e.type === "dictation" ? [e.kind] : []));
    expect(new Set(kinds)).toEqual(
      new Set(["dictation", "edit", "home", "translate", "ask", "translate_selection"]),
    );
    const rawDictation = events.filter(
      (raw) => uiEventSchema.safeParse(raw).data?.type === "dictation",
    );
    for (const raw of rawDictation)
      expect(Object.hasOwn(z.record(z.string(), z.unknown()).parse(raw), "kind")).toBe(true);
    const edits = parsed.flatMap((e) =>
      e.type === "dictation" && e.kind === "edit" ? [e.phase] : [],
    );
    expect(edits.map((p) => p.phase)).toEqual([
      "listening",
      "processing",
      "done",
      "failed",
      "failed",
      "failed",
      "failed",
      "failed",
    ]);
    expect(edits.flatMap((p) => (p.phase === "failed" ? [p.code] : []))).toEqual([
      "no_selection",
      "selection_too_long",
      "selection",
      "edit_unavailable",
      "edit_in_terminal",
    ]);
    // History: an edit row carries the instruction and the original; the other rows are dictations.
    const rows = parsed.flatMap((e) => (e.type === "history" ? e.recent : []));
    const edit = rows.find((r) => r.kind === "edit");
    expect(edit?.edit).toEqual({
      instruction: "改得更正式",
      selection: "大家好，会议改到周四十点哈",
    });
    // An edit names the app it ran in, never a scene (§19 with §18.6).
    expect([edit?.app, edit?.scene]).toEqual([{ id: "slack", name: "Slack" }, undefined]);
    expect(rows.filter((r) => r.kind === "dictation").every((r) => r.edit === undefined)).toBe(
      true,
    );
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.dictation.kind).toBe("dictation");
    expect(parsedState.hotkey.edit_registered).toBe("Ctrl+Alt+E");
    expect(parsedState.history_recent.map((r) => r.kind)).toEqual([
      "dictation",
      "dictation",
      "edit",
      "dictation",
    ]);
    const hotkeys = parsed.flatMap((e) => (e.type === "hotkey" && e.capturing !== true ? [e] : []));
    expect(hotkeys.map((h) => h.edit_registered ?? h.edit_error)).toEqual([
      "Ctrl+Alt+E",
      "Ctrl+Alt+E 注册失败：already registered",
      undefined,
    ]);
    // Commands: the edit chord and the edit key's edge.
    const setEdit = commands.find((c) => c.name === "settings_set_edit_hotkey");
    expect(argSchemas.settings_set_edit_hotkey.parse(setEdit?.args)).toEqual({
      hotkey: "Ctrl+Alt+Shift+E",
    });
    const edge = commands.find((c) => c.name === "hotkey_edge");
    expect(argSchemas.hotkey_edge.parse(edge?.args).purpose).toBe("edit");
    // Mutations of the new fields are refused.
    const editRaw = events.find(
      (raw) =>
        uiEventSchema.safeParse(raw).data?.type === "dictation" &&
        JSON.stringify(raw).includes('"kind":"edit"'),
    );
    expect(uiEventSchema.safeParse(mutate(editRaw, ["kind"], "rewrite")).success).toBe(false);
    expect(uiEventSchema.safeParse(mutate(rawSettings[0], ["edit_hotkey"], 5)).success).toBe(false);
    const historyRaw = events.find((raw) => JSON.stringify(raw).includes('"kind":"edit","edit"'));
    expect(historyRaw).toBeDefined();
    expect(
      uiEventSchema.safeParse(mutate(historyRaw, ["recent", "2", "edit", "instruction"], undefined))
        .success,
    ).toBe(false);
    expect(argSchemas.hotkey_edge.safeParse({ pressed: true, purpose: "rewrite" }).success).toBe(
      false,
    );
  });

  it("regression: section 36 the home take survives parsing: its chord and Home Assistant settings, the token's presence and the name sync, 测试连接's answers, the take's phases and its commands", () => {
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.hotkey.home_registered).toBe("Ctrl+Alt+H");
    expect(parsedState.hotkey.capabilities?.home_toggle_command).toBe(
      "voltip-desktop --home-toggle",
    );
    // The token's presence and the names of the last sync, never the token.
    expect(parsedState.home).toEqual({
      token_saved: true,
      names_count: 42,
      synced_at_ms: 1_758_700_600_000,
      error: "unreachable",
    });
    for (const fixture of [state, ...events])
      expect(JSON.stringify(fixture)).not.toContain("example-home-assistant-token");
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    // Settings: the chord only while one is set, the Home Assistant `{}` while none is set up.
    const settings = parsed.flatMap((e) => (e.type === "settings" ? [e] : []));
    expect(settings.map((s) => [s.home_hotkey, s.home])).toEqual([
      ["Ctrl+Alt+H", { url: "http://192.168.1.20:8123", pipeline: "01jdg7xw5q2m9v4k8t3r6n1c0z" }],
      ["Ctrl+Alt+H", { url: "http://192.168.1.20:8123", pipeline: "01jdg7xw5q2m9v4k8t3r6n1c0z" }],
      [undefined, {}],
    ]);
    const hotkeys = parsed.flatMap((e) => (e.type === "hotkey" && e.capturing !== true ? [e] : []));
    expect(hotkeys.map((h) => h.home_registered ?? h.home_error)).toEqual([
      "Ctrl+Alt+H",
      "Ctrl+Alt+H 与另一个快捷键相同，未生效",
      expect.stringContaining("voltip-desktop --home-toggle"),
    ]);
    // `home`: the sync's names and when, and every kind of failure; folded into the state.
    const homes = parsed.flatMap((e) => (e.type === "home" ? [e] : []));
    expect(homes.flatMap((h) => (h.error === undefined ? [] : [h.error]))).toEqual([
      ...HOME_FAILURES,
    ]);
    const synced = homes[0];
    expect(synced).toMatchObject({ token_saved: true, names_count: 42 });
    const folded = synced === undefined ? parsedState : applyEvent(parsedState, synced);
    expect(folded.home).toEqual({
      token_saved: true,
      names_count: 42,
      synced_at_ms: 1_758_700_600_000,
    });
    // `home_probe`: the version and the time, or every reason, with what the client saw; not
    // folded into the state.
    const probes = parsed.flatMap((e) => (e.type === "home_probe" ? [e] : []));
    expect(probes.filter((p) => p.result === "ok").map((p) => [p.version, p.latency_ms])).toEqual([
      ["2026.11.3", 86],
      [undefined, 40],
    ]);
    expect(new Set(probes.flatMap((p) => (p.reason === undefined ? [] : [p.reason])))).toEqual(
      new Set(HOME_PROBE_FAILURES),
    );
    expect(probes.find((p) => p.detail !== undefined)).toMatchObject({
      reason: "auth",
      detail: "auth_invalid",
    });
    const probe = probes[0];
    expect(probe === undefined ? undefined : applyEvent(parsedState, probe)).toBe(parsedState);
    // The take: listening, commanding, every kind of answer, and the two failures.
    const takes = parsed.flatMap((e) => (e.type === "dictation" && e.kind === "home" ? [e] : []));
    expect(takes.map((e) => e.phase.phase)).toEqual([
      "listening",
      "processing",
      "answered",
      "answered",
      "answered",
      "answered",
      "answered",
      "answered",
      "failed",
      "failed",
    ]);
    const commanding = takes[1]?.phase;
    expect(commanding?.phase === "processing" && commanding.stage).toBe("commanding");
    const answers = takes.flatMap((e) => (e.phase.phase === "answered" ? [e.phase] : []));
    expect(answers.map((a) => a.answer.kind)).toEqual([
      { type: "action_done" },
      { type: "query_answer" },
      { type: "error", code: "no_valid_targets" },
      { type: "action_done" },
      { type: "query_answer" },
      { type: "unknown" },
    ]);
    const first = answers[0];
    expect([first?.text, first?.raw_text, first?.timing?.home_ms]).toEqual([
      "打开客厅灯",
      "打开客厅等",
      420,
    ]);
    expect(first?.answer.success.map((t) => t.name)).toEqual(["客厅", "吸顶灯", "灯带"]);
    // Absent parts read as empty, and `continue_conversation` as false.
    expect(answers.map((a) => [a.answer.failed.length, a.answer.continue_conversation])).toEqual([
      [0, false],
      [0, false],
      [0, false],
      [2, false],
      [0, true],
      [0, false],
    ]);
    expect(answers.at(-1)?.answer.speech).toBeUndefined();
    expect(
      takes.flatMap((e) => (e.phase.phase === "failed" ? [[e.phase.code, e.phase.message]] : [])),
    ).toEqual([
      ["home_unavailable", "home: 没有设置 Home Assistant"],
      ["home", "home: 连不上 Home Assistant：connection refused"],
    ]);
    // Commands: the chord, the settings with a token, 测试连接 with all three keys, the sync.
    const args = (name: string) => commands.find((c) => c.name === name)?.args;
    expect(argSchemas.settings_set_home_hotkey.parse(args("settings_set_home_hotkey"))).toEqual({
      hotkey: "Ctrl+Alt+H",
    });
    expect(argSchemas.settings_set_home.parse(args("settings_set_home"))).toEqual({
      url: "http://192.168.1.20:8123",
      pipeline: "01jdg7xw5q2m9v4k8t3r6n1c0z",
      token: "example-home-assistant-token",
    });
    expect(argSchemas.home_probe.parse(args("home_probe"))).toEqual({
      url: "http://192.168.1.20:8123",
      token: null,
      pipeline: null,
    });
    expect(args("home_sync_names")).toBeNull();
    // Mutations are refused; a payload from before the home take reads as nothing set up.
    const answeredRaw = events.find((raw) => JSON.stringify(raw).includes('"answered"'));
    expect(
      uiEventSchema.safeParse(mutate(answeredRaw, ["phase", "answer", "kind", "type"], "maybe"))
        .success,
    ).toBe(false);
    expect(uiEventSchema.safeParse(mutate(answeredRaw, ["phase", "text"], undefined)).success).toBe(
      false,
    );
    const homeRaw = events.find((raw) => uiEventSchema.safeParse(raw).data?.type === "home");
    expect(uiEventSchema.safeParse(mutate(homeRaw, ["error"], "offline")).success).toBe(false);
    const probeRaw = events.find((raw) => uiEventSchema.safeParse(raw).data?.type === "home_probe");
    expect(uiEventSchema.safeParse(mutate(probeRaw, ["result"], "maybe")).success).toBe(false);
    expect(argSchemas.home_probe.safeParse({ url: "http://192.168.1.20:8123" }).success).toBe(
      false,
    );
    const older = mutate(mutate(state, ["home"], undefined), ["settings", "home"], undefined);
    const before = uiStateSchema.parse(mutate(older, ["settings", "home_hotkey"], undefined));
    expect([before.home, before.settings.home, before.settings.home_hotkey]).toEqual([
      { token_saved: false, names_count: 0 },
      {},
      undefined,
    ]);
    const capabilities = uiStateSchema.parse(
      mutate(state, ["hotkey", "capabilities", "home_toggle_command"], undefined),
    ).hotkey.capabilities;
    expect(capabilities?.home_toggle_command).toBe("");
  });

  it("regression: the scenes events, the take context, the history app and scene and the context switches survive parsing from the Rust fixtures", () => {
    const parsedState = uiStateSchema.parse(state);
    expect(parsedState.scenes.map((s) => s.name)).toEqual(["代码评审", "聊天", "legal"]);
    const [review, chat, legal] = parsedState.scenes;
    // docs/dictation.md §18.10: a built-in scene carries its category and may list no application.
    expect(legal?.builtin).toBe("legal");
    expect(legal?.match).toEqual({ apps: [], title_contains: [] });
    expect(legal?.overrides.refine_preset).toBe("proofread");
    expect(review?.builtin).toBeUndefined();
    expect(review?.match).toEqual({
      apps: ["chrome", "code"],
      title_contains: ["Pull request"],
    });
    expect(review?.overrides).toEqual({
      dictionary_ids: ["00000000-0000-0000-0000-000000000000"],
      refine_enabled: true,
      refine_preset: "formal",
      output_mode: "streaming_final",
      language: "en",
      chinese_script: "as_is",
      prompt: "这是代码评审意见：保留代码标识符原样。",
      output_language: "en",
    });
    // Unset overrides are absent on the wire (the core skips them), not `null`.
    expect(chat?.overrides).toEqual({ refine_preset: "punctuation" });
    expect(chat?.enabled).toBe(false);
    expect(parsedState.settings.context_sharing).toEqual({
      app_name: false,
      window_title: true,
    });
    expect(parsedState.dictation.context).toEqual({
      app: { id: "code", name: "Code" },
      scene: { id: review?.id, name: "代码评审" },
    });
    expect(parsedState.history_recent[0]?.app).toEqual({
      id: "code",
      name: "Code",
    });
    expect(parsedState.history_recent[0]?.scene?.name).toBe("代码评审");
    expect(parsedState.history_recent[1]?.app).toBeUndefined();
    const parsed = events.flatMap((raw) => {
      const r = uiEventSchema.safeParse(raw);
      return r.success ? [r.data] : [];
    });
    const lists = parsed.flatMap((e) => (e.type === "scenes" ? [e.scenes] : []));
    expect(lists.map((l) => l.length)).toEqual([3, 0]);
    const builtinRefs = parsed.flatMap((e) =>
      e.type === "history"
        ? e.recent.flatMap((h) => (h.scene?.builtin === undefined ? [] : [h.scene]))
        : [],
    );
    expect(builtinRefs).toContainEqual({
      id: legal?.id,
      name: "legal",
      builtin: "legal",
    });
    const contexts = parsed.flatMap((e) =>
      e.type === "dictation" && e.context !== undefined ? [e.context] : [],
    );
    expect(contexts.map((c) => c.scene?.name ?? `(${c.app.id})`)).toEqual([
      "代码评审",
      "(winword)",
      "(slack)",
    ]);
    // The command samples parse with the draft schema and carry every override key.
    const add = commands.find((c) => c.name === "scenes_add");
    const overrideKeys = Object.keys(argSchemas.scenes_add.parse(add?.args).scene.overrides);
    overrideKeys.sort();
    expect(overrideKeys).toEqual([
      "chinese_script",
      "dictionary_ids",
      "language",
      "output_language",
      "output_mode",
      "prompt",
      "refine_enabled",
      "refine_preset",
    ]);
    const sharing = commands.find((c) => c.name === "settings_set_context_sharing");
    expect(argSchemas.settings_set_context_sharing.parse(sharing?.args)).toEqual({
      appName: true,
      windowTitle: false,
    });
    // Mutations of the new fields are refused.
    const scenesRaw = events.find((raw) => uiEventSchema.safeParse(raw).data?.type === "scenes");
    expect(
      uiEventSchema.safeParse(
        mutate(scenesRaw, ["scenes", "0", "overrides", "refine_preset"], "casual"),
      ).success,
    ).toBe(false);
    expect(
      uiEventSchema.safeParse(mutate(scenesRaw, ["scenes", "0", "match", "apps"], "chrome"))
        .success,
    ).toBe(false);
    const contextRaw = events.find((raw) => JSON.stringify(raw).includes('"context":{"app"'));
    expect(uiEventSchema.safeParse(mutate(contextRaw, ["context", "app"], undefined)).success).toBe(
      false,
    );
  });

  it("regression: the TypeScript provider catalogue matches the Rust one card for card", () => {
    const fixture = uiStateSchema.parse(loadFixture("state.json"));
    // The sample build compiles the built-in service in, so every provider is listed. The built-in
    // card's presets are the build's own model, not catalogue data, so they are left out.
    const services = (id: string, service?: { presets: string[]; default_base_url?: string }) =>
      service === undefined
        ? undefined
        : {
            presets: id === "builtin" ? [] : service.presets,
            base: service.default_base_url ?? "",
          };
    const fromRust = fixture.engines.providers.map((c) => ({
      id: c.id,
      key: c.key,
      onDevice: c.on_device,
      console: c.console,
      quota: c.quota === true,
      asr: services(c.id, c.asr),
      llm: services(c.id, c.llm),
    }));
    const preset = (p?: { baseUrl: string; models: readonly string[] }) =>
      p === undefined ? undefined : { presets: [...p.models], base: p.baseUrl };
    const fromTs = PROVIDER_CATALOGUE.map((p) => ({
      id: p.id,
      key: p.key,
      onDevice: p.onDevice,
      console: p.console,
      quota: p.quota === true,
      asr: preset(p.asr),
      llm: preset(p.llm),
    }));
    expect(fromRust).toEqual(fromTs);
  });

  it("regression: the preview's resolution reproduces the core's engine status from the same inputs", () => {
    // The inputs `contract.rs` resolved `state.engines` from: the sample settings, a Groq key, the
    // built-in service with both keys, the default local model installed, the live preview ready.
    const fixture = uiStateSchema.parse(loadFixture("state.json"));
    const local = fixture.models.find((m) => m.id === "qwen3-asr-0.6b");
    expect(local).toBeDefined();
    const input: EngineResolveInput = {
      settings: fixture.settings.engines,
      userKeys: new Set(["provider-key.groq"]),
      builtIn: {
        // contract.rs's `BUILT` previews (`asr_live_preview`): the fixture's source is `cloud`.
        asr: { model: "Qwen/Qwen3-ASR-1.7B", key: true, preview: true },
        llm: { model: "qwen/qwen3.8-27b", key: true },
      },
      local: { id: "qwen3-asr-0.6b", name: local?.name ?? "", installed: true },
      localPreviewReady: true,
      // docs/dictation.md §3.14: the recognition chain's models of this device resolve against it.
      library: fixture.models,
      // docs/dictation.md §3.3: the list Groq gave for its saved key (contract.rs's sample).
      listed: {
        "groq:llm": {
          url: "https://api.groq.com/openai/v1",
          models: ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"],
        },
      },
    };
    const resolved = resolveEngineStatus(input);
    // docs/dictation.md §3.5, §3.14: the core's ledger says when and why a model that ran out or
    // failed is tried again; the preview keeps none. Everything else about the fallback models is
    // resolved the same way.
    const sample = fixture.engines.asr_fallback;
    expect([sample?.selected_retry_at_ms ?? 0, sample?.selected_retry_reason]).toEqual([
      expect.any(Number),
      "quota",
    ]);
    expect(sample?.models.map((m) => m.retry_reason)).toEqual([
      "outage",
      undefined,
      undefined,
      undefined,
    ]);
    const {
      selected_retry_at_ms: _retry,
      selected_retry_reason: _why,
      ...asrFallback
    } = sample ?? { enabled: false, in_use: false, models: [] };
    const withoutLedger = {
      ...asrFallback,
      models: asrFallback.models.map(({ retry_at_ms: _at, retry_reason: _reason, ...m }) => m),
    };
    // §30.6: the glossary goes where the model standing in sends it, which the ledger picks: here
    // the local model, the custom one being out after its outage. Without one the preview reports
    // the selected model's (the built-in service's prompt).
    expect(fixture.engines.glossary).toBe("not_supported");
    // §3.5, §11.10: while a model stands in for the built-in service (the ledger picks it; here
    // this device's model), the streaming modes run whole and the built-in service does not
    // preview: the installed streaming model shows its words. Changed on purpose 2026-11-24 (the
    // user's decision 「候补模型顶替时可以修改为整段识别」): the built-in service's preview went on
    // through the chain, and the pill named the model standing in. Without a ledger the built-in
    // service previews and is named.
    const live = (st: EngineStatus) => [
      st.live_ready,
      st.live_source,
      st.preview_source,
      st.preview_provider,
      st.effective_output_mode,
    ];
    expect(live(fixture.engines)).toEqual([false, "local", "local", undefined, "whole_take"]);
    expect(resolved).toEqual({
      ...fixture.engines,
      asr_fallback: withoutLedger,
      glossary: "prompt",
      live_ready: true,
      live_source: "cloud",
      preview_source: "cloud",
      preview_provider: "builtin",
    });
    // With the built-in service's quota marked used up, the preview resolves the same live fields
    // as the core: which fallback model stands in does not change them.
    const standingIn = resolveEngineStatus({
      ...input,
      quotaOut: { asr: sample?.selected_retry_at_ms ?? 0 },
    });
    expect(live(standingIn)).toEqual(live(fixture.engines));
    expect(resolved.asr_fallback?.models.map((m) => m.skip ?? m.issue ?? "ready")).toEqual([
      "ready",
      "same_as_selected",
      "ready",
      "model_not_installed",
    ]);
    expect(resolved.llm_fallback?.models.map((m) => m.issue)).toEqual(["key_missing"]);
  });

  it("events.json entries are rejected once mutated", () => {
    const retagged = events.map(
      (raw) => uiEventSchema.safeParse(mutate(raw, ["type"], "bogus")).success,
    );
    expect(retagged).toEqual(events.map(() => false));
    const devices = events.find((e) => uiEventSchema.safeParse(e).data?.type === "devices");
    expect(uiEventSchema.safeParse(mutate(devices, ["devices"], "not-a-list")).success).toBe(false);
    const message = events.find((e) => uiEventSchema.safeParse(e).data?.type === "message");
    expect(uiEventSchema.safeParse(mutate(message, ["body"], undefined)).success).toBe(false);
    const identity = events.find((e) => uiEventSchema.safeParse(e).data?.type === "identity");
    expect(uiEventSchema.safeParse(mutate(identity, ["platform"], "amiga")).success).toBe(false);
  });

  it("commands.json names exactly the mutation commands the UI can dispatch", () => {
    const names = commands.map((c) => c.name);
    expect(new Set(names)).toEqual(new Set(MUTATION_COMMANDS));
    expect(names).toHaveLength(MUTATION_COMMANDS.length);
  });

  it("TauriBackend sends each command with the name and args the Rust side parses", async () => {
    const recorded: {
      command: string;
      args: Record<string, unknown> | undefined;
    }[] = [];
    const backend = new TauriBackend({
      invoke: (command, args) => {
        recorded.push({ command, args });
        return Promise.resolve(command === "core_state" ? state : null);
      },
      listen: () => Promise.resolve(() => undefined),
    });
    for (const entry of commands) await replay(backend, entry.name, entry.args);
    expect(recorded).toStrictEqual(
      commands.map((entry) => ({
        command: entry.name,
        args: entry.args ?? undefined,
      })),
    );
    // core_state is the one non-mutation command: the fixture state is what it returns.
    const viaBackend = await backend.getState();
    expect(viaBackend).toEqual(uiStateSchema.parse(state));
    expect(recorded.at(-1)).toStrictEqual({
      command: "core_state",
      args: undefined,
    });
  });
});

describe("per-model Chat settings", () => {
  it("regression: preserves personal output and thinking options while validating the wire values", () => {
    const option = {
      base_url: "https://api.deepseek.com",
      model: "deepseek-flash",
      max_tokens: 8192,
      thinking: "off",
    };
    const parse = (row: unknown) =>
      engineSettingsSchema.parse({ providers: { deepseek: { chat_options: [row] } } });
    expect(parse(option).providers?.deepseek?.chat_options).toEqual([option]);
    for (const max_tokens of [0, 255, 1.5, 65537])
      expect(() => parse({ ...option, max_tokens })).toThrow(/max_tokens/);
    expect(() => parse({ ...option, thinking: "unavailable" })).toThrow(/thinking/);
  });
});

describe("history queries (docs/dictation.md section 4.4)", () => {
  it("the answers the Rust side writes parse with the schemas", () => {
    const fixture = z.record(z.string(), z.unknown()).parse(loadFixture("history-queries.json"));
    const page = historyPageSchema.parse(fixture.page);
    expect([page.entries.length, page.matching, page.total]).toEqual([1, 12, 312]);
    expect(historyEntrySchema.parse(fixture.entry).id).toBe(page.entries[0]?.id);
    const catalog = dictionaryCatalogSchema.strict().parse(fixture.catalog);
    expect(historyEntrySchema.parse(fixture.profiled).dictionary_id).toBe(catalog.target.id);
    expect(catalog.recording).toEqual({ session: 42, id: catalog.profiles[0]?.id });
    expect(catalog.profiles[1]?.name).toBe("Studio");
    expect(catalog.additional_ids).toEqual([catalog.profiles[0]?.id]);
    const edits = entryEditsSchema.strict().parse(fixture.edits);
    expect(edits.revision).toBeTruthy();
    expect(edits.saved).toMatchObject({ source: "result", text: "Meeting in A3" });
    expect(edits.draft).toMatchObject({ source: "processed", text: "Meeting in A31" });
    expect(entryEditsSchema.strict().parse(fixture.empty_edits)).toEqual({
      revision: null,
      saved: null,
      draft: null,
    });
    expect(fixture.entry).not.toHaveProperty("draft");
    // docs/dictation.md §21.7: a translated take names its language, and teaches nothing.
    const translated = historyEntrySchema.parse(fixture.translated);
    expect(translated.output_language).toBe("en");
    expect(takePolishPairs(translated, [], [])).toEqual([]);
    expect(takePolishPairs({ ...translated, output_language: undefined }, [], [])).not.toEqual([]);
    expect(historyEntrySchema.nullable().parse(fixture.missing)).toBeNull();
    // docs/dictation.md §18.12: an icon per application that has one, as an address for an <img>.
    const icons = appIconsSchema.parse(fixture.app_icons);
    expect(Object.keys(icons)).toEqual(["code", "org.mozilla.firefox", "slack"]);
    // The system has not answered for the third one yet.
    expect(icons["slack"]).toBeNull();
    const stats = historyStatsSchema.parse(fixture.stats);
    expect(stats.buckets.map((b) => b.count)).toEqual([0, 2]);
    expect(stats.total).toEqual({
      count: 6,
      raw_chars: 348,
      corrected_chars: 42,
      spoken_ms: 66_000,
      latency_ms: 7386,
    });
    const hits = historyHitsSchema.parse(fixture.hits);
    expect(Object.values(hits.dictionary)).toEqual([3]);
    expect(Object.values(hits.rules)).toEqual([1]);
    // A bucket without a field, or a negative count, is refused rather than drawn.
    expect(historyStatsBucketSchema.safeParse({ count: -1 }).success).toBe(false);
  });

  it("TauriBackend sends the four queries with the arguments the shell's commands take", async () => {
    const fixture = z.record(z.string(), z.unknown()).parse(loadFixture("history-queries.json"));
    const answers: Record<string, unknown> = {
      history_query: fixture.page,
      history_entry: fixture.missing,
      history_stats: fixture.stats,
      history_hits: fixture.hits,
    };
    const calls: { command: string; args: unknown }[] = [];
    const backend = new TauriBackend({
      invoke: (command, args) => {
        calls.push({ command, args });
        return Promise.resolve(answers[command]);
      },
      listen: () => Promise.resolve(() => undefined),
    });
    expect(
      (
        await backend.historyQuery({
          sinceMs: 5,
          failed: true,
          kind: "translate",
          query: "会议",
          limit: 100,
        })
      ).total,
    ).toBe(312);
    expect(await backend.historyEntry("9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d")).toBeNull();
    expect((await backend.historyStats([1, 2, 3])).buckets).toHaveLength(2);
    expect((await backend.historyHits()).rules).toEqual(hits(fixture.hits).rules);
    expect(calls).toStrictEqual([
      {
        command: "history_query",
        args: { sinceMs: 5, failed: true, kind: "translate", query: "会议", limit: 100 },
      },
      {
        command: "history_entry",
        args: { id: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" },
      },
      { command: "history_stats", args: { boundaries: [1, 2, 3] } },
      { command: "history_hits", args: undefined },
    ]);
    function hits(raw: unknown) {
      return historyHitsSchema.parse(raw);
    }
  });

  it("a phone's copy of a computer: the answers parse and the commands name the computer (section 20.8)", async () => {
    const fixture = z.record(z.string(), z.unknown()).parse(loadFixture("history-queries.json"));
    const entry = mirrorEntrySchema.parse(fixture.mirror_entry);
    expect(entry.shortened).toBe(true);
    expect(entry.entry.origin).toEqual({
      device: "Pixel 8",
      kind: "standalone",
    });
    expect(mirrorEntrySchema.nullable().parse(fixture.mirror_missing)).toBeNull();
    const profile = mirrorProfileSchema.parse(fixture.mirror_profile);
    expect([profile.theme, profile.locale, profile.local_model]).toEqual([
      "dark",
      "system",
      "qwen3-asr-0.6b",
    ]);
    expect(profile.presets.length).toBeGreaterThan(0);
    const calls: { command: string; args: unknown }[] = [];
    const answers: Record<string, unknown> = {
      mirror_history_query: fixture.page,
      mirror_history_entry: fixture.mirror_entry,
      mirror_profile: fixture.mirror_profile,
    };
    const backend = new TauriBackend({
      invoke: (command, args) => {
        calls.push({ command, args });
        return Promise.resolve(answers[command]);
      },
      listen: () => Promise.resolve(() => undefined),
    });
    const desktop = "ab".repeat(32);
    expect((await backend.mirrorHistoryQuery(desktop, { query: "会议", limit: 50 })).total).toBe(
      312,
    );
    expect((await backend.mirrorHistoryEntry(desktop, entry.entry.id))?.shortened).toBe(true);
    expect((await backend.mirrorProfile(desktop))?.theme).toBe("dark");
    expect(calls).toStrictEqual([
      {
        command: "mirror_history_query",
        args: { desktop, query: "会议", limit: 50 },
      },
      {
        command: "mirror_history_entry",
        args: { desktop, id: entry.entry.id },
      },
      { command: "mirror_profile", args: { desktop } },
    ]);
  });

  it("learning suggestions (section 16.10): every answer the shells return parses", () => {
    const fixture = z
      .record(z.string(), z.unknown())
      .parse(loadFixture("vocabulary-suggestions.json"));
    const ready = suggestionsAnswerSchema.parse(fixture.ready);
    if (ready.status !== "ready") throw new Error("ready");
    expect([
      ready.scanned,
      ready.refined,
      ready.skipped,
      ready.total,
      ready.repeated,
      ready.edited,
    ]).toEqual([2000, 1480, 3, 41, 10, 2]);
    expect(
      ready.pairs.map((p) => [p.heard, p.polished, p.count, p.from_edits, p.from_follow]),
    ).toEqual([
      ["维他命", "Voltip", 12, 0, 0],
      ["提成", "集成", 3, 0, 0],
      // docs/dictation.md §35: corrected by the user once.
      ["Quinn for", "Qwen 4", 1, 1, 0],
      // §35.10: read once by 自动跟踪输入框里的修改.
      ["千问四", "Qwen 4", 1, 0, 1],
    ]);
    expect(ready.pairs[0]?.examples).toHaveLength(2);
    expect(suggestionsAnswerSchema.parse(fixture.history_off)).toEqual({ status: "history_off" });
    expect(suggestionsAnswerSchema.parse(fixture.nothing)).toMatchObject({
      status: "ready",
      pairs: [],
    });
    const accepted = acceptOutcomeSchema.parse(fixture.accepted);
    expect(accepted.kind === "accepted" && accepted.undo.previous_heard_as).toEqual(["沃提普"]);
    const refused = z.array(acceptOutcomeSchema).parse(fixture.refused);
    expect(refused.map((r) => (r.kind === "refused" ? r.refusal.kind : r.kind))).toEqual([
      "rule",
      "entry",
      "entry",
      "entry",
      "entry",
      "entry",
      "full",
      "failed",
    ]);
    expect(
      refused.flatMap((r) =>
        r.kind === "refused" && r.refusal.kind === "entry" ? [r.refusal.clash] : [],
      ),
    ).toEqual(["heard_is_term", "heard_taken", "term_taken", "disabled", "too_many"]);
    expect(
      z
        .array(undoOutcomeSchema)
        .parse(fixture.undo)
        .map((u) => u.kind),
    ).toEqual(["undone", "expired", "gone", "changed", "failed"]);
    expect(
      z
        .array(ruleWarningSchema)
        .parse(fixture.rule_warnings)
        .map((w) => w.kind),
    ).toEqual(["duplicate", "inverse", "undoes_entry"]);
    const batch = batchAcceptOutcomeSchema.parse(fixture.batch_accepted);
    expect(batch.items.map((i) => (i.kind === "accepted" ? [i.term, i.created] : i.kind))).toEqual([
      ["飞书", true],
      ["飞书", false],
      "refused",
    ]);
    expect(batch.undo).toMatch(/^[0-9a-f-]{36}$/);
    expect(batchAcceptOutcomeSchema.parse(fixture.batch_refused).undo).toBeNull();
    expect(
      z
        .array(batchIgnoreOutcomeSchema)
        .parse(fixture.batch_ignored)
        .map((o) => o.kind),
    ).toEqual(["ignored", "failed"]);
    expect(
      z
        .array(batchUndoOutcomeSchema)
        .parse(fixture.batch_undo)
        .map((u) => (u.kind === "gone" || u.kind === "changed" ? `${u.kind}:${u.term}` : u.kind)),
    ).toEqual(["undone", "expired", "gone:飞书", "changed:Voltip", "failed"]);
  });

  it("vocabulary_backtest (section 16.9): the drafts and answers parse and TauriBackend sends the shell's arguments", async () => {
    const fixture = z
      .record(z.string(), z.unknown())
      .parse(loadFixture("vocabulary-backtest.json"));
    const dictionary = backtestDraftSchema.parse(fixture.dictionary_draft);
    const merge = backtestDraftSchema.parse(fixture.merge_draft);
    const rule = backtestDraftSchema.parse(fixture.rule_draft);
    expect(dictionary).toEqual({
      kind: "dictionary",
      id: null,
      entry: { term: "Voltip", heard_as: ["维他命"], enabled: true },
    });
    expect(merge.kind === "dictionary" && merge.id).toBe("3b241101-e2bb-4255-8caf-4136c566a962");
    expect(rule.kind === "rule" && rule.rule.pattern).toBe("非书");
    const answer = vocabularyBacktestSchema.parse(fixture.answer);
    expect([answer.scanned, answer.matched, answer.kept]).toEqual([499, 3, 1]);
    expect(answer.examples.map((e) => e.kept)).toEqual([true, false]);
    expect(vocabularyBacktestSchema.parse(fixture.nothing).examples).toEqual([]);
    expect(
      vocabularyBacktestSchema.safeParse({ ...answer, examples: [{ before: "x" }] }).success,
    ).toBe(false);
    expect(backtestDraftSchema.safeParse({ kind: "scene", id: null }).success).toBe(false);
    const calls: { command: string; args: unknown }[] = [];
    const backend = new TauriBackend({
      invoke: (command, args) => {
        calls.push({ command, args });
        return Promise.resolve(command === "vocabulary_backtest" ? fixture.answer : null);
      },
      listen: () => Promise.resolve(() => undefined),
    });
    expect(await backend.vocabularyBacktest({ draft: dictionary })).toEqual(answer);
    await backend.vocabularyBacktest({
      draft: rule,
      historyId: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      limit: 200,
    });
    expect(calls).toStrictEqual([
      { command: "vocabulary_backtest", args: { draft: dictionary, historyId: null, limit: null } },
      {
        command: "vocabulary_backtest",
        args: { draft: rule, historyId: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", limit: 200 },
      },
    ]);
    const broken = new TauriBackend({
      invoke: () => Promise.resolve({ scanned: -1 }),
      listen: () => Promise.resolve(() => undefined),
    });
    await expect(broken.vocabularyBacktest({ draft: dictionary })).rejects.toThrow(
      /invalid|expected/i,
    );
  });

  it("the built-in scenes' names in every dictionary are the ones the core's search finds", () => {
    const rows = z
      .array(
        z.object({
          id: builtinSceneSchema,
          names: z.record(z.enum(LOCALES), z.string().min(1)),
        }),
      )
      .parse(loadFixture("scenes-builtin.json"));
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      for (const locale of LOCALES) {
        expect(translate(locale, `builtinScenes.${row.id}.name`)).toBe(row.names[locale]);
      }
    }
  });
});
