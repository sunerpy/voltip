import { SettingDetails } from "./SettingDetails";
import {
  OVERLAY_COLORS,
  OVERLAY_FIXED_WAVES,
  OVERLAY_WAVES,
  type OverlayLayout,
  type OverlayPlacement,
  type OverlayStyle,
  type OverlayStyleRow,
  type OverlayWave,
  type ThemeId,
  defaultOverlayStyle,
  overlayStyleRows,
  overlayStyleSchema,
  settingValues,
} from "@voltip/shared";
import {
  Button,
  Icon,
  Input,
  LevelWave,
  type LevelHistory,
  Popover,
  PreviewTiles,
  Segmented,
  SettingsLinkRow,
  SettingsPart,
  SettingsRows,
  StatusRow,
  type WaveMode,
  exampleMoment,
  isDarkTheme,
  moveInRadioGroup,
  overlayTheme,
  useBackend,
  useExampleLevels,
  useI18n,
  useReducedMotion,
  useUiState,
  waveAccent,
  waveColorOf,
} from "@voltip/ui";
import { type CSSProperties, type FormEvent, useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { useAppearance } from "../../app/appearance";
import { useRouter } from "../../app/router";
import { OverlayPreview, type PreviewKind } from "../../features/overlay/OverlayPreview";
import { useOverlayMovable } from "../../features/overlay/usePillDrag";

const STILL = exampleMoment();

const PICTURE_BARS = [5, 8, 4, 9, 6, 8, 4] as const;

/** The capsule in a layout's picture; `joined` to the text, it has no edge of its own. */
function PictureCapsule({ joined = false }: { joined?: boolean }) {
  return (
    <span
      className={`flex h-4 items-center justify-center gap-[2px] rounded-full px-2.5 ${joined ? "" : "pill-glass shadow-pill"}`}>
      {PICTURE_BARS.map((height, i) => (
        <span
          key={`${i}-${height}`}
          className="w-[2px] rounded-full bg-fn-talk"
          style={{ height }}
        />
      ))}
    </span>
  );
}

const PICTURE_HUE: CSSProperties & Record<"--pill-hue", string> = {
  "--pill-hue": "var(--fn-talk)",
};

/** What each choice is made of, in the size of a tile. */
function LayoutPicture({ layout }: { layout: OverlayLayout }) {
  return (
    <span
      aria-hidden
      style={PICTURE_HUE}
      className="app-canvas pill-tokens flex h-[92px] w-full flex-col items-center justify-end gap-1.5 p-3 [background-attachment:scroll]">
      {layout !== "minimal" && (
        <span
          className={`flex w-24 flex-col gap-1.5 rounded-[8px] pill-glass px-2.5 pt-2 shadow-pill ${layout === "panel" ? "pb-1" : "pb-2"}`}>
          <span className="h-1 w-full rounded-pill bg-fg-subtle" />
          <span className="h-1 w-3/5 rounded-pill bg-led-off" />
          {layout === "panel" && <PictureCapsule joined />}
        </span>
      )}
      {layout !== "panel" && <PictureCapsule />}
    </span>
  );
}

/** A waveform on the pill's own ground, moving while it is looked at. */
function WavePicture({
  ready,
  wave,
  look,
  mode,
  theme,
  history,
}: {
  ready: boolean;
  wave: OverlayWave;
  look: OverlayStyle;
  mode: WaveMode;
  theme: ThemeId;
  /** Without one it stands still. */
  history?: LevelHistory;
}) {
  return (
    <span aria-hidden data-theme={theme} className="flex w-full">
      <span
        className={`flex h-[64px] w-full items-center justify-center bg-float ${look.surface === "ink" ? "pill-ink-tokens" : ""}`}>
        {ready && (
          <LevelWave
            wave={wave}
            mode={mode}
            color={waveColorOf(look.color)}
            theme={theme}
            width={92}
            height={30}
            label={null}
            {...(history === undefined ? STILL : { history })}
          />
        )}
      </span>
    </span>
  );
}

/** What stands for a colour: the colour the waveform takes in it, or the three modes'. */
function swatchStyle(color: string, theme: ThemeId): CSSProperties {
  const accent = waveAccent(waveColorOf(color), isDarkTheme(theme) ? "dark" : "light");
  return {
    background:
      accent ??
      "conic-gradient(var(--fn-talk) 0 33.3%, var(--fn-translate) 0 66.6%, var(--fn-ask) 0)",
  };
}

/** `#rrggbb` from what was typed, with or without the `#`, in either case; `undefined` for
 *  anything else. */
export function ownColor(typed: string): string | undefined {
  const digits = typed.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(digits)) return `#${digits}`;
  return /^[0-9a-f]{3}$/.test(digits) ? `#${digits.replaceAll(/./g, "$&$&")}` : undefined;
}

