import {
  DEFAULT_EDIT_HOTKEY,
  MAX_TRANSLATE_TARGETS,
  type MessageKey,
  type Settings,
  type Translator,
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
  Keycap,
  Icon,
  LampText,
  Select,
  SettingsRows,
  SettingsSection,
  StatusRow,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useId, useMemo, useState } from "react";
import { useRouter } from "../../app/router";
import { type Shortcut, ShortcutKeys, ShortcutRow } from "./Hotkey";
import { SettingDetails } from "./SettingDetails";
import { TranslationExample } from "./TranslationExample";

/** The two uses of translation, side by side in the list as on the home page. Show what each
 *  does and its keys first. The controls of a second key and a shortcut belong to that action. */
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
    <div
      data-testid="modes"
      role="group"
      aria-label={t("settings.hotkey.modes.title")}
      className="settings-modes flex flex-col gap-6">
      <SettingsSection
        data={{ "data-jump": "translation" }}
        title={t("home.modes.translate.name")}
        aside={<TranslationExample />}>
        {aiServiceMissing(engines) && (
          <p className="text-aux leading-normal text-warning" data-testid="modes-need-ai">
            {t("settings.hotkey.modes.needsAi")}
          </p>
        )}
        <SettingsRows>
          <ModeRow mode="translate" shortcut={translate} />
          <ModeRow mode="translateSelection" shortcut={translateSelection} />
          <TargetsRow />
        </SettingsRows>
      </SettingsSection>
      <SettingsSection data={{ "data-jump": "assistant" }} title={t("home.modes.ask.name")}>
        <SettingsRows>
          <ModeRow mode="ask" shortcut={ask} />
          <SettingDetails
            title={t("home.modes.ask.edit")}
            iconKind="edit"
            data-testid="mode-edit"
            help={t("settings.hotkey.editShortcutHelp")}
            value={<Bindings shortcut={edit} />}
            alert={edit.error !== undefined}
            onCollapse={() => {
              if (edit.recording) edit.cancel();
            }}>
            <EditShortcutRow shortcut={edit} />
          </SettingDetails>
        </SettingsRows>
      </SettingsSection>
      <SettingsRows>
        <StatusRow
          label={t("settings.hotkey.modes.recommended")}
          help={t("settings.hotkey.modes.recommendedHelp")}
          icon="keyboard"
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
    </div>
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
  const { settings, hotkey: status, identity } = useUiState();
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
  const key =
    settings.solo_key === null ? undefined : soloKeyLabel(settings.solo_key, identity?.platform, t);
  const help =
    key === undefined
      ? undefined
      : combo === null
        ? t("settings.hotkey.modes.chooseSecond", { key })
        : t("settings.hotkey.modes.lede", {
            key,
            second: t(`settings.hotkey.modes.combo.${combo}`),
          });
  const save = (value: SoloCombo | "off") => {
    const next: SetModeKeysArgs = { ...keys, [field]: value === "off" ? null : value };
    void backend.invoke("settings_set_mode_keys", next);
  };
  return (
    <StatusRow
      label={t("settings.hotkey.modes.second")}
      help={help}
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
      <div className="flex max-w-full flex-wrap items-center gap-2">
        {key !== undefined && combo !== null && (
          <>
            <Keycap>{key}</Keycap>
            <span aria-hidden className="text-aux text-fg-muted">
              +
            </span>
          </>
        )}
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
      </div>
    </StatusRow>
  );
}

const SHORTCUT_WORDS = {
  translateSelection: {
    anchor: "translate_selection",
    help: "settings.hotkey.modes.translateSelectionShortcutHelp",
    record: "settings.hotkey.modes.translateSelectionRecordLabel",
    rerecord: "settings.hotkey.modes.translateSelectionRerecordLabel",
    cancel: "settings.hotkey.modes.translateSelectionCancelLabel",
    clear: "settings.hotkey.modes.translateSelectionClearLabel",
  },
  translate: {
    anchor: "translate",
    help: "settings.hotkey.modes.translateShortcutHelp",
    record: "settings.hotkey.modes.translateRecordLabel",
    rerecord: "settings.hotkey.modes.translateRerecordLabel",
    cancel: "settings.hotkey.modes.translateCancelLabel",
    clear: "settings.hotkey.modes.translateClearLabel",
  },
  ask: {
    anchor: "ask",
    help: "settings.hotkey.modes.askShortcutHelp",
    record: "settings.hotkey.modes.askRecordLabel",
    rerecord: "settings.hotkey.modes.askRerecordLabel",
    cancel: "settings.hotkey.modes.askCancelLabel",
    clear: "settings.hotkey.modes.askClearLabel",
  },
} as const satisfies Record<
  string,
  { anchor: string } & Record<"help" | "record" | "rerecord" | "cancel" | "clear", MessageKey>
>;

type Mode = keyof typeof SHORTCUT_WORDS;

/** The names in prose follow the interface. The menu itself always uses endonyms.
 *  A hand-edited language code need not be a tag Intl can name. */
function languageName(code: string, { tag, t }: Translator) {
  try {
    return (
      new Intl.DisplayNames([tag], { type: "language", fallback: "none" }).of(code) ??
      outputLanguageShortName(code, t)
    );
  } catch {
    return outputLanguageShortName(code, t);
  }
}

const primary = (code: string) => code.split("-")[0]?.toLowerCase();

/** Describe §39.11's reverse direction, including regional variants and a one-language list.
 *  The core makes the actual decision from the selection at translation time. */
