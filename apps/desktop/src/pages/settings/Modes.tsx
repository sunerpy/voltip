import {
  DEFAULT_EDIT_HOTKEY,
  MAX_TRANSLATE_TARGETS,
  type MessageKey,
  type SetModeKeysArgs,
  type SoloCombo,
  addableTargets,
  aiServiceMissing,
  modeKeysOf,
  moveEntry,
  outputLanguageShortName,
  soloKeyLabel,
  withoutTarget,
} from "@voltip/shared";
import {
  Button,
  IconButton,
  Keycaps,
  LampText,
  Select,
  SettingsRows,
  SettingsSection,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type Shortcut, ShortcutRow } from "./Hotkey";

/** 翻译与 AI 助手 (docs/dictation.md §39.2 to §39.5): for a translation and the assistant, the second
 *  key that turns a recording of the lone key into it and a shortcut that starts it; the languages
 *  translated into; the same two keys for the translation of the selected text (§39.11), for which
 *  nothing is said; the shortcut of a voice edit (§19), which only changes the selected text and is
 *  there for whoever wants a key of that alone; and the keys recommended for this computer. The core
 *  checks the keys, and the list with the language in use, as a whole. */
export function ModesSection({
  translate,
  translateSelection,
  ask,
  edit,
}: {
  translate: Shortcut;
  translateSelection: Shortcut;
  ask: Shortcut;
  edit: Shortcut;
}) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { engines, recommended_keys: recommended } = useUiState();
  return (
    <SettingsSection
      title={t("settings.hotkey.modes.title")}
      description={
        <>
          <span className="block">{t("settings.hotkey.modes.lede")}</span>
          <span className="block">{t("settings.hotkey.modes.ledeSelected")}</span>
        </>
      }
      data-testid="modes">
      {aiServiceMissing(engines) && (
        <p className="text-aux leading-normal text-fg-muted" data-testid="modes-need-ai">
          {t("settings.hotkey.modes.needsAi")}
        </p>
      )}
      <SettingsRows>
        <ComboRow field="translateCombo" anchor="translate_combo" />
        <ModeShortcutRow mode="translate" shortcut={translate} />
        <TargetsRow />
        <ComboRow field="translateSelectionCombo" anchor="translate_selection_combo" />
        <ModeShortcutRow mode="translateSelection" shortcut={translateSelection} />
        <ComboRow field="askCombo" anchor="ask_combo" />
        <ModeShortcutRow mode="ask" shortcut={ask} />
        <EditShortcutRow shortcut={edit} />
        <StatusRow
          label={t("settings.hotkey.modes.recommended")}
          help={t("settings.hotkey.modes.recommendedHelp")}
          anchor="recommended_keys">
          {recommended ? (
            <LampText tone="ok" size="sm">
              {t("settings.hotkey.modes.recommendedInUse")}
            </LampText>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                void backend.invoke("settings_apply_recommended_keys");
              }}>
              {t("settings.hotkey.modes.recommendedApply")}
            </Button>
          )}
        </StatusRow>
      </SettingsRows>
    </SettingsSection>
  );
}

/** The second key of a translation, of the assistant or of the translation of the selected text: the
 *  ones this session's input hook can tell apart (`capabilities.solo_combos`), and why the one chosen
 *  does not work. */
function ComboRow({
  field,
  anchor,
}: {
  field: "translateCombo" | "askCombo" | "translateSelectionCombo";
  anchor: string;
}) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { settings, hotkey: status } = useUiState();
  const keys = modeKeysOf(settings);
  const combo = keys[field];
  const offered = status.capabilities?.solo_combos ?? [];
  // A key the session cannot tell apart stays visible while it is the setting.
  const combos = combo !== null && !offered.includes(combo) ? [...offered, combo] : offered;
  const label = t(`settings.hotkey.modes.${field}`);
  const error = combo === null ? undefined : status.combos_error;
  const note =
    offered.length === 0
      ? t("settings.hotkey.modes.comboUnsupported")
      : settings.solo_key === null
        ? t("settings.hotkey.modes.comboNeedsSolo")
        : undefined;
  const save = (value: SoloCombo | "off") => {
    const next: SetModeKeysArgs = { ...keys, [field]: value === "off" ? null : value };
    void backend.invoke("settings_set_mode_keys", next);
  };
  return (
    <StatusRow
      label={label}
      help={t(`settings.hotkey.modes.${field}Help`)}
      anchor={anchor}
      note={
        error === undefined ? (
          note
        ) : (
          <span role="alert" className="text-danger">
            {error}
          </span>
        )
      }>
      <Select
        size="sm"
        aria-label={label}
        options={[
          { value: "off" as const, label: t("settings.hotkey.modes.comboOff") },
          ...combos.map((value) => ({ value, label: t(`settings.hotkey.modes.combo.${value}`) })),
        ]}
        value={combo ?? "off"}
        disabled={combos.length === 0}
        onChange={save}
      />
    </StatusRow>
  );
}