/** The panel of 自定义颜色: the system's own picker and the code, either of which fills the other. */
function OwnColor({ from, onUse }: { from: string; onUse: (color: string) => void }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState(from);
  const [refused, setRefused] = useState(false);
  const color = ownColor(typed);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (color === undefined) setRefused(true);
    else onUse(color);
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <div className="flex items-start gap-2">
        <Input
          label={t("settings.appearance.overlayStyle.own.field")}
          className="w-0 min-w-0 flex-1"
          mono
          value={typed}
          placeholder="#RRGGBB"
          spellCheck={false}
          autoComplete="off"
          maxLength={7}
          error={refused ? t("settings.appearance.overlayStyle.own.invalid") : undefined}
          onChange={(e) => {
            setTyped(e.target.value);
            setRefused(false);
          }}
        />
        <label className="flex shrink-0 flex-col gap-1 text-aux whitespace-nowrap text-fg-muted">
          {t("settings.appearance.overlayStyle.own.pick")}
          <input
            type="color"
            value={color ?? from}
            onChange={(e) => {
              setTyped(e.target.value);
              setRefused(false);
            }}
            className="h-control w-full min-w-12 cursor-pointer rounded-control border border-field-edge bg-field p-1"
          />
        </label>
      </div>
      <p className="text-fg-muted">{t("settings.appearance.overlayStyle.own.help")}</p>
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="primary">
          {t("settings.appearance.overlayStyle.own.use")}
        </Button>
      </div>
    </form>
  );
}

/** The named colours, the one of the user's own while it is in use, and 自定义颜色. */
function ColorSwatches({
  row,
  color,
  theme,
  onColor,
}: {
  row: OverlayStyleRow;
  color: string;
  /** The overlay's own, which the page's may not be. */
  theme: ThemeId;
  onColor: (color: string) => void;
}) {
  const { t } = useI18n();
  const own = (OVERLAY_COLORS as readonly string[]).includes(color) ? undefined : color;
  // The last one of the user's own stays at hand while the page is open.
  const [last, setLast] = useState(own);
  if (own !== undefined && own !== last) setLast(own);
  const accent = waveAccent(waveColorOf("blue"), isDarkTheme(theme) ? "dark" : "light") ?? "";
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
      <div
        role="radiogroup"
        aria-label={t(row.label)}
        onKeyDown={moveInRadioGroup}
        className="flex flex-wrap gap-x-5 gap-y-3">
        {row.options.map(({ value, label }) => {
          const chosen = value === color;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={chosen}
              tabIndex={chosen ? 0 : -1}
              onClick={() => {
                onColor(value);
              }}
              className="group flex min-w-14 flex-col items-center gap-1.5 rounded-control">
              <span
                className={`flex size-9 items-center justify-center rounded-full border-2 transition-colors ${chosen ? "border-accent-text" : "border-transparent group-hover:border-line"}`}>
                <span
                  aria-hidden
                  data-theme={theme}
                  className="size-6 rounded-full"
                  style={swatchStyle(value, theme)}
                />
              </span>
              <span
                className={`text-aux ${chosen ? "font-medium text-accent-text" : "text-fg-muted"}`}>
                {label}
              </span>
            </button>
          );
        })}
      </div>
      <Popover
        fields
        align="end"
        label={t("settings.appearance.overlayStyle.own.open")}
        data-testid="overlay-own-color"
        triggerClassName="group flex min-w-14 flex-col items-center gap-1.5 rounded-control"
        trigger={
          <>
            <span className="flex size-9 items-center justify-center rounded-full border border-line bg-float text-fg-muted transition-colors group-hover:border-fg-subtle group-hover:text-fg">
              <Icon name="plus" size={16} />
            </span>
            <span className="text-aux text-fg-muted">
              {t("settings.appearance.overlayStyle.own.open")}
            </span>
          </>
        }>
        {(close) => (
          <OwnColor
            from={last ?? accent}
            onUse={(next) => {
              onColor(next);
              close();
            }}
          />
        )}
      </Popover>
    </div>
  );
}

