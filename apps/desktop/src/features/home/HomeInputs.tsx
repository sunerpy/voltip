import { RECORDING_SOURCES, activeDictionary } from "@voltip/shared";
import { Button, Icon, Menu, buttonClass, cx, useI18n, useUiState } from "@voltip/ui";
import { useRouter } from "../../app/router";
import { ProfilePicker } from "../../pages/dictionary/ProfilePicker";
import { SOURCE_ICONS, type RecordingSourceState, useTakeSource } from "../audio/RecordingSource";

/** The source of the current take, and the dictionary for the next one. Selecting a source
 *  keeps the other recording settings. The title bar's device picker is optional. */
export function HomeInputs({
  source,
  locked,
  live,
}: {
  source: RecordingSourceState;
  locked: boolean;
  live: boolean;
}) {
  const state = useUiState();
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { source: current } = useTakeSource();
  const available = source.outputs !== undefined && source.unavailable === undefined;
  const label = t("home.guide.source");
  const name = t(`recordingSource.home.${current}`);
  const icons = SOURCE_ICONS[current];
  const book = activeDictionary(state, t);
  return (
    <div className="home-inputs" data-live={live || undefined}>
      <div className="home-choice">
        <span>{label}</span>
        {/* A system shortcut can start a take with this menu still open. Remount when locked
            to release the menu's Escape handler as soon as the take needs it. */}
        <Menu
          key={locked ? "locked" : "ready"}
          data-testid="home-recording-source"
          label={label}
          triggerLabel={`${label} · ${name}`}
          title={live ? t("switchers.source.busy") : name}
          disabled={locked}
          triggerClassName={cx(buttonClass("outline", "sm"), "home-source-button")}
          trigger={
            <>
              {(typeof icons === "string" ? [icons] : icons).map((icon) => (
                <Icon key={icon} name={icon} size={15} />
              ))}
              <span className="truncate">{name}</span>
              <Icon name="chevronDown" size={14} />
            </>
          }
          onOpen={source.reload}
          sections={[
            {
              items: RECORDING_SOURCES.map((id) => ({
                kind: "radio",
                id,
                label: t(`recordingSource.home.${id}`),
                checked: current === id,
                disabled: id !== "microphone" && !available,
                ...(id !== "microphone" && source.unavailable !== undefined
                  ? { title: source.unavailable }
                  : {}),
              })),
            },
          ]}
          onSelect={(id) => {
            const next = RECORDING_SOURCES.find((value) => value === id);
            if (next !== undefined && next !== current) source.setSource(next);
          }}
        />
      </div>
      {(state.dictionary_profiles?.profiles.length ?? 1) > 1 ? (
        <ProfilePicker compact />
      ) : (
        <div className="home-choice">
          <span>{t("dictionary.profiles.active")}</span>
          <Button
            variant="outline"
            size="sm"
            icon="book"
            title={book}
            aria-label={`${t("dictionary.profiles.manage")} · ${book}`}
            data-testid="home-dictionary"
            onClick={() => navigate({ name: "dictionary" })}>
            <span className="truncate" data-user-text>
              {book}
            </span>
            <Icon name="chevronRight" size={14} />
          </Button>
        </div>
      )}
    </div>
  );
}
