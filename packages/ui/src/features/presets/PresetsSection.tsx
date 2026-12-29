import {
  type BuiltinPreset,
  type CustomPreset,
  MAX_PRESETS,
  type PresetDraft,
  type PresetId,
  copyDraft,
  errorText,
  isBuiltinPreset,
  presetDescription,
  presetLabel,
  isOfferedPreset,
  listedPresets,
} from "@voltip/shared";
import { useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { OptionCard } from "../../components/OptionCard";
import { CardGrid, SettingsSection } from "../../components/SettingsLayout";
import { useI18n } from "../../i18n/I18nProvider";
import { useFeatureShell } from "../shell";
import { PresetEditor } from "./PresetEditor";

type Editing = { preset: CustomPreset } | { initial?: PresetDraft };

/** 预设 on the AI 润色 page (the phone's 润色与问答模型 page) (docs/dictation.md §21): the built-in presets (use, 复制为自定义) and
 *  the custom ones (use, edit, delete after a confirmation), with the editor dialog. Choosing a card
 *  saves `refine_preset` through `settings_patch_engines`. */
export function PresetsSection() {
  const { t, locale } = useI18n();
  const { settings, presets: custom } = useUiState();
  const current = settings.engines.refine_preset;
  const missing = !isBuiltinPreset(current) && !custom.some((p) => p.id === current);
  return (
    <SettingsSection
      title={t("presets.section.title")}
      description={t("presets.section.note")}
      anchor="presets"
      data-testid="presets-section"
      aside={
        <span
          className="text-fg-muted"
          data-testid="presets-current"
          // A custom preset's name is the user's text.
          data-user-text={!isBuiltinPreset(current) && !missing ? "" : undefined}>
          {t("presets.section.current", { name: presetLabel(current, custom, locale) })}
        </span>
      }>
      <PresetChoices />
    </SettingsSection>
  );
}

/** The phone shows these choices in a section. The desktop opens them below the saved preset. */
export function PresetChoices() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const shell = useFeatureShell();
  const state = useUiState();
  const engines = state.settings.engines;
  const current = engines.refine_preset;
  const custom = state.presets;
  const [editing, setEditing] = useState<Editing | undefined>(undefined);
  const missing = !isBuiltinPreset(current) && !custom.some((p) => p.id === current);

  const run = (action: Promise<void>) => {
    action.catch((e: unknown) => {
      shell.notify(errorText(e), "danger");
    });
  };
  const use = (id: PresetId) => {
    if (id !== current)
      run(backend.invoke("settings_patch_engines", { patch: { refine_preset: id } }));
  };
  const copy = (id: BuiltinPreset) => {
    backend.presetsBuiltin().then(
      (texts) => {
        setEditing({ initial: copyDraft(id, texts.find((x) => x.id === id)?.prompt ?? "", t) });
      },
      (e: unknown) => {
        shell.notify(errorText(e), "danger");
      },
    );
  };
  const remove = (preset: CustomPreset) => {
    shell.confirm({
      title: t("presets.section.confirmRemove.title", { name: preset.name }),
      body: t("presets.section.confirmRemove.body"),
      confirmLabel: t("common.delete"),
      tone: "danger",
      onConfirm: () => {
        run(
          backend.invoke("presets_remove", { id: preset.id }).then(() => {
            shell.notify(t("presets.section.removed", { name: preset.name }));
          }),
        );
      },
    });
  };
  const inUse = <Badge tone="accent">{t("presets.section.inUse")}</Badge>;

  return (
    <>
      <div className="flex flex-col gap-2">
        <h5 className="text-aux font-medium text-fg-muted">{t("presets.section.builtin")}</h5>
        <CardGrid role="listbox" aria-label={t("presets.section.builtin")} min={260}>
          {listedPresets(current).map((id) => (
            <OptionCard
              key={id}
              aria-label={t(`presets.${id}.name`)}
              selected={current === id}
              onSelect={() => {
                use(id);
              }}
              title={t(`presets.${id}.name`)}
              badge={current === id ? inUse : undefined}
              footer={
                <Button
                  size="sm"
                  variant="text"
                  icon="copy"
                  disabled={custom.length >= MAX_PRESETS}
                  onClick={() => {
                    copy(id);
                  }}>
                  {t("presets.section.copy")}
                </Button>
              }>
              <p className="text-aux leading-normal text-fg-muted">
                {presetDescription(id, locale)}
                {!isOfferedPreset(id) && ` ${t("presets.section.kept")}`}
              </p>
            </OptionCard>
          ))}
        </CardGrid>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h5 className="text-aux font-medium text-fg-muted">{t("presets.section.custom")}</h5>
          <Button
            size="sm"
            variant="outline"
            icon="plus"
            disabled={custom.length >= MAX_PRESETS}
            onClick={() => {
              setEditing({});
            }}>
            {t("presets.section.add")}
          </Button>
        </div>
        {custom.length === 0 ? (
          <p className="text-aux text-fg-muted" data-testid="presets-empty">
            {t("presets.section.customEmpty")}
          </p>
        ) : (
          <CardGrid role="listbox" aria-label={t("presets.section.custom")} min={260}>
            {custom.map((preset) => (
              <OptionCard
                key={preset.id}
                aria-label={preset.name}
                selected={current === preset.id}
                onSelect={() => {
                  use(preset.id);
                }}
                title={<span data-user-text>{preset.name}</span>}
                badge={current === preset.id ? inUse : undefined}
                footer={
                  <>
                    <IconButton
                      icon="edit"
                      label={t("presets.section.edit", { name: preset.name })}
                      onClick={() => {
                        setEditing({ preset });
                      }}
                    />
                    <IconButton
                      icon="trash"
                      tone="danger"
                      label={t("presets.section.remove", { name: preset.name })}
                      onClick={() => {
                        remove(preset);
                      }}
                    />
                  </>
                }>
                <p
                  className="line-clamp-2 text-aux leading-normal whitespace-pre-line text-fg-muted"
                  data-user-text>
                  {preset.prompt}
                </p>
              </OptionCard>
            ))}
          </CardGrid>
        )}
        <p className="text-caption text-fg-subtle">
          {t("presets.section.footnote", { max: MAX_PRESETS })}
        </p>
        {missing && (
          <p className="text-aux text-warning" data-testid="presets-missing">
            {t("presets.missing")}
          </p>
        )}
      </div>

      {editing !== undefined && (
        <PresetEditor
          {...("preset" in editing ? { preset: editing.preset } : { initial: editing.initial })}
          onClose={() => {
            setEditing(undefined);
          }}
        />
      )}
    </>
  );
}