/** The pictures reserve their full space and the radios always work. Draw once the preview
 *  approaches the scroll area, or right away when tabbing or jumping to a setting. Keep the
 *  pictures on the way back and stop feeding the example while it is out of sight. */
function usePreviews() {
  const [phase, setPhase] = useState<"cold" | "playing" | "paused">(
    typeof IntersectionObserver === "undefined" ? "playing" : "cold",
  );
  const box = useCallback((target: HTMLDivElement | null) => {
    if (target === null || typeof IntersectionObserver === "undefined") return undefined;
    const root = target.closest('[role="tabpanel"]');
    // The observer runs after paint. A tall viewport or jumping by a whole screen can
    // bypass its lead-in. Stop checking on scroll as soon as the pictures are prepared.
    const visible = () => {
      const { top, bottom } = target.getBoundingClientRect();
      return bottom > 0 && top < window.innerHeight;
    };
    const jump = () => {
      if (!visible()) return;
      root?.removeEventListener("scroll", jump);
      flushSync(() => setPhase("playing"));
    };
    if (visible()) setPhase("playing");
    else root?.addEventListener("scroll", jump, { passive: true });
    const observer = new IntersectionObserver(
      (entries) => {
        const near = entries.at(-1)?.isIntersecting;
        if (near) root?.removeEventListener("scroll", jump);
        setPhase((current) => (near ? "playing" : current === "cold" ? "cold" : "paused"));
      },
      { root, rootMargin: "240px 0px" },
    );
    observer.observe(target);
    return () => {
      root?.removeEventListener("scroll", jump);
      observer.disconnect();
    };
  }, []);
  return { box, phase, show: () => setPhase("playing") };
}

/** 悬浮窗: what the pill looks like, over a preview that is the pill itself, and where it shows, or
 *  that it does not. The placement is a core setting: the desktop shell places (or hides) the
 *  window. Choosing one also clears the place the pill was dragged to (docs/dictation.md §38). */
