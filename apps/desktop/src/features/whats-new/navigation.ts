import { type Backend, SETTINGS_CATALOG, type WhatsNewTarget } from "@voltip/shared";
import { openOrOfferLink, releasePageUrl } from "../../app/project-links";
import { type Route, SETTINGS_ROUTE, settingRoute } from "../../app/router";
import type { ShellActions } from "../../app/shell-context";

/** Where an item's 前往查看 leads: a page of the main window, or a setting's row. */
export function whatsNewRoute(target: WhatsNewTarget): Route {
  if ("page" in target) return { name: target.page };
  const entry = SETTINGS_CATALOG.find((e) => e.id === target.setting);
  return entry === undefined ? SETTINGS_ROUTE : settingRoute(entry);
}

/** 完整更新说明: `version`'s release page (`release_page_open`), or its link to copy. */
export function openReleasePage(
  backend: Backend,
  shell: Pick<ShellActions, "toast" | "t">,
  version: string,
): void {
  void openOrOfferLink(() => backend.releasePageOpen(version), releasePageUrl(version), shell);
}