export function otherTarget(
  settings: Pick<Settings, "translate_targets" | "translate_target" | "locale">,
) {
  const { translate_targets: list, translate_target: current } = settings;
  const next = list.indexOf(current) + 1;
  const alternate = [...list.slice(next), ...list.slice(0, next)].find(
    (code) => primary(code) !== primary(current),
  );
  if (alternate !== undefined) return alternate;
  return primary(current) !== "en" && (settings.locale === "en" || primary(current) === "zh")
    ? "en"
    : "zh";
}

function Bindings({ shortcut, combo = null }: { shortcut: Shortcut; combo?: SoloCombo | null }) {
  const { t } = useI18n();
  const { settings, hotkey, identity } = useUiState();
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
  return (
    <>
      {combo !== null && <ShortcutKeys keys={caps} failed={failed} active={watching} />}
      {shortcut.chord !== null && (
        <ShortcutKeys
          keys={shortcut.chord}
          failed={shortcut.error !== undefined}
          active={shortcut.registered}
        />
      )}
      {combo === null && shortcut.chord === null && (
        <span className="text-aux text-fg-muted">{t("home.modes.noKey")}</span>
      )}
    </>
  );
}

function ModeRow({ mode, shortcut }: { mode: Mode; shortcut: Shortcut }) {
  const words = SHORTCUT_WORDS[mode];
  const i18n = useI18n();
  const { t } = i18n;
  const { settings, hotkey } = useUiState();
  const field = `${mode}Combo` as const;
  const combo = modeKeysOf(settings)[field];
  const voice = mode === "translate";
  const spokenHelp = useMemo(
    () =>
      voice
        ? i18n.t(
            settings.engines.inject === "clipboard_only"
              ? "settings.hotkey.modes.speechClipboard"
              : "settings.hotkey.modes.translateComboHelp",
            { language: languageName(settings.translate_target, i18n) },
          )
        : undefined,
    [voice, settings.engines.inject, settings.translate_target, i18n],
  );
  const id = words.anchor.replaceAll("_", "-");
  return (
    <SettingDetails
      data-testid={`mode-${id}`}
      title={t(
        voice
          ? "home.modes.translate.speech"
          : mode === "translateSelection"
            ? "home.modes.translate.selection"
            : "home.modes.ask.question",
      )}
      icon={voice ? "mic" : mode === "translateSelection" ? "text" : "ask"}
      iconKind={mode === "ask" ? "ask" : "translate"}
      help={
        spokenHelp ??
        t(
          mode === "ask"
            ? "settings.hotkey.modes.askComboHelp"
            : "settings.hotkey.modes.translateSelectionComboHelp",
        )
      }
      alert={shortcut.error !== undefined || (combo !== null && hotkey.combos_error !== undefined)}
      value={<Bindings shortcut={shortcut} combo={combo} />}
      onCollapse={() => {
        if (shortcut.recording) shortcut.cancel();
      }}>
      <ComboRow field={field} anchor={`${words.anchor}_combo`} />
      <ShortcutRow
        shortcut={shortcut}
        anchor={`${words.anchor}_hotkey`}
        testId={`${id}-hotkey`}
        label={t("settings.hotkey.modes.independent")}
        help={
          combo === null
            ? t(words.help)
            : shortcut.chord === null
              ? t("settings.hotkey.modes.comboHelp")
              : t("settings.hotkey.modes.bothHelp")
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
    </SettingDetails>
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
      help={t("home.modes.ask.editNote")}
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
  const i18n = useI18n();
  const { t } = i18n;
  const { settings } = useUiState();
  const { translate_targets: targets, translate_target: current } = settings;
  const { route } = useRouter();
  const listId = useId();
  const linked =
    (route.name === "settings" || route.name === "settings_window") &&
    route.anchor === "translate_targets";
  const [open, setOpen] = useState(linked);
  const [wasLinked, setWasLinked] = useState(linked);
  // Opening a result for 添加目标语言 must also uncover the list. The anchor is
  // consumed immediately; only a new request should override the user's choice.
  if (wasLinked !== linked) {
    setWasLinked(linked);
    if (linked) setOpen(true);
  }
  const other = otherTarget(settings);
  const help = useMemo(
    () =>
      i18n.t("settings.hotkey.modes.shareTarget", {
        target: languageName(current, i18n),
        other: languageName(other, i18n),
      }),
    [current, other, i18n],
  );
  const name = (code: string) => outputLanguageShortName(code, t);
  const save = (next: { targets: string[]; current: string }) => {
    void backend.invoke("settings_set_translate_targets", next);
  };
  const addable = addableTargets(targets);
  return (
    <div className="min-w-0" data-setting="translate_targets" data-testid="translate-targets">
      <StatusRow
        label={t("settings.hotkey.modes.targets")}
        help={help}
        icon="globe"
        className="border-b-0">
        <div className="flex max-w-full flex-wrap items-center justify-end gap-3">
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
          <Button
            size="sm"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}>
            {open ? t("common.collapse") : t("settings.hotkey.modes.manage")}
            <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
          </Button>
        </div>
      </StatusRow>
      <div hidden={!open} id={listId}>
        <div className="flex flex-col gap-3 border-t border-border py-4">
          <p className="text-aux text-fg-muted">
            {t("settings.hotkey.modes.targetsHelp", { max: MAX_TRANSLATE_TARGETS })}
          </p>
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
      </div>
    </div>
  );
}
