import { cx, Icon, Lamp, useI18n, useUiState } from "@voltip/ui";
import { SOURCE_ICONS, useTakeSource } from "../features/audio/RecordingSource";
import { RecordingSourceMenu, SpeechModelMenu } from "../features/switchers/SwitcherMenus";
import { engineReadout } from "./page-meta";
import { CHIP, CHIP_RULE, CHIP_SIZE } from "./title-chip";

/** As the title bar narrows it gives up the badge and names. The two menus keep their icons. */
const LEAVES = {
  slot: "[@container_titlebar_(max-width:52rem)]:grid-cols-[auto]",
  badge: "[@container_titlebar_(max-width:68rem)]:hidden",
  mixed: "[@container_titlebar_(max-width:67rem)]:hidden",
  source: "[@container_titlebar_(max-width:58rem)]:hidden",
  model: "[@container_titlebar_(max-width:52rem)]:hidden",
  modelIcon: "hidden [@container_titlebar_(max-width:52rem)]:block",
  arrow: "[@container_titlebar_(max-width:52rem)]:hidden",
} as const;

/** What a take records and the speech model, each a menu that switches it: on the title bar of every
 *  page, before AI 润色. 设置 › 通用与外观 takes the pill away (`titleBarSwitches`). */
export function QuickSwitches() {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const { source } = useTakeSource();
  const engine = engineReadout(state.engines, i18n);
  const button = cx(
    "inline-flex min-w-0 items-center gap-1.5 rounded-pill px-2 font-medium whitespace-nowrap text-fg transition-colors hover:bg-inset",
    CHIP_SIZE.button,
    CHIP_SIZE.text,
  );
  const arrow = (
    <Icon name="chevronDown" size={12} className={cx("shrink-0 text-fg-subtle", LEAVES.arrow)} />
  );
  return (
    <div
      role="group"
      aria-label={t("shell.quickSwitches")}
      data-testid="quick-switches"
      data-size="regular"
      className={CHIP}>
      <RecordingSourceMenu
        align="end"
        className="shrink-0"
        data-testid="title-bar-mic"
        triggerClassName={button}
        trigger={
          <>
            {[SOURCE_ICONS[source]].flat().map((name) => (
              <Icon
                key={name}
                name={name}
                size={CHIP_SIZE.icon}
                className="shrink-0 text-fg-muted"
              />
            ))}
            <span
              data-testid="quick-source-name"
              className={source === "mixed" ? LEAVES.mixed : LEAVES.source}>
              {t(`recordingSource.home.${source}`)}
            </span>
            {arrow}
          </>
        }
      />
      <span aria-hidden="true" className={CHIP_RULE} />
      {/* Gives way before the title does, down to the start of the name. */}
      <span
        data-testid="quick-model-slot"
        className={cx(
          // At least the padding, the lamp, a few letters and the arrow.
          "grid shrink-[999] grid-cols-[minmax(calc(3em+1.75rem+18px),auto)]",
          LEAVES.slot,
          CHIP_SIZE.text,
        )}>
        <SpeechModelMenu
          align="end"
          data-testid="title-bar-speech"
          triggerClassName={button}
          trigger={
            <>
              {engine.lamp !== undefined && <Lamp tone={engine.lamp} size={6} />}
              <Icon
                name="cpu"
                size={CHIP_SIZE.icon}
                className={cx("shrink-0 text-fg-muted", LEAVES.modelIcon)}
              />
              <span
                data-testid="quick-model-name"
                className={cx("max-w-[14em] min-w-0 truncate", LEAVES.model)}>
                {engine.value}
              </span>
              {engine.badge !== undefined && (
                <span
                  data-testid="title-bar-readout-badge"
                  className={cx(
                    "shrink-0 rounded-6 bg-inset px-1 text-caption leading-normal text-fg-muted",
                    LEAVES.badge,
                  )}>
                  {engine.badge}
                </span>
              )}
              {arrow}
            </>
          }
        />
      </span>
    </div>
  );
}
