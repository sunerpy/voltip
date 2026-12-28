import {
  type SettingsSubpageId,
  homeSetUp,
  listening,
  mcpListening,
  settingValues,
} from "@voltip/shared";
import { SettingsLinkRow, SettingsPart, SettingsRows, useI18n, useUiState } from "@voltip/ui";
import { useRouter } from "../../app/router";

/** 设置 › 连接 › 服务与集成 (docs/frontend.md §4): the local speech service (docs/dictation.md §23.6), the
 *  MCP service for the AI tools on this computer (§25) and the user's Home Assistant (§36), each a
 *  page below this one. The rows say what is on, where it listens and who can reach it. */
export function IntegrationsPart() {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const open = (page: SettingsSubpageId) => () => {
    navigate({ name: "settings", section: "connect", page });
  };
  const serve = listening(state.serve, t);
  const mcp = mcpListening(state, t);
  const reads = state.mcp.phase !== "off" && state.settings.mcp.read === "full";
  return (
    <SettingsPart id="integrations" title={t("settings.part.integrations")}>
      <SettingsRows>
        {state.serve.available && (
          <SettingsLinkRow
            icon="mic"
            iconKind="talk"
            label={t("settings.page.service")}
            help={t("settings.networkOverview.serviceHelp")}
            value={serve.text}
            tone={serve.tone}
            data-testid="integrations-service"
            onOpen={open("service")}
          />
        )}
        {state.mcp.available && (
          <SettingsLinkRow
            icon="terminal"
            label={t("settings.page.mcp")}
            help={t("settings.networkOverview.mcpHelp")}
            value={mcp.text}
            tone={mcp.tone}
            {...(reads ? { note: t("settings.networkOverview.mcpFull") } : {})}
            data-testid="integrations-mcp"
            onOpen={open("mcp")}
          />
        )}
        <SettingsLinkRow
          icon="home"
          iconKind="home"
          label={t("settings.page.smart_home")}
          help={t("settings.networkOverview.homeHelp")}
          value={settingValues.smartHome(state, i18n)}
          tone={homeSetUp(state) ? "ok" : "idle"}
          data-testid="integrations-home"
          onOpen={open("smart_home")}
        />
      </SettingsRows>
    </SettingsPart>
  );
}
