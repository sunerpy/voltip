import {
  enginesReported,
  isBuiltinPreset,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  presetLabel,
} from "@voltip/shared";
import { cx, Icon, useBackend, useI18n, useUiState } from "@voltip/ui";
import { polishSetupRoute, useRouter } from "../app/router";
import { PresetMenu } from "../features/presets/PresetMenu";
import { PolishModelMenu } from "../features/switchers/SwitcherMenus";

type Size = "regular" | "compact";

const SIZE = {
  regular: {
    chip: "h-12 px-3",
    button: "h-9",
    icon: 18,
    text: "text-body",
  },
  // Its margins make home's strip as high as it takes with a little air (`TitleBar slim`).
  compact: {
    chip: "my-2 h-[calc(34px*var(--type-scale))] px-1.5",
    button: "h-[calc(28px*var(--type-scale))]",
    icon: 16,
    text: "text-control",
  },
} as const;

/** The width of the header, inside its margins and in rem of the 字号 setting, up to which the
 *  preset's name is left out: the header needs the room for its title and for what the chip says
 *  now. The strip of the home page has no title. In between, or with a long name, the name is cut
 *  short. */
const NAME_LEAVES = {
  regular: {
    plain: "[@container_titlebar_(max-width:38rem)]:hidden",
    setup: "[@container_titlebar_(max-width:44rem)]:hidden",
    state: "[@container_titlebar_(max-width:53rem)]:hidden",
  },
  compact: {
    plain: undefined,
    setup: undefined,
    state: "[@container_titlebar_(max-width:36rem)]:hidden",
  },
} as const;

/** The room of 「需要设置」 from the right end of the switch's button: its padding, the switch and the
 *  gap, less the padding of 「需要设置」 itself. */
const SETUP_PLACE = "right-[calc(0.75rem+30px)] px-1";

const SWITCH = {
  on: { track: "bg-accent-fill", thumb: "translate-x-[14px] bg-thumb-on" },
  off: { track: "bg-switch-off", thumb: "translate-x-[2px] bg-thumb" },
  warn: { track: "bg-warning-fill", thumb: "translate-x-[14px] bg-thumb" },
} as const;

/** A switch as a picture, in the colours of `Toggle`: the button around it is the control. */
function SwitchPicture({ state }: { state: keyof typeof SWITCH }) {
  const look = SWITCH[state];
  return (
    <span
      aria-hidden="true"
      data-testid="polish-switch"
      data-state={state}
      className={cx("relative h-[18px] w-[30px] rounded-pill transition-colors", look.track)}>
      <span
        className={cx(
          "absolute top-[2px] left-0 size-[14px] rounded-full shadow-thumb transition-transform",
          look.thumb,
        )}
      />
    </span>
  );
}

/** AI 润色 on the title bar of every page, one pill: the switch, a rule, the current preset with the
 *  preset menu of the home page (docs/dictation.md §21) and, beside a page's title in a wide
 *  window, the model the clean-up runs on; home has the model on its services card, and a smaller
 *  pill (`compact`).
 *
 *  The icon, the name and the small switch are one button: a click writes `settings_patch_engines
 *  { refine_enabled }`, and `aria-pressed` follows what the core reports back. On, while a take
 *  still gets something else (docs/dictation.md §3.19), the switch is amber and the state stands
 *  after the name: with nothing to run the polish 「需要设置」, a button that leads to the services,
 *  otherwise the words of `polishStatusText`, a part of the switch's button. */
