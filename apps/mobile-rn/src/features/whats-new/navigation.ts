// Where an item of the new features leads on the phone (docs/dictation.md §40): one of the tabs, a
// page of its own, or a setting's row.
import { StackActions } from "@react-navigation/native";
import { SETTINGS_CATALOG, type WhatsNewPage, type WhatsNewTarget } from "@voltip/shared";

import { type RootNavigation, type TabParams, openSetting } from "../../routes";

/** The pages an item names, as the phone has them: a tab, or a page pushed over the tabs. */
const PAGES: Record<
  WhatsNewPage,
  { tab: keyof TabParams } | { page: "Dictionary" | "Rules" | "Usage" }
> = {
  home: { tab: "Talk" },
  history: { tab: "History" },
  dictionary: { page: "Dictionary" },
  rules: { page: "Rules" },
  usage: { page: "Usage" },
};

/** 前往查看: the page or the setting `target` names; a setting the catalogue no longer has opens
 *  设置 itself. The tabs are below every other page, so a tab is gone back to. */
export function whatsNewGo(navigation: RootNavigation, target: WhatsNewTarget): void {
  if ("setting" in target) {
    const entry = SETTINGS_CATALOG.find((e) => e.id === target.setting);
    if (entry !== undefined) openSetting(navigation, entry);
    else navigation.dispatch(StackActions.popTo("Tabs", { screen: "Settings" }));
    return;
  }
  const where = PAGES[target.page];
  if ("tab" in where) navigation.dispatch(StackActions.popTo("Tabs", { screen: where.tab }));
  else navigation.navigate(where.page);
}
