import {
  type TakeKind,
  aiServiceMissing,
  outputLanguageName,
  outputLanguageShortName,
  polishStatus,
  takeKeys,
} from "@voltip/shared";
import { FunctionIcon, Icon, Lamp, Menu, cx, useBackend, useI18n, useUiState } from "@voltip/ui";
import type { ReactNode } from "react";
import { type Route, polishSetupRoute, useRouter } from "../../app/router";
import { KeyCaps, shortKey } from "./KeyCaps";
import { SLOT, Sentence } from "./Sentence";
import { MODE_LAMP, MODE_TEXT, TAKE_MODES, type TakeMode, takeMode } from "./take-modes";

/** The colours of `mode-card` (tokens.css). */
const CARD: Readonly<Record<TakeMode, string>> = {
  talk: "mode-talk",
  translate: "mode-translate",
  ask: "mode-ask",
};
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

/** The three things a take can be for, each with the keys that start it now. A key leads to where
 *  it is set. Without an AI service the translation and the question say so and lead to one.
 *  While a take runs its own card is lit and the others step back; all three do while none can start
 *  (`idle`). In a narrow window the keys are written short. */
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
  const { settings, engines } = state;
  const keys = takeKeys(state, t);
  const running = take === undefined ? undefined : takeMode(take);
  const missing = aiServiceMissing(engines);
  const how = settings.engines.inject === "clipboard_only" ? "clipboard" : "paste";
  const polished = engines.refine_enabled && engines.refine_ready;
  const lone = settings.solo_key !== null;
  const keySetting: Readonly<Record<TakeMode, Route>> = {
    talk: { name: "settings", section: "speak", anchor: "keys" },
    translate: {
      name: "settings",
      section: "speak",
      anchor: lone ? "translate_combo" : "translate_hotkey",
    },
    ask: { name: "settings", section: "speak", anchor: lone ? "ask_combo" : "ask_hotkey" },
  };
  const note = (mode: TakeMode): ReactNode => {
    if (mode === "talk") return t(`home.modes.talk.${polished ? "polished" : "plain"}.${how}`);
    if (missing)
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
    if (mode === "ask") return t("home.modes.ask.note");
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Sentence text={t("home.modes.translate.note", { language: SLOT })}>
          <LanguageMenu disabled={take !== undefined} />
        </Sentence>
      </span>
    );
  };
  return (
    <div className="grid grid-cols-1 gap-3 @min-[42rem]:grid-cols-3">
      {TAKE_MODES.map((mode) => {
        const name = t(`home.modes.${mode}.name`);
        const caps = keys[mode];
        const change =
          caps === undefined
            ? t("home.modes.changeKey", { name })
            : `${t("home.modes.changeKey", { name })} · ${caps.join(" + ")}`;
        return (
          <section
            key={mode}
            aria-label={name}
            data-testid={`home-mode-${mode}`}
            data-active={running === mode || undefined}
            data-idle={idle || undefined}
            className={cx(
              "mode-card @container/mode min-w-0 rounded-inner transition-[border-color,opacity]",
              CARD[mode],
              running === mode && "mode-card-live",
              (idle || (take !== undefined && running !== mode)) && "opacity-55",
            )}>
            <div className="flex h-full items-center gap-3 px-3.5 py-3">
              <FunctionIcon
                kind={mode}
                size={compact ? 32 : 40}
                className="tile-tinted! shadow-row"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 @max-[17rem]/mode:flex-col @max-[17rem]/mode:items-start">
                  <h3 className="flex items-center gap-2 text-body font-semibold text-fg">
                    {name}
                    {/* It keeps its room while it is out, so that the keys stay on their line. */}
                    <Lamp
                      size={8}
                      pulse={running === mode}
                      className={cx(MODE_LAMP[mode], running !== mode && "invisible")}
                    />
                  </h3>
                  <button
                    type="button"
                    aria-label={caps === undefined ? `${name} · ${t("home.modes.noKey")}` : change}
                    title={change}
                    data-testid={`home-mode-keys-${mode}`}
                    className={cx(
                      "rounded-key transition-opacity hover:opacity-80",
                      caps === undefined && "text-aux font-medium text-accent-text",
                    )}
                    onClick={() => {
                      navigate(keySetting[mode]);
                    }}>
                    {caps === undefined ? (
                      t("home.modes.noKey")
                    ) : (
                      <KeyCaps caps={compact ? caps.map(shortKey) : caps} size="sm" wrap />
                    )}
                  </button>
                </div>
                {/* As tall as the language menu, so that the three names stand on one line. */}
                <div className="flex min-h-[1.9em] items-center text-aux leading-normal text-fg-muted">
                  {note(mode)}
                </div>
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
