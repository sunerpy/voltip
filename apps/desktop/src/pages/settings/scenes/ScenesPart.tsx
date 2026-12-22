import { MAX_SCENES, type Scene, enabledOf } from "@voltip/shared";
import {
  Button,
  SceneCards,
  SceneEditor,
  SettingsLinkRow,
  SettingsPart,
  SettingsRows,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useCallback, useState } from "react";
import { useRouter } from "../../../app/router";

/** 设置 › AI 与模型 › 场景 (docs/frontend.md §4): the scenes in matching order (docs/dictation.md §18;
 *  `state.scenes`, the cards and the editor shared with the phone in `@voltip/ui`). What goes to AI
 *  polish as context is under 隐私与数据. The core owns the scenes; every change comes back as a
 *  `scenes` event. */
export function ScenesPart() {
  const { t } = useI18n();
  const state = useUiState();
  const own = state.scenes.filter((s) => s.builtin === undefined).length;
  // `{}` is a new scene, `{ scene }` an existing one; the dialog's `onClose` stays stable.
  const [editing, setEditing] = useState<{ scene?: Scene } | undefined>(undefined);
  const closeEditor = useCallback(() => {
    setEditing(undefined);
  }, []);

  return (
    <>
      <SettingsPart
        id="scenes"
        title={t("settings.scenes.title")}
        description={t("settings.scenes.lede")}
        anchor="scenes"
        data-testid="scene-list"
        aside={
          <Button
            size="sm"
            variant="primary"
            icon="plus"
            disabled={own >= MAX_SCENES}
            onClick={() => {
              setEditing({});
            }}>
            {t("settings.scenes.add")}
          </Button>
        }>
        <SceneCards
          onEdit={(scene) => {
            setEditing({ scene });
          }}
        />
        <div className="tabular-nums text-caption text-fg-subtle">
          {t("settings.scenes.footnote", { limit: MAX_SCENES })}
        </div>
      </SettingsPart>

      {editing !== undefined && (
        <SceneEditor key={editing.scene?.id ?? "new"} scene={editing.scene} onClose={closeEditor} />
      )}
    </>
  );
}

/** 设置 › AI 与模型 › 词典与规则: the ways to the 词典 and 规则 pages with how much of each is on, and
 *  in which order a take passes through them (docs/dictation.md §16). */
export function WordsPart() {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  return (
    <SettingsPart id="words" title={t("settings.part.words")}>
      <SettingsRows>
        <SettingsLinkRow
          label={t("page.title.dictionary")}
          help={t("settings.words.dictionaryHelp")}
          value={enabledOf(state.dictionary, i18n)}
          data-testid="scenes-dictionary"
          onOpen={() => {
            navigate({ name: "dictionary" });
          }}
        />
        <SettingsLinkRow
          label={t("settings.words.rules")}
          help={t("settings.words.rulesHelp")}
          value={enabledOf(state.rules, i18n)}
          data-testid="scenes-rules"
          onOpen={() => {
            navigate({ name: "rules" });
          }}
        />
      </SettingsRows>
      <p className="text-aux leading-normal text-fg-muted">{t("settings.words.order")}</p>
    </SettingsPart>
  );
}