export function PolishToggle({ size = "regular" }: { size?: Size }) {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { navigate } = useRouter();
  const state = useUiState();
  const on = state.engines.refine_enabled;
  const status = polishStatus(state);
  // On, and a take still gets something else: nothing can polish it yet, 边说边输入 does not, or a
  // fallback model does.
  const other = on && enginesReported(state.engines) && status.state !== "ready";
  const setup = other && polishNeedsSetup(status);
  const said = other ? polishStatusText(status, i18n) : undefined;
  const tooltip = said
    ? t("shell.polish.tooltipState", { state: said.label })
    : on
      ? t("shell.polish.tooltipOn")
      : t("shell.polish.tooltipOff");
  const preset = state.settings.engines.refine_preset;
  const presetName = presetLabel(preset, state.presets, locale);
  const look = SIZE[size];
  const ink = on ? "text-fg" : "text-fg-muted";
  return (
    <div
      data-testid="polish-chip"
      data-size={size}
      className={cx(
        "inline-flex items-center gap-1 rounded-pill border border-field-edge bg-field shadow-field",
        look.chip,
      )}>
      <span className="relative inline-flex items-center">
        <button
          type="button"
          data-testid="polish-toggle"
          aria-label={t("shell.polish.aria")}
          aria-pressed={on}
          title={tooltip}
          onClick={() => {
            void backend.invoke("settings_patch_engines", { patch: { refine_enabled: !on } });
          }}
          className={cx(
            "grid items-center gap-2 rounded-pill px-2 transition-colors hover:bg-inset",
            // The state alone may be narrower than its words: the button keeps the rest whole.
            said === undefined
              ? "grid-cols-[auto_auto_auto]"
              : setup
                ? "grid-cols-[auto_auto_auto_auto]"
                : "grid-cols-[auto_auto_minmax(0,auto)_auto]",
            look.button,
          )}>
          <Icon
            name="sparkles"
            size={look.icon}
            className={on ? "text-fn-polish-icon" : "text-fg-subtle"}
          />
          <span
            data-testid="polish-toggle-label"
            className={cx("font-medium whitespace-nowrap", look.text, ink)}>
            {t("shell.polish.label")}
          </span>
          {setup ? (
            // The room of the button over it: a button cannot stand in another.
            <span
              aria-hidden="true"
              data-testid="polish-setup-room"
              className="invisible text-aux font-medium whitespace-nowrap">
              {t("shell.polish.setup")}
            </span>
          ) : (
            said !== undefined && (
              <span
                data-testid="polish-state"
                className="truncate text-aux font-medium text-warning">
                {said.label}
              </span>
            )
          )}
          <SwitchPicture state={other ? "warn" : on ? "on" : "off"} />
        </button>
        {setup && (
          <button
            type="button"
            data-testid="polish-setup"
            aria-label={`${t("shell.polish.setup")} · ${t("shell.polish.label")}`}
            title={said?.detail}
            onClick={() => {
              navigate(polishSetupRoute(status));
            }}
            className={cx(
              "absolute inset-y-0 rounded-segment text-aux font-medium whitespace-nowrap text-warning underline-offset-2 hover:underline",
              SETUP_PLACE,
            )}>
            {t("shell.polish.setup")}
          </button>
        )}
      </span>
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
      {/* The first to give way, down to its arrow. */}
      <span
        data-testid="polish-preset-slot"
        className="grid shrink-[999] grid-cols-[minmax(calc(1rem+12px),auto)]">
        <PresetMenu
          align="end"
          data-testid="polish-preset"
          title={t("presets.menu.trigger", { name: presetName })}
          triggerClassName={cx(
            "inline-flex min-w-0 items-center gap-1 rounded-pill px-2 font-medium whitespace-nowrap transition-colors hover:bg-inset hover:text-fg",
            look.button,
            look.text,
            ink,
          )}
          trigger={
            <>
              <span
                data-testid="polish-preset-name"
                className={cx(
                  "max-w-[12em] min-w-0 truncate",
                  NAME_LEAVES[size][setup ? "setup" : other ? "state" : "plain"],
                )}
                {...(isBuiltinPreset(preset) ? {} : { "data-user-text": "" })}>
                {presetName}
              </span>
              <Icon name="chevronDown" size={12} className="shrink-0 text-fg-subtle" />
            </>
          }
        />
      </span>
      {/* Only where the window is wide enough (xl): the menu's own `inline-flex` would win over a
          `hidden` beside it, so a wrapper hides it. */}
      {size === "regular" && (
        <span className="hidden xl:contents">
          <PolishModelMenu
            align="end"
            data-testid="polish-model"
            triggerClassName={cx(
              "mono inline-flex h-9 max-w-[160px] min-w-0 items-center gap-1 rounded-pill px-2 text-caption transition-colors hover:bg-inset hover:text-fg",
              on ? "text-fg-muted" : "text-fg-subtle",
            )}
          />
        </span>
      )}
    </div>
  );
}
