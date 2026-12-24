import {
  type KeyCaps as Caps,
  type TakeKind,
  aiServiceMissing,
  loneTalkKey,
  otherTalkKeys,
  outputLanguageName,
  outputLanguageShortName,
  polishStatus,
  takeKeys,
} from "@voltip/shared";
import {
  FUNCTION_ICONS,
  FunctionIcon,
  Icon,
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
/** The line over a card's second row, in the card's colour. */
const RULE: Readonly<Record<TakeMode, string>> = {
  talk: "border-fn-talk/25",
  translate: "border-fn-translate/25",
  ask: "border-fn-ask/25",
};
/** What stands on the left and on the right of a card's row. Three cards side by side that are too
 *  narrow for both put the right one under the left, all of them at once. */
const SIDES = cx(
  "flex min-w-0 flex-wrap items-center justify-between gap-x-2",
  "@min-[42rem]:@max-[58rem]:flex-col @min-[42rem]:@max-[58rem]:flex-nowrap",
  "@min-[42rem]:@max-[58rem]:items-start @min-[42rem]:@max-[58rem]:justify-start",
);
const ROW = cx(SIDES, "col-start-2 content-start gap-y-1");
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

/** A key, or the words that stand for one, which leads to where it is set. */
function KeyButton({
  name,
  label,
  caps,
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
  /** In the place of a key that is not there. */
  none: string;
  compact: boolean;
  to: Route;
  testId: string;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const change = t("home.modes.changeKey", { name });
  const which = label === undefined ? "" : `${label} `;
  const full = caps === undefined ? change : `${change} · ${which}${caps.join(" + ")}`;
  return (
    <button
      type="button"
      aria-label={caps === undefined ? `${label ?? name} · ${none}` : full}
      title={full}
      data-testid={testId}
      className={cx(
        "max-w-full rounded-key transition-opacity hover:opacity-80",
        caps === undefined && "text-aux font-medium text-accent-text",
      )}
      onClick={() => {
        navigate(to);
      }}>
      {caps === undefined ? (
        none
      ) : (
        <KeyCaps caps={compact ? caps.map(shortKey) : caps} size="sm" wrap />
      )}
    </button>
  );
}

/** One of the assistant's two uses, by its name. */
function Use({ kind }: { kind: "ask" | "edit" }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-fg">
      <Icon
        name={FUNCTION_ICONS[kind]}
        size={13}
        strokeWidth={1.9}
        className="shrink-0 text-fn-ask-icon"
      />
      {t(kind === "ask" ? "home.modes.ask.question" : "home.modes.ask.edit")}
    </span>
  );
}

const keySetting = (anchor: string): Route => ({ name: "settings", section: "speak", anchor });

/** The three things a take can be for, each with the keys that start it now and, in a second row,
 *  what else belongs to it: the other way to start a take, and the language of a translation. The
 *  assistant's two rows name its two uses, a question and a voice edit, which share its key. A key
 *  leads to where it is set. Without an AI service the translation and the assistant say so and lead
 *  to one. While a take runs its own card is lit and the others step back; all three do while none
 *  can start (`idle`). In a narrow window the keys are written short. */
export function ModeCards({
  take,
  idle,
  compact,
}: {
  take: TakeKind | undefined;
  idle: boolean;
  compact: boolean;
}) {
  const state = useUiState();
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { settings, engines, hotkey } = state;
  const keys = takeKeys(state, t);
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
    if (mode === "talk") return t(`home.modes.talk.${polished ? "polished" : "plain"}.${how}`);
    if (!missing)
      return mode === "translate" ? (
        t("home.modes.translate.note")
      ) : (
        <span className={SIDES}>
          <Use kind="ask" />
          <span>{t("home.modes.ask.questionNote")}</span>
        </span>
      );
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2">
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
  const more = (mode: TakeMode): { label: ReactNode; control: ReactNode } => {
    if (mode === "translate")
      return {
        label: t("home.modes.translate.into"),
        control: <LanguageMenu disabled={take !== undefined} />,
      };
    if (mode === "ask")
      return {
        label: <Use kind="edit" />,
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
          none={lone ? broken : unset}
          compact={compact}
          to={keySetting(chorded ? "hotkey" : "solo_key")}
          testId="home-other-keys"
        />
      ),
    };
  };
  return (
    <div className="grid grid-cols-1 gap-3 @min-[42rem]:grid-cols-3 @min-[42rem]:gap-y-1">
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
              size={compact ? 32 : 40}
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
                none={t("home.modes.noKey")}
                compact={compact}
                to={keySetting(setting[mode])}
                testId={`home-mode-keys-${mode}`}
              />
            </div>
            <div className="col-start-2 min-w-0 py-[0.2em] text-aux leading-normal text-fg-muted">
              {note(mode)}
            </div>
            <div
              className={cx(ROW, "mt-2.5 border-t pt-2.5 text-aux text-fg-muted", RULE[mode])}
              data-testid={`home-mode-more-${mode}`}>
              {/* As tall as the language menu, so that the three labels stand on one line. */}
              <span className="inline-flex min-h-[1.9em] items-center gap-1.5">{label}</span>
              {control}
            </div>
          </section>
        );
      })}
    </div>
  );
}
