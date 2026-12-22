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
import { KeyCaps } from "./KeyCaps";
import { SLOT, Sentence } from "./Sentence";
import { MODE_LAMP, MODE_TEXT, TAKE_MODES, type TakeMode, takeMode } from "./take-modes";

const CARD: Readonly<Record<TakeMode, string>> = {
  talk: "border-fn-talk/30 bg-fn-talk-soft",
  translate: "border-fn-translate/30 bg-fn-translate-soft",
  ask: "border-fn-ask/30 bg-fn-ask-soft",
};
const ACTIVE: Readonly<Record<TakeMode, string>> = {
  talk: "border-fn-talk inset-ring-1 inset-ring-fn-talk",
  translate: "border-fn-translate inset-ring-1 inset-ring-fn-translate",
  ask: "border-fn-ask inset-ring-1 inset-ring-fn-ask",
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
 *  While a take runs its own card is lit and the others step back. */
export function ModeCards({ take, compact }: { take: TakeKind | undefined; compact: boolean }) {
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
        return (
          <section
            key={mode}
            aria-label={name}
            data-testid={`home-mode-${mode}`}
            data-active={running === mode || undefined}
            className={cx(
              "flex min-w-0 items-center gap-3 rounded-inner border px-3.5 py-3 transition-opacity",
              CARD[mode],
              running === mode && ACTIVE[mode],
              take !== undefined && running !== mode && "opacity-50",
            )}>
            <FunctionIcon kind={mode} size={compact ? 32 : 40} className="tile-tinted!" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <h3 className="flex items-center gap-2 text-body font-semibold text-fg">
                  {name}
                  {running === mode && <Lamp size={8} pulse className={MODE_LAMP[mode]} />}
                </h3>
                <button
                  type="button"
                  aria-label={
                    caps === undefined
                      ? `${name} · ${t("home.modes.noKey")}`
                      : `${t("home.modes.changeKey", { name })} · ${caps.join(" + ")}`
                  }
                  title={t("home.modes.changeKey", { name })}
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
                    <KeyCaps caps={caps} size="sm" wrap />
                  )}
                </button>
              </div>
              <div className="text-aux leading-normal text-fg-muted">{note(mode)}</div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
