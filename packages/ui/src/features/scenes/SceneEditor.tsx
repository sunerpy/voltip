import {
  type AppRef,
  profileChoices,
  MAX_SCENE_PROMPT_CHARS,
  OUTPUT_LANGUAGE_SOURCE,
  type Scene,
  type SceneEditorDraft,
  type SceneEditorProblems,
  addSceneApp,
  addSceneKeyword,
  errorText,
  hasSceneProblems,
  isStreamingOutputMode,
  joinSentences,
  normalizeAppId,
  realtimeStreamsNow,
  sceneDraftOf,
  sceneEditorDraftFrom,
  sceneEditorProblems,
  sceneLabel,
  sceneLanguageChoices,
  sceneOutputLanguageChoices,
  sceneOutputModeChoices,
  scenePresetChoices,
  scenePromptChars,
  sceneRefineChoices,
  sceneScriptChoices,
  standInTakesWhole,
  standsInForBuiltIn,
  wholeTakeModelInUse,
} from "@voltip/shared";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Button } from "../../components/Button";
import { Chip } from "../../components/Chip";
import { Dialog } from "../../components/Dialog";
import { IconButton } from "../../components/IconButton";
import { Input, Textarea } from "../../components/Input";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n/I18nProvider";
import { SceneDictionaries } from "../vocabulary/DictionaryOrder";
import { useFeatureShell } from "../shell";

export interface SceneEditorProps {
  /** The scene being edited; absent for a new one. */
  scene?: Scene;
  onClose: () => void;
  /** Whether scenes are matched by the application in front (the desktop). The phone picks a
   *  scene by hand (user decision 2026-10-01), so its editor has no applications or title
   *  keywords. */
  matchApps?: boolean;
  /** Whether the output modes are offered: the phone copies every result, with no streaming model
   *  and no window to type into. */
  outputModes?: boolean;
}

/** A removable chip: the user's text (an app id or a title keyword) and an ✕ button. */
function RemovableChip({
  text,
  label,
  mono,
  onRemove,
}: {
  text: string;
  label: string;
  mono: boolean;
  onRemove: () => void;
}) {
  return (
    <li className="inline-flex h-7 items-center gap-0.5 rounded-control bg-surface pr-0.5 pl-2.5 text-aux text-fg hairline">
      <span className={mono ? "mono" : undefined} data-user-text>
        {text}
      </span>
      <IconButton icon="x" label={label} onClick={onRemove} />
    </li>
  );
}

/** Enter adds what was typed (and never submits anything else). */
function onEnter(add: () => void) {
  return (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    add();
  };
}

/** Creates or edits one scene (docs/dictation.md §18.1): the name, the apps (typed ids or picked
 *  from 最近的应用, which is `recent_apps` over the history) and the window-title keywords where
 *  scenes are matched, every override with its 跟随全局 default, and the extra instruction for the
 *  AI. The instant checks are
 *  local; the core validates the draft again on `scenes_add` / `scenes_update` and a refusal is
 *  shown here, the dialog staying open. */