const SHORTCUT_WORDS = {
  translateSelection: {
    anchor: "translate_selection",
    label: "settings.hotkey.modes.translateSelectionShortcut",
    help: "settings.hotkey.modes.translateSelectionShortcutHelp",
    record: "settings.hotkey.modes.translateSelectionRecordLabel",
    rerecord: "settings.hotkey.modes.translateSelectionRerecordLabel",
    cancel: "settings.hotkey.modes.translateSelectionCancelLabel",
    clear: "settings.hotkey.modes.translateSelectionClearLabel",
  },
  translate: {
    anchor: "translate",
    label: "settings.hotkey.modes.translateShortcut",
    help: "settings.hotkey.modes.translateShortcutHelp",
    record: "settings.hotkey.modes.translateRecordLabel",
    rerecord: "settings.hotkey.modes.translateRerecordLabel",
    cancel: "settings.hotkey.modes.translateCancelLabel",
    clear: "settings.hotkey.modes.translateClearLabel",
  },
  ask: {
    anchor: "ask",
    label: "settings.hotkey.modes.askShortcut",
    help: "settings.hotkey.modes.askShortcutHelp",
    record: "settings.hotkey.modes.askRecordLabel",
    rerecord: "settings.hotkey.modes.askRerecordLabel",
    cancel: "settings.hotkey.modes.askCancelLabel",
    clear: "settings.hotkey.modes.askClearLabel",
  },
} as const satisfies Record<
  string,
  { anchor: string } & Record<
    "label" | "help" | "record" | "rerecord" | "cancel" | "clear",
    MessageKey
  >
>;

/** The shortcut that starts a translation, the assistant or the translation of the selected text by
 *  itself; none by default. */
function ModeShortcutRow({
  mode,
  shortcut,
}: {
  mode: keyof typeof SHORTCUT_WORDS;
  shortcut: Shortcut;
}) {
  const { t } = useI18n();
  const words = SHORTCUT_WORDS[mode];
  const { settings, hotkey, identity } = useUiState();
  const combo = modeKeysOf(settings)[`${mode}Combo`];
  const solo = settings.solo_key;
  const failed =
    solo === null ||
    hotkey.solo_error !== undefined ||
    hotkey.solo_loss !== undefined ||
    hotkey.combos_error !== undefined ||
    (combo !== null &&
      hotkey.capabilities !== undefined &&
      !hotkey.capabilities.solo_combos.includes(combo));
  const watching = !failed && hotkey.solo_registered === solo;
  const caps = solo === null ? [] : [soloKeyLabel(solo, identity?.platform, t)];
  if (combo !== null) caps.push(t(`settings.hotkey.modes.combo.${combo}`));
  const both = combo !== null && shortcut.chord !== null;
  return (
    <ShortcutRow
      shortcut={shortcut}
      anchor={`${words.anchor}_hotkey`}
      testId={`${words.anchor.replaceAll("_", "-")}-hotkey`}
      label={t(words.label)}
      help={
        both
          ? t("settings.hotkey.modes.bothHelp")
          : combo !== null
            ? t("settings.hotkey.modes.comboHelp")
            : t(words.help)
      }
      combination={
        combo === null ? undefined : (
          <span
            className={`inline-flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1.5 ${both ? "w-full" : ""}`}>
            <span className="text-aux text-fg-muted">{t("settings.hotkey.modes.second")}</span>
            <Keycaps keys={caps} plus className="flex-wrap" />
            <LampText size="sm" tone={failed ? "danger" : watching ? "ok" : "idle"}>
              {t(
                failed
                  ? "settings.hotkey.savedFailed"
                  : watching
                    ? "settings.hotkey.savedOk"
                    : "settings.hotkey.savedWaiting",
              )}
            </LampText>
          </span>
        )
      }
      none={t("settings.hotkey.modes.none")}
      record={
        shortcut.chord === null
          ? { text: t("settings.hotkey.modes.record"), label: t(words.record) }
          : { text: t("settings.hotkey.record"), label: t(words.rerecord) }
      }
      cancelLabel={t(words.cancel)}
      second={
        shortcut.chord === null
          ? undefined
          : {
              text: t("settings.hotkey.modes.clear"),
              label: t(words.clear),
              onClick: () => {
                shortcut.save(null);
              },
            }
      }
    />
  );
}

