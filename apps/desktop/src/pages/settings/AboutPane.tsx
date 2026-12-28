import { APP_LICENSE, type ModelState, type ProjectLink } from "@voltip/shared";
import {
  Button,
  Readout,
  SettingsPane,
  SettingsRows,
  SettingsSection,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { openProjectLink } from "../../app/project-links";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";
import { UpdateControls } from "./General";

/** 设置 › 关于与更新 (docs/frontend.md §4): the version the core reports (`state.app_version`, the
 *  shells' package version), automatic updates (`settings_set_auto_update`) and the updater, the
 *  way to the 反馈 dialog, the folder of the app's log (docs/feedback.md 「运行日志」), the project's
 *  repository (opened by the shell, `project_link_open`),
 *  the licence, and where the catalogue's local models come from. */
export function AboutPane() {
  const { t } = useI18n();
  const state = useUiState();
  const { backend } = useBackend();
  const shell = useShell();
  const { navigate } = useRouter();
  const open = (link: ProjectLink) => {
    openProjectLink(backend, shell, link);
  };
  const sources = [...new Set(state.models.map(modelSource).filter((r) => r.length > 0))];
  return (
    <SettingsPane data-testid="about-pane">
      <SettingsSection title={t("settings.versionGroup")}>
        <SettingsRows>
          <StatusRow
            icon="info"
            label={t("settings.brief.about.version")}
            help={t("settings.brief.about.versionHelp")}
            anchor="version">
            <Readout
              label=""
              value={state.app_version.length > 0 ? state.app_version : "—"}
              size="sm"
            />
          </StatusRow>
          <StatusRow
            icon="download"
            label={t("settings.general.autoUpdate")}
            help={t("settings.general.autoUpdateHelp")}
            anchor="auto_update">
            <Toggle
              checked={state.settings.auto_update}
              ariaLabel={t("settings.general.autoUpdate")}
              onChange={(enabled) => {
                void backend.invoke("settings_set_auto_update", { enabled });
              }}
            />
          </StatusRow>
          <StatusRow
            icon="refresh"
            label={t("settings.brief.about.update")}
            anchor="update_check"
            data-testid="update-section">
            <UpdateControls />
          </StatusRow>
        </SettingsRows>
      </SettingsSection>
      <SettingsSection title={t("settings.supportGroup")}>
        <SettingsRows>
          {/* The same 反馈 dialog the sidebar opens, in this dialog's place: feedback
            needs no GitHub account. */}
          <StatusRow
            icon="chat"
            label={t("settings.brief.about.feedback")}
            help={t("settings.brief.about.feedbackHelp")}
            anchor="feedback">
            <Button
              size="sm"
              icon="chat"
              data-testid="about-feedback"
              onClick={() => {
                navigate({ name: "feedback" });
              }}>
              {t("settings.brief.about.writeFeedback")}
            </Button>
          </StatusRow>
          <StatusRow
            icon="folder"
            label={t("settings.brief.about.logs")}
            help={t("settings.brief.about.logsHelp")}
            anchor="logs">
            <Button
              size="sm"
              icon="folder"
              data-testid="about-logs"
              onClick={() => {
                backend.logsOpen().catch(() => {
                  shell.toast({
                    message: t("settings.brief.about.logsFailed"),
                    duration: 4000,
                    tone: "danger",
                  });
                });
              }}>
              {t("settings.brief.about.logsOpen")}
            </Button>
          </StatusRow>
        </SettingsRows>
      </SettingsSection>
      <SettingsSection title={t("settings.sourceGroup")}>
        <SettingsRows>
          <StatusRow
            icon="terminal"
            label={t("settings.brief.about.source")}
            help={t("settings.brief.about.sourceHelp")}
            anchor="source_code">
            <Button
              size="sm"
              icon="external"
              aria-label={t("settings.brief.about.source")}
              onClick={() => {
                open("source");
              }}>
              {t("settings.brief.about.open")}
            </Button>
          </StatusRow>
          <StatusRow
            icon="book"
            label={t("settings.brief.about.licence")}
            help={t("settings.brief.about.licenceHelp")}
            anchor="licence">
            <Readout label="" value={APP_LICENSE} size="sm" />
          </StatusRow>
          <StatusRow
            icon="cpu"
            label={t("settings.brief.about.models")}
            help={t("settings.brief.about.modelsHelp")}
            anchor="model_sources">
            {sources.length === 0 ? (
              <span className="text-aux text-fg-muted">{t("settings.brief.about.modelsNone")}</span>
            ) : (
              <ul
                className="mono flex flex-col items-end gap-0.5 text-caption text-fg"
                data-testid="model-sources">
                {sources.map((repo) => (
                  <li key={repo} className="max-w-full truncate" title={repo}>
                    {repo}
                  </li>
                ))}
              </ul>
            )}
          </StatusRow>
        </SettingsRows>
      </SettingsSection>
    </SettingsPane>
  );
}

/** Where a model's files come from, as 关于 credits it: its Hugging Face repository, or for a model
 *  that comes as a release package (docs/dictation.md §29.12) the repository of that release
 *  (`github.com/<owner>/<repo>`). */
function modelSource(model: ModelState): string {
  const url = model.package?.urls[0];
  if (url === undefined) return model.repo;
  try {
    const { host, pathname } = new URL(url);
    return [
      host,
      ...pathname
        .split("/")
        .filter((p) => p.length > 0)
        .slice(0, 2),
    ].join("/");
  } catch {
    return model.repo;
  }
}
