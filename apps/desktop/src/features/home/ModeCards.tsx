import {
  type KeyCaps as Caps,
  type MessageKey,
  type TakeKind,
  aiServiceMissing,
  loneTalkKey,
  otherTalkKeys,
  outputLanguageName,
  outputLanguageShortName,
  polishStatus,
  silentKeys,
  takeKeys,
} from "@voltip/shared";
import {
  FUNCTION_ICONS,
  FunctionIcon,
  Icon,
  type IconName,
  Lamp,
  Menu,
  cx,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import type { ReactNode } from "react";
import { type Route, polishSetupRoute, useRouter } from "../../app/router";
import { KeyCaps, shortKey } from "./KeyCaps";
import { MODE_LAMP, MODE_TEXT, TAKE_MODES, type TakeMode, takeMode } from "./take-modes";

/** The colours of `mode-card` (tokens.css). */
const CARD: Readonly<Record<TakeMode, string>> = {
  talk: "mode-talk",
  translate: "mode-translate",
  ask: "mode-ask",
};
/** What stands on the left and on the right of a card's row. Three cards side by side that are too
 *  narrow for both put the right one under the left, all of them at once. */
const SIDES = cx(
  "flex min-w-0 flex-wrap items-center justify-between gap-x-2",
  "@min-[42rem]:@max-[58rem]:flex-col @min-[42rem]:@max-[58rem]:flex-nowrap",
  "@min-[42rem]:@max-[58rem]:items-start @min-[42rem]:@max-[58rem]:justify-start",
);
const ROW = cx(SIDES, "col-start-2 content-start gap-y-1");
/** As tall as the language menu and the keys, so that what the three cards say in a row stands on one
 *  line whatever is beside it. */
const LINE = "inline-flex min-h-[1.9em] items-center gap-1.5";
const PILL =
  "inline-flex h-[1.9em] items-center gap-1 rounded-tag border border-line bg-float px-2 font-medium transition-colors hover:border-border-strong disabled:opacity-60";

/** The language a translation is written in, switched in place. */
function LanguageMenu({ disabled }: { disabled: boolean }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { translate_targets: targets, translate_target: current } = useUiState().settings;
  const name = outputLanguageShortName(current, t);
  return (
    <Menu
      label={t("home.modes.language")}
      triggerLabel={`${t("home.modes.language")} · ${name}`}
      trigger={
        <>
          <span data-endonyms>{name}</span>
          <Icon name="chevronDown" size={12} />
        </>
      }
      triggerClassName={cx(PILL, MODE_TEXT.translate)}
      disabled={disabled}
      data-testid="home-translate-target"
      sections={[
        {
          items: targets.map((code) => ({
            kind: "radio",
            id: code,
            label: outputLanguageName(code, t),
            checked: code === current,
          })),
        },
        { items: [{ kind: "action", id: "", label: t("home.modes.manageLanguages") }] },
      ]}
      onSelect={(target) => {
        if (target === "")
          navigate({ name: "settings", section: "speak", anchor: "translate_targets" });
        else if (target !== current) void backend.invoke("translate_target_set", { target });
      }}
    />
  );
}

/** A key, or the words that stand for one, which leads to where it is set. One that is set and does
 *  not work stands back beside the words that say why. */
function KeyButton({
  name,
  label,
  caps,
  silent,
  none,
  compact,
  to,
  testId,
}: {
  /** What the key starts. */
  name: string;
  /** Which of its keys this is, where it has two. */
  label?: string;
  caps: Caps | undefined;
  /** The key that is set, where none works. */
  silent?: Caps;
  /** In the place of a key that is not there, or beside one that does not work. */
  none: string;
  compact: boolean;
  to: Route;
  testId: string;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const change = t("home.modes.changeKey", { name });
  const which = label === undefined ? "" : `${label} `;
  const shown = caps ?? silent;
  const full = shown === undefined ? change : `${change} · ${which}${shown.join(" + ")}`;
  const written = compact ? shown?.map(shortKey) : shown;
  return (
    <button
      type="button"
      aria-label={
        caps !== undefined
          ? full
          : [label ?? name, ...(silent === undefined ? [] : [silent.join(" + ")]), none].join(" · ")
      }
      title={caps === undefined && silent !== undefined ? `${full} · ${none}` : full}
      data-testid={testId}
      className={cx(
        "max-w-full rounded-key transition-opacity hover:opacity-80",
        caps === undefined && "text-aux font-medium text-accent-text",
        caps === undefined &&
          silent !== undefined &&
          "inline-flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1",
      )}
      onClick={() => {
        navigate(to);
      }}>
      {written !== undefined && (
        <KeyCaps
          caps={written}
          size="sm"
          wrap
          className={caps === undefined ? "opacity-50" : undefined}
        />
      )}
      {caps === undefined &&
        (silent === undefined ? none : <span className="text-warning">{none}</span>)}
    </button>
  );
}

/** The two uses of a translation and of the assistant, each by its icon and its name. */
const USES = {
  speech: { icon: "mic", color: "text-fn-translate-icon", name: "home.modes.translate.speech" },
  selection: {
    icon: "text",
    color: "text-fn-translate-icon",
    name: "home.modes.translate.selection",
  },
  ask: { icon: FUNCTION_ICONS.ask, color: "text-fn-ask-icon", name: "home.modes.ask.question" },
  edit: { icon: FUNCTION_ICONS.edit, color: "text-fn-ask-icon", name: "home.modes.ask.edit" },
} as const satisfies Record<string, { icon: IconName; color: string; name: MessageKey }>;

function Use({ use }: { use: keyof typeof USES }) {
  const { t } = useI18n();
  const { icon, color, name } = USES[use];
  return (
    <span className={cx(LINE, "font-medium text-fg")}>
      <Icon name={icon} size={13} strokeWidth={1.9} className={cx("shrink-0", color)} />
      {t(name)}
    </span>
  );
}

const keySetting = (anchor: string): Route => ({ name: "settings", section: "speak", anchor });

/** The three things a take can be for, each with the keys that start it now and, in a second row,
 *  what else belongs to it. A translation's and the assistant's two rows name their two uses: words
 *  spoken, with the language they are written in, and the text selected, which has keys of its own;
 *  a question and a voice edit, which share theirs. A key leads to where it is set. Without an AI service the translation and the assistant say so and lead
 *  to one. While a take runs its own card is lit and the others step back; all three do while none
 *  can start (`idle`). In a narrow window the keys are written short. */
export function ModeCards({
  take,
  idle,
  compact,
  keysWait,
}: {
  take: TakeKind | undefined;
  idle: boolean;
  compact: boolean;
  /** The lone key is not heard before the user gives this Mac's permission. */
  keysWait: boolean;
}) {
  const state = useUiState();
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { settings, engines, hotkey } = state;
  const keys = takeKeys(state, t);
  const silent = silentKeys(state, t);
  const running = take === undefined ? undefined : takeMode(take);
  const missing = aiServiceMissing(engines);
  const how = settings.engines.inject === "clipboard_only" ? "clipboard" : "paste";
  const polished = engines.refine_enabled && engines.refine_ready;
  const lone = settings.solo_key !== null;
  // Where a card's key is set: the second key, unless the function has a shortcut alone or no second
  // key can join the lone key here (Linux with X11).
  const own = (combo: unknown, chord: unknown) =>
    lone && (combo != null || (chord == null && hotkey.capabilities?.solo_combos.length !== 0))
      ? "combo"
      : "hotkey";
  const setting: Readonly<Record<TakeMode, string>> = {
    talk: "keys",
    translate: `translate_${own(settings.translate_combo, settings.translate_hotkey)}`,
    ask: `ask_${own(settings.ask_combo, settings.ask_hotkey)}`,
  };
  const note = (mode: TakeMode): ReactNode => {
    if (mode === "talk")
      return (
        <span className={LINE}>
          {t(`home.modes.talk.${polished ? "polished" : "plain"}.${how}`)}
        </span>
      );
    if (!missing)
      return mode === "translate" ? (
        <span className={SIDES}>
          <Use use="speech" />
          <span className={LINE}>
            {t("home.modes.translate.into")}
            <LanguageMenu disabled={take !== undefined} />
          </span>
        </span>
      ) : (
        <span className={SIDES}>
          <Use use="ask" />
          <span>{t("home.modes.ask.questionNote")}</span>
        </span>
      );
    return (
      <span className={cx(LINE, "flex-wrap gap-x-2")}>
        <span className="text-warning">{t("home.modes.needsService")}</span>
        <button
          type="button"
          className="font-medium text-accent-text transition-colors hover:text-accent-text-hover"
          data-testid={`home-mode-setup-${mode}`}
          onClick={() => {
            navigate(polishSetupRoute(polishStatus(state)));
          }}>
          {t("home.modes.setUp")}
        </button>
      </span>
    );
  };
  const unset = t("settings.hotkey.modes.none");
  const broken = t("settings.hotkey.savedFailed");
  // Without the lone key nothing that joins it is heard either.
  const loneSilent = keysWait && silent.lone !== undefined ? t("home.modes.keyWaits") : broken;
  const more = (mode: TakeMode): { label: ReactNode; control: ReactNode } => {
    if (mode === "translate")
      return missing
        ? {
            label: t("home.modes.translate.into"),
            control: <LanguageMenu disabled={take !== undefined} />,
          }
        : {
            label: <Use use="selection" />,
            control: (
              <KeyButton
                name={t("home.modes.translate.selection")}
                caps={keys.translateSelection}
                silent={silent.translateSelection}
                none={silent.translateSelection === undefined ? t("home.modes.noKey") : loneSilent}
                compact={compact}
                to={keySetting(
                  `translate_selection_${own(settings.translate_selection_combo, settings.translate_selection_hotkey)}`,
                )}
                testId="home-mode-keys-translate-selection"
              />
            ),
          };
    if (mode === "ask")
      return {
        label: <Use use="edit" />,
        control: <span>{t("home.modes.ask.editNote")}</span>,
      };
    // The key that is not in the first row: the shortcut beside the lone key, or the lone key.
    const chorded = loneTalkKey(state, t) !== undefined;
    const label = t(chorded ? "home.modes.talk.chord" : "settings.hotkey.solo.label");
    // A session that hears no lone key (Wayland alone) has nothing to choose there.
    if (!chorded && !lone && hotkey.capabilities?.solo_keys.length === 0)
      return { label, control: <span>{t("home.modes.talk.noLoneKey")}</span> };
    return {
      label,
      control: (
        <KeyButton
          name={t("home.modes.talk.name")}
          label={label}
          caps={otherTalkKeys(state, t)}
          silent={chorded ? silent.chord : silent.lone}
          none={chorded ? broken : lone ? loneSilent : unset}
          compact={compact}
          to={keySetting(chorded ? "hotkey" : "solo_key")}
          testId="home-other-keys"
        />
      ),
    };
  };
  return (
    <div className="home-modes grid grid-cols-1 gap-3 @min-[42rem]:grid-cols-3 @min-[42rem]:gap-y-1">
      {TAKE_MODES.map((mode) => {
        const name = t(`home.modes.${mode}.name`);
        const { label, control } = more(mode);
        return (
          // The cards share their three rows, so what one of them needs two lines for moves the
          // others as well. No size container here: it would lay out its rows by itself.
          <section
            key={mode}
            aria-label={name}
            data-testid={`home-mode-${mode}`}
            data-active={running === mode || undefined}
            data-idle={idle || undefined}
            className={cx(
              "mode-card row-span-3 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-subgrid gap-y-1 rounded-inner py-3 transition-[border-color,opacity]",
              compact ? "gap-x-2.5 px-3" : "gap-x-3 px-3.5",
              CARD[mode],
              running === mode && "mode-card-live",
              (idle || (take !== undefined && running !== mode)) && "opacity-55",
            )}>
            <FunctionIcon
              kind={mode}
              size={compact ? 32 : 34}
              className="tile-tinted! row-span-3 self-center shadow-row"
            />
            <div className={ROW}>
              <h3 className="flex items-center gap-2 text-body font-semibold text-fg">
                {name}
                {/* It keeps its room while it is out, so that the keys stay on their line. */}
                <Lamp
                  size={8}
                  pulse={running === mode}
                  className={cx(MODE_LAMP[mode], running !== mode && "invisible")}
                />
              </h3>
              <KeyButton
                name={name}
                caps={keys[mode]}
                silent={mode === "talk" ? undefined : silent[mode]}
                none={
                  mode === "talk" || silent[mode] === undefined ? t("home.modes.noKey") : loneSilent
                }
                compact={compact}
                to={keySetting(setting[mode])}
                testId={`home-mode-keys-${mode}`}
              />
            </div>
            <div className="col-start-2 min-w-0 text-aux leading-normal text-fg-muted">
              {note(mode)}
            </div>
            <div
              className={cx(ROW, "mode-rule mt-2.5 border-t pt-2.5 text-aux text-fg-muted")}
              data-testid={`home-mode-more-${mode}`}>
              <span className={LINE}>{label}</span>
              {control}
            </div>
          </section>
        );
      })}
    </div>
  );
}
