import {
  type OverlayPlacement,
  type OverlayStyle,
  type TakeKind,
  type ThemeId,
  type UiState,
  livePreviewTag,
  recognitionName,
} from "@voltip/shared";
import {
  type LevelHistory,
  Pill,
  type PillProps,
  Segmented,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { takeLanguage } from "../../pages/Overlay";

/** What the preview can show: the three things a take is for. */
export const PREVIEW_KINDS = ["dictation", "translate", "ask"] as const satisfies TakeKind[];
export type PreviewKind = (typeof PREVIEW_KINDS)[number];

const LINES = [92, 78, 86, 64, 90, 72, 83, 58, 76] as const;
const CODE = [
  [18, 30],
  [30, 22, 26],
  [12, 40],
  [16, 24, 30],
  [44],
  [22, 34],
  [14, 20, 28],
  [36],
  [20, 26],
] as const;
const CODE_TINT = ["bg-fn-translate-soft", "bg-fn-talk-soft", "bg-fn-ask-soft"] as const;

/** Two windows side by side, a page of text and a page of code, for the pill to float over. */
function Grounds() {
  return (
    <div className="absolute inset-0 flex">
      <div data-theme="light" className="flex flex-1 flex-col gap-3 bg-raised p-6">
        {LINES.map((width, i) => (
          <span
            key={`${i}-${width}`}
            className="h-1.5 shrink-0 rounded-pill bg-led-off"
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
      <div data-theme="dark" className="flex flex-1 flex-col gap-3 bg-raised p-6">
        {CODE.map((words, i) => (
          <span key={`${i}-${words.join()}`} className="flex shrink-0 gap-2">
            {words.map((width, k) => (
              <span
                key={`${k}-${width}`}
                className={`h-1.5 rounded-pill ${CODE_TINT[(i + k) % CODE_TINT.length] ?? ""}`}
                style={{ width: `${width}%` }}
              />
            ))}
          </span>
        ))}
      </div>
    </div>
  );
}

const nothing = (): void => undefined;

/** The take the preview is in the middle of, in the words of the real one. */
function useExampleTake(kind: PreviewKind): Partial<PillProps> {
  const { t, locale } = useI18n();
  const { settings, engines }: Pick<UiState, "settings" | "engines"> = useUiState();
  const text = `settings.appearance.overlayStyle.preview.${kind}` as const;
  const from = engines.preview_source;
  // docs/dictation.md §11.10: whether the words shown are the take's text or a preview of it. A
  // translation and the assistant take the whole recording, but for a realtime model's stream.
  const streaming =
    from !== undefined &&
    from === engines.live_source &&
    (from === "stream" || (kind === "dictation" && engines.effective_output_mode !== "whole_take"));
  return {
    kind,
    tag: kind === "dictation" ? undefined : t(`takeKind.${kind}`),
    source: t("recordingSource.home.microphone"),
    mode: recognitionName(engines.asr_provider, locale),
    language: kind === "translate" ? { label: takeLanguage(settings, t).label } : undefined,
    target: kind === "ask" ? t("ui.pill.aboutSelection") : undefined,
    live: {
      committed: t(`${text}.committed`),
      current: t(`${text}.current`),
      provisional: from !== undefined && !streaming,
      tag:
        from === undefined
          ? ""
          : livePreviewTag(
              { source: from, provider: engines.preview_provider, streaming },
              { recognition: engines.asr_provider, locale },
            ),
    },
  };
}

/** The pill as the choices make it, in the middle of a take, over a light and a dark window: the
 *  same component the overlay window shows. It is a picture: nothing in it can be pressed. */
export function OverlayPreview({
  look,
  theme,
  placement,
  kind,
  onKind,
  history,
  prepared,
}: {
  look: OverlayStyle;
  /** The theme the pill is drawn in. */
  theme: ThemeId;
  placement: OverlayPlacement;
  kind: PreviewKind;
  onKind: (kind: PreviewKind) => void;
  history: LevelHistory;
  /** The controls and the reserved height are always present. Only the picture waits. */
  prepared: boolean;
}) {
  const { t } = useI18n();
  const take = useExampleTake(kind);
  const top = placement === "top";
  return (
    <div
      className="relative isolate h-[268px] overflow-hidden rounded-panel border border-panel-edge shadow-panel"
      role="group"
      aria-label={t("settings.appearance.overlayStyle.preview.label")}
      data-testid="overlay-preview">
      {prepared && (
        <div aria-hidden className="contents">
          <Grounds />
        </div>
      )}
      {prepared && (
        <div
          inert
          aria-hidden
          data-theme={theme}
          data-testid="overlay-preview-pill"
          className={`absolute inset-x-2 flex justify-center ${top ? "top-5" : "bottom-5"}`}>
          <Pill
            {...take}
            state="listening"
            look={look}
            theme={theme}
            grows={top ? "down" : "up"}
            readout="00:12"
            history={history}
            onStop={nothing}
            onCancel={nothing}
          />
        </div>
      )}
      <Segmented<PreviewKind>
        size="sm"
        label={t("settings.appearance.overlayStyle.preview.kind")}
        value={kind}
        onChange={onKind}
        options={PREVIEW_KINDS.map((value) => ({
          value,
          label: t(`settings.appearance.overlayStyle.preview.kinds.${value}`),
        }))}
        className={`absolute right-3 ${top ? "bottom-3" : "top-3"}`}
      />
    </div>
  );
}
