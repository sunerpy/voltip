import { recentBlocks } from "@voltip/shared";
import { useBackend, useI18n, useUiState } from "@voltip/ui";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";
import { whatsNewPlatform, useWhatsNewContent } from "./content";
import { openReleasePage, whatsNewRoute } from "./navigation";
import { WhatsNewDialog, whatsNewTitle } from "./WhatsNewDialog";

/** 设置 › 关于与更新 › 新功能介绍 (`/whats-new`, docs/dictation.md §40): the last versions' lists over
 *  the page the window was on. It writes nothing: what came by itself after an update is told apart
 *  by the core alone. */
export function WhatsNewRoute() {
  const { backend } = useBackend();
  const { navigate, background } = useRouter();
  const shell = useShell();
  const { t } = useI18n();
  const { identity } = useUiState();
  const content = useWhatsNewContent();
  const blocks = recentBlocks(content.manifests, whatsNewPlatform(identity?.platform));
  return (
    <WhatsNewDialog
      open
      blocks={blocks}
      title={whatsNewTitle(blocks, { automatic: false }, t)}
      onClose={() => {
        navigate(background);
      }}
      onGoTo={(target) => {
        navigate(whatsNewRoute(target));
      }}
      onFullNotes={(version) => {
        openReleasePage(backend, shell, version);
      }}
    />
  );
}