export function OverlayPart() {
  const { backend } = useBackend();
  const state = useUiState();
  const { settings } = state;
  const i18n = useI18n();
  const { t } = i18n;
  const { navigate } = useRouter();
  const { resolvedTheme } = useAppearance();
  const movable = useOverlayMovable(backend);
  const still = useReducedMotion();
  const previews = usePreviews();
  const voice = useExampleLevels(previews.phase === "playing");
  const [kind, setKind] = useState<PreviewKind>("dictation");
  const dragged = settings.overlay !== "off" && settings.overlay_position !== undefined;
  const style = settings.overlay_style ?? defaultOverlayStyle();
  const theme = overlayTheme(resolvedTheme, style.surface);
  const mode: WaveMode = kind === "dictation" ? "talk" : kind;
  const setOverlay = (placement: OverlayPlacement) => {
    void backend.invoke("settings_set_overlay", { placement });
  };
  // docs/dictation.md §39.6: the look is saved as a whole.
  const setStyle = (field: keyof OverlayStyle, value: string) => {
    void backend.invoke("settings_set_overlay_style", {
      style: overlayStyleSchema.parse({ ...style, [field]: value }),
    });
  };
  const rows = overlayStyleRows(style, t);
  const color = rows.find((row) => row.field === "color");
  return (
    <SettingsPart id="overlay" title={t("settings.part.overlay")}>
      <div ref={previews.box} onFocusCapture={previews.show} className="flex flex-col gap-4">
        <OverlayPreview
          prepared={previews.phase !== "cold"}
          look={style}
          theme={theme}
          placement={settings.overlay}
          kind={kind}
          onKind={setKind}
          history={voice}
        />
        <SettingsRows>
          <SettingDetails
            icon="grid"
            value={t(`settings.appearance.overlayStyle.layouts.${style.layout}`)}
            help={t(`settings.appearance.overlayStyle.layoutHelp.${style.layout}`)}
            title={t("settings.appearance.overlayStyle.layout")}
            anchor="overlay_layout">
            <PreviewTiles<OverlayLayout>
              label={t("settings.appearance.overlayStyle.layout")}
              min={170}
              value={style.layout}
              onChange={(layout) => {
                setStyle("layout", layout);
              }}
              options={(["split", "panel", "minimal"] as const).map((value) => ({
                value,
                name: t(`settings.appearance.overlayStyle.layouts.${value}`),
                description: t(`settings.appearance.overlayStyle.layoutHelp.${value}`),
                caption:
                  value === defaultOverlayStyle().layout
                    ? t("settings.appearance.defaultCaption")
                    : undefined,
              }))}
              preview={(layout) => <LayoutPicture layout={layout} />}
            />
          </SettingDetails>
          <SettingDetails
            icon="wave"
            value={t(`settings.appearance.overlayStyle.waves.${style.wave}`)}
            title={t("settings.appearance.overlayStyle.wave")}
            help={t("settings.appearance.overlayStyle.waveHelp")}
            anchor="overlay_wave">
            <PreviewTiles<OverlayWave>
              label={t("settings.appearance.overlayStyle.wave")}
              // Seven to a group: one row of them, or four and three.
              columns="grid-cols-4 @min-[56rem]:grid-cols-7"
              value={style.wave}
              onChange={(wave) => {
                setStyle("wave", wave);
              }}
              options={OVERLAY_WAVES.map((value) => ({
                value,
                name: t(`settings.appearance.overlayStyle.waves.${value}`),
                caption:
                  value === defaultOverlayStyle().wave
                    ? t("settings.appearance.defaultCaption")
                    : undefined,
                group: t(
                  `settings.appearance.overlayStyle.waveGroups.${OVERLAY_FIXED_WAVES.includes(value) ? "own" : "color"}`,
                ),
              }))}
              preview={(wave, playing) => (
                <WavePicture
                  ready={previews.phase !== "cold"}
                  wave={wave}
                  look={style}
                  mode={mode}
                  theme={theme}
                  history={playing && !still ? voice : undefined}
                />
              )}
            />
          </SettingDetails>
          {color !== undefined && (
            <SettingDetails
              icon="palette"
              value={color.options.find((o) => o.value === style.color)?.label}
              title={t(color.label)}
              help={t("settings.appearance.overlayStyle.colorHelp")}
              anchor="overlay_color">
              <ColorSwatches
                row={color}
                color={style.color}
                theme={theme}
                onColor={(value) => {
                  setStyle("color", value);
                }}
              />
            </SettingDetails>
          )}
        </SettingsRows>
      </div>
      <SettingsRows>
        <StatusRow
          icon="pin"
          anchor="overlay"
          label={t("settings.appearance.overlay")}
          help={t(
            movable ? "settings.appearance.overlayHelpMovable" : "settings.appearance.overlayHelp",
          )}>
          <Segmented<OverlayPlacement | "custom">
            label={t("settings.appearance.overlay")}
            value={dragged ? "custom" : settings.overlay}
            onChange={(placement) => {
              if (placement !== "custom") setOverlay(placement);
            }}
            options={[
              { value: "off", label: t("settings.appearance.overlayOff") },
              { value: "top", label: t("settings.appearance.overlayTop") },
              { value: "bottom", label: t("settings.appearance.overlayBottom") },
              // docs/dictation.md §38: only while the pill sits where it was dragged.
              ...(dragged
                ? [{ value: "custom" as const, label: t("settings.appearance.overlayCustom") }]
                : []),
            ]}
          />
        </StatusRow>
        {rows
          .filter(({ field }) => field === "surface" || field === "size" || field === "text")
          .map(({ field, label, options }) => (
            <StatusRow
              icon={field === "surface" ? "palette" : field === "size" ? "maximize" : "text"}
              key={field}
              anchor={`overlay_${field}`}
              label={t(label)}>
              <Segmented
                label={t(label)}
                options={options}
                value={style[field]}
                onChange={(value) => {
                  setStyle(field, value);
                }}
              />
            </StatusRow>
          ))}
        {/* Whether, and how long, a result stays is set where the writing is (说话 › 写入方式). */}
        <SettingsLinkRow
          icon="clock"
          label={t("settings.dictation.doneDwellLabel")}
          value={settingValues.doneDwell(state, i18n)}
          onOpen={() => {
            navigate({ name: "settings", section: "speak", anchor: "done_dwell" });
          }}
        />
      </SettingsRows>
    </SettingsPart>
  );
}