/** The shortcut of a voice edit: turned off and on rather than cleared. A new install has none, since
 *  the assistant changes a selection as well. */
function EditShortcutRow({ shortcut }: { shortcut: Shortcut }) {
  const { t } = useI18n();
  const { engines } = useUiState();
  return (
    <ShortcutRow
      shortcut={shortcut}
      anchor="edit_hotkey"
      testId="edit-hotkey"
      label={t("settings.hotkey.editShortcut")}
      help={t("settings.hotkey.editShortcutHelp")}
      note={aiServiceMissing(engines) ? t("settings.hotkey.editNeedsRefine") : undefined}
      none={t("settings.hotkey.editOff")}
      // The visible words are the dictation row's; the name says which chord it records.
      record={{ text: t("settings.hotkey.record"), label: t("settings.hotkey.editRecordLabel") }}
      cancelLabel={t("settings.hotkey.editCancelLabel")}
      second={
        shortcut.chord === null
          ? {
              text: t("settings.hotkey.editTurnOn"),
              label: t("settings.hotkey.editTurnOnLabel"),
              onClick: () => {
                shortcut.save(DEFAULT_EDIT_HOTKEY);
              },
            }
          : {
              text: t("settings.hotkey.editTurnOff"),
              label: t("settings.hotkey.editTurnOffLabel"),
              onClick: () => {
                shortcut.save(null);
              },
            }
      }
    />
  );
}

/** 翻译目标语言 (docs/dictation.md §39.2): the one in use, and the list it is chosen from, in the
 *  user's order. */
function TargetsRow() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { translate_targets: targets, translate_target: current } = useUiState().settings;
  const name = (code: string) => outputLanguageShortName(code, t);
  const save = (next: { targets: string[]; current: string }) => {
    void backend.invoke("settings_set_translate_targets", next);
  };
  const addable = addableTargets(targets);
  return (
    <div
      className="flex flex-col gap-3 border-b border-border pb-3"
      data-setting="translate_targets"
      data-testid="translate-targets">
      <StatusRow
        label={t("settings.hotkey.modes.targets")}
        help={t("settings.hotkey.modes.targetsHelp", { max: MAX_TRANSLATE_TARGETS })}
        className="border-b-0 pb-0">
        <Select
          size="sm"
          aria-label={t("settings.hotkey.modes.targets")}
          data-endonyms=""
          options={targets.map((value) => ({ value, label: name(value) }))}
          value={current}
          onChange={(target) => {
            void backend.invoke("translate_target_set", { target });
          }}
        />
      </StatusRow>
      <ol
        className="flex flex-col divide-y divide-border overflow-hidden rounded-inner border border-border bg-float"
        aria-label={t("settings.hotkey.modes.targetsList")}>
        {targets.map((code, i) => (
          // The user's own list, marked as a whole: the buttons' names carry the language's, too.
          <li
            key={code}
            className="flex min-h-11 items-center gap-1 px-3 py-1.5 text-body"
            data-user-text="">
            <span className="min-w-0 flex-1 truncate text-fg">{name(code)}</span>
            <IconButton
              icon="chevronUp"
              label={t("settings.hotkey.modes.targetUp", { name: name(code) })}
              disabled={i === 0}
              onClick={() => {
                save({ targets: moveEntry(targets, i, -1), current });
              }}
            />
            <IconButton
              icon="chevronDown"
              label={t("settings.hotkey.modes.targetDown", { name: name(code) })}
              disabled={i === targets.length - 1}
              onClick={() => {
                save({ targets: moveEntry(targets, i, 1), current });
              }}
            />
            <IconButton
              icon="close"
              label={t("settings.hotkey.modes.targetRemove", { name: name(code) })}
              disabled={targets.length === 1}
              onClick={() => {
                save(withoutTarget(targets, current, code));
              }}
            />
          </li>
        ))}
      </ol>
      {addable.length > 0 && (
        <div className="flex">
          <Select
            size="sm"
            aria-label={t("settings.hotkey.modes.targetAdd")}
            data-endonyms=""
            options={[
              { value: "", label: t("settings.hotkey.modes.targetAddPlaceholder") },
              ...addable.map((value) => ({ value, label: name(value) })),
            ]}
            value=""
            onChange={(code) => {
              if (code !== "") save({ targets: [...targets, code], current });
            }}
          />
        </div>
      )}
    </div>
  );
}