export function SceneEditor({
  scene,
  onClose,
  matchApps = true,
  outputModes = true,
}: SceneEditorProps) {
  const { backend } = useBackend();
  const shell = useFeatureShell();
  const { t, locale } = useI18n();
  const state = useUiState();
  const presets = state.presets;
  const promptId = useId();
  const [draft, setDraft] = useState<SceneEditorDraft>(() => sceneEditorDraftFrom(scene));
  const [appInput, setAppInput] = useState("");
  const [keywordInput, setKeywordInput] = useState("");
  const [recent, setRecent] = useState<AppRef[] | undefined>(undefined);
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!matchApps) return;
    let alive = true;
    backend.recentApps().then(
      (apps) => {
        if (alive) setRecent(apps);
      },
      () => {
        if (alive) setRecent([]);
      },
    );
    return () => {
      alive = false;
    };
  }, [backend, matchApps]);

  // A built-in scene (§18.10) keeps its name and may list no application.
  const builtin = scene?.builtin !== undefined;
  const problems = sceneEditorProblems(
    draft,
    state.scenes.filter((s) => s.id !== scene?.id),
    t,
    { builtin, needApps: matchApps },
  );
  const shown = (p: SceneEditorProblems[keyof SceneEditorProblems]) =>
    p !== undefined && (attempted || !p.missing) ? p.text : undefined;
  const update = (patch: Partial<SceneEditorDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setSaveError(undefined);
  };
  const commitApp = () => {
    if (appInput.trim().length === 0) return;
    update({ apps: addSceneApp(draft.apps, appInput) });
    setAppInput("");
  };
  const commitKeyword = () => {
    if (keywordInput.trim().length === 0) return;
    update({ keywords: addSceneKeyword(draft.keywords, keywordInput) });
    setKeywordInput("");
  };
  const toggleRecent = (app: AppRef) => {
    const id = normalizeAppId(app.id);
    update({
      apps: draft.apps.includes(id)
        ? draft.apps.filter((a) => a !== id)
        : addSceneApp(draft.apps, id),
    });
  };
  const invalidBooks =
    matchApps &&
    draft.dictionaryIds !== undefined &&
    (draft.dictionaryIds.length === 0 ||
      draft.dictionaryIds.some((id) => !profileChoices(state).some((p) => p.id === id)));
  const save = async () => {
    setAttempted(true);
    if (hasSceneProblems(problems) || invalidBooks) return;
    const payload = sceneDraftOf(draft);
    try {
      if (scene === undefined) await backend.invoke("scenes_add", { scene: payload });
      else await backend.invoke("scenes_update", { id: scene.id, scene: payload });
      // A built-in scene's stored name is its category (`chat`): it is shown by its label.
      shell.notify(
        t("sceneEditor.saved", {
          name: builtin && scene !== undefined ? sceneLabel(scene, locale) : payload.name,
        }),
      );
      onClose();
    } catch (e) {
      setSaveError(errorText(e));
    }
  };
  const restore = () => {
    if (scene === undefined) return;
    const name = sceneLabel(scene, locale);
    shell.confirm({
      title: t("sceneEditor.restoreTitle", { name }),
      body: t("sceneEditor.restoreBody"),
      confirmLabel: t("sceneEditor.restore"),
      tone: "primary",
      onConfirm: () => {
        backend.invoke("scenes_restore", { id: scene.id }).then(
          () => {
            shell.notify(t("sceneEditor.restored", { name }));
            onClose();
          },
          (e: unknown) => {
            setSaveError(errorText(e));
          },
        );
      },
    });
  };
  // docs/dictation.md §12, §18.4: what the scene's output mode does with these engines — a
  // streaming mode runs whole while nothing recognises the take as it is spoken or a fallback
  // model taking whole recordings stands in (§3.5); 整段输出 on a realtime model runs as 边说边识别
  // (§11.9); 边说边输入 is never polished, so the polish the scene sets, or follows, has no effect
  // there (said when the scene sets one of the two).
  const engines = state.engines;
  // docs/dictation.md §10.10: on a local model that takes whole recordings only, every take runs
  // whole, a scene's too.
  const wholeTakeModel = wholeTakeModelInUse(engines, state.models);
  const streamingNotReady =
    draft.outputMode !== "" &&
    isStreamingOutputMode(draft.outputMode) &&
    (!engines.live_ready || wholeTakeModel);
  const streamed = draft.outputMode === "whole_take" && realtimeStreamsNow(engines);
  const liveInject =
    draft.outputMode === "live_inject"
      ? engines.live_ready && !wholeTakeModel
      : draft.outputMode === "" && engines.effective_output_mode === "live_inject";
  const polishes =
    draft.refine === "on" || (draft.refine === "" && state.settings.engines.refine_enabled);
  const polishDropped =
    liveInject && polishes && (draft.outputMode === "live_inject" || draft.refine === "on");
  // docs/dictation.md §21.7: the output language is written by the polish; without it the scene's
  // language has no effect (said when the scene sets one).
  const translationDropped =
    !polishes &&
    draft.outputLanguage.trim() !== "" &&
    draft.outputLanguage.trim() !== OUTPUT_LANGUAGE_SOURCE;
  const chars = scenePromptChars(draft.prompt);

  return (
    <Dialog
      open
      title={scene === undefined ? t("sceneEditor.titleNew") : t("sceneEditor.titleEdit")}
      width={640}
      onClose={onClose}
      actions={
        <>
          {builtin && (
            <Button
              size="sm"
              variant="ghost"
              icon="refresh"
              className="mr-auto"
              data-testid="scene-restore"
              onClick={restore}>
              {t("sceneEditor.restore")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            keys="Ctrl S"
            disabled={invalidBooks}
            onClick={() => {
              void save();
            }}>
            {t("common.save")}
          </Button>
        </>
      }>
      <div
        className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1"
        data-testid="scene-editor"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void save();
          }
        }}>
        {builtin && scene !== undefined ? (
          // The stored name is the category; the interface names it in its own language.
          <Input
            label={t("sceneEditor.name")}
            size="sm"
            value={sceneLabel(scene, locale)}
            readOnly
            help={t("sceneEditor.builtinName")}
            data-testid="scene-builtin-name"
          />
        ) : (
          <Input
            label={t("sceneEditor.name")}
            size="sm"
            value={draft.name}
            placeholder={t("sceneEditor.namePlaceholder")}
            error={shown(problems.name)}
            data-autofocus
            onChange={(e) => {
              update({ name: e.target.value });
            }}
          />
        )}

        {matchApps && (
          <>
            <div className="flex flex-col gap-2" data-testid="scene-editor-apps">
              <div className="flex items-start gap-2">
                <Input
                  label={t("sceneEditor.apps")}
                  mono
                  size="sm"
                  className="flex-1"
                  value={appInput}
                  placeholder={t("sceneEditor.appPlaceholder")}
                  error={shown(problems.apps)}
                  help={
                    builtin
                      ? joinSentences(t("sceneEditor.appsHelp"), t("sceneEditor.builtinApps"))
                      : t("sceneEditor.appsHelp")
                  }
                  onChange={(e) => {
                    setAppInput(e.target.value);
                  }}
                  onKeyDown={onEnter(commitApp)}
                />
                <Button
                  size="sm"
                  className="mt-5"
                  disabled={appInput.trim().length === 0}
                  onClick={commitApp}>
                  {t("sceneEditor.add")}
                </Button>
              </div>
              {draft.apps.length > 0 && (
                <ul aria-label={t("sceneEditor.apps")} className="flex flex-wrap gap-1.5">
                  {draft.apps.map((id) => (
                    <RemovableChip
                      key={id}
                      text={id}
                      mono
                      label={t("sceneEditor.removeApp", { app: id })}
                      onRemove={() => {
                        update({ apps: draft.apps.filter((a) => a !== id) });
                      }}
                    />
                  ))}
                </ul>
              )}
              <div className="flex flex-col gap-1.5">
                <span className="text-aux text-fg-muted">{t("sceneEditor.recent")}</span>
                {recent !== undefined &&
                  (recent.length === 0 ? (
                    <span className="text-aux text-fg-subtle">{t("sceneEditor.recentEmpty")}</span>
                  ) : (
                    <div
                      role="group"
                      aria-label={t("sceneEditor.recent")}
                      className="flex flex-wrap gap-1.5">
                      {recent.map((app) => (
                        <Chip
                          key={app.id}
                          active={draft.apps.includes(normalizeAppId(app.id))}
                          title={app.id}
                          onClick={() => {
                            toggleRecent(app);
                          }}>
                          <span data-user-text>{app.name}</span>
                        </Chip>
                      ))}
                    </div>
                  ))}
              </div>
            </div>

            <div className="flex flex-col gap-2" data-testid="scene-editor-keywords">
              <div className="flex items-start gap-2">
                <Input
                  label={t("sceneEditor.keywords")}
                  size="sm"
                  className="flex-1"
                  value={keywordInput}
                  placeholder={t("sceneEditor.keywordPlaceholder")}
                  error={shown(problems.keywords)}
                  help={t("sceneEditor.keywordsHelp")}
                  onChange={(e) => {
                    setKeywordInput(e.target.value);
                  }}
                  onKeyDown={onEnter(commitKeyword)}
                />
                <Button
                  size="sm"
                  className="mt-5"
                  disabled={keywordInput.trim().length === 0}
                  onClick={commitKeyword}>
                  {t("sceneEditor.add")}
                </Button>
              </div>
              {draft.keywords.length > 0 && (
                <ul aria-label={t("sceneEditor.keywords")} className="flex flex-wrap gap-1.5">
                  {draft.keywords.map((keyword) => (
                    <RemovableChip
                      key={keyword}
                      text={keyword}
                      mono={false}
                      label={t("sceneEditor.removeKeyword", { keyword })}
                      onRemove={() => {
                        update({ keywords: draft.keywords.filter((k) => k !== keyword) });
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {matchApps && (
          <SceneDictionaries
            value={draft.dictionaryIds}
            onChange={(dictionaryIds) => update({ dictionaryIds })}
          />
        )}
        <fieldset className="flex flex-col gap-3" data-testid="scene-editor-overrides">
          <legend className="eyebrow mb-2">{t("sceneEditor.overrides")}</legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label={t("sceneEditor.refine")}
              size="sm"
              value={draft.refine}
              options={sceneRefineChoices(t)}
              onChange={(refine) => {
                update({ refine });
              }}
            />
            <Select
              label={t("sceneEditor.preset")}
              size="sm"
              value={draft.preset}
              options={scenePresetChoices(presets, draft.preset, t)}
              onChange={(preset) => {
                update({ preset });
              }}
              data-testid="scene-preset"
              // Custom presets are named by the user.
              {...(presets.length > 0 ? { "data-user-text": "" } : {})}
            />
            {outputModes && (
              <div className="flex flex-col gap-1">
                <Select
                  label={t("sceneEditor.outputMode")}
                  size="sm"
                  value={draft.outputMode}
                  options={sceneOutputModeChoices(t, locale)}
                  onChange={(outputMode) => {
                    update({ outputMode });
                  }}
                />
                {streamingNotReady && (
                  <span className="text-aux text-warning" data-testid="scene-streaming-note">
                    {wholeTakeModel
                      ? t("outputMode.fallbackWholeTakeModel")
                      : standInTakesWhole(engines)
                        ? t(
                            standsInForBuiltIn(engines)
                              ? "outputMode.fallbackBuiltIn"
                              : "outputMode.fallbackPaused",
                          )
                        : t("sceneEditor.streamingNotReady")}
                  </span>
                )}
                {streamed && (
                  <span className="text-aux text-fg-muted" data-testid="scene-streamed-note">
                    {t("outputMode.streamed")}
                  </span>
                )}
                {polishDropped && (
                  <span className="text-aux text-warning" data-testid="scene-refine-note">
                    {t("sceneEditor.liveInjectRefine")}
                  </span>
                )}
              </div>
            )}
            <Select
              label={t("sceneEditor.language")}
              size="sm"
              value={draft.language}
              options={sceneLanguageChoices(draft.language, t)}
              onChange={(language) => {
                update({ language });
              }}
            />
            <Select
              label={t("sceneEditor.script")}
              size="sm"
              value={draft.script}
              options={sceneScriptChoices(t)}
              onChange={(script) => {
                update({ script });
              }}
            />
            <div className="flex flex-col gap-1">
              <Select
                label={t("sceneEditor.outputLanguage")}
                size="sm"
                value={draft.outputLanguage}
                options={sceneOutputLanguageChoices(draft.outputLanguage, t)}
                onChange={(outputLanguage) => {
                  update({ outputLanguage });
                }}
                data-testid="scene-output-language"
                // Language names are endonyms (中文 · zh, Français · fr) in every locale.
                data-endonyms=""
              />
              {translationDropped && (
                <span className="text-aux text-warning" data-testid="scene-output-language-note">
                  {t("sceneEditor.outputLanguageRefineOff")}
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Textarea
              id={promptId}
              label={t("sceneEditor.prompt")}
              rows={3}
              value={draft.prompt}
              aria-describedby={`${promptId}-help`}
              aria-invalid={problems.prompt === undefined ? undefined : true}
              onChange={(e) => {
                update({ prompt: e.target.value });
              }}
            />
            <div
              id={`${promptId}-help`}
              className="flex items-start justify-between gap-3 text-aux">
              <span className={problems.prompt === undefined ? "text-fg-subtle" : "text-danger"}>
                {shown(problems.prompt) ?? t("sceneEditor.promptHelp")}
              </span>
              <span
                className={`tabular-nums shrink-0 text-caption ${chars > MAX_SCENE_PROMPT_CHARS ? "text-danger" : "text-fg-subtle"}`}
                data-testid="scene-prompt-count">
                {t("sceneEditor.promptCount", { n: chars, max: MAX_SCENE_PROMPT_CHARS })}
              </span>
            </div>
          </div>
        </fieldset>

        {saveError !== undefined && (
          <div
            className="mono text-aux whitespace-pre-wrap text-danger"
            role="alert"
            data-testid="scene-editor-error">
            {saveError}
          </div>
        )}
      </div>
    </Dialog>
  );
}
