// The phone's routes and the hooks screens use to move between them, apart from the navigator
// itself (navigation.tsx), which imports every screen.
import {
  StackActions,
  CommonActions,
  type NavigatorScreenParams,
  type RouteProp,
  useNavigation,
  useRoute,
} from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  type ProviderId,
  SETTINGS_PARTS,
  type SettingEntry,
  type SettingsGroupId,
  type SettingsPageId,
} from "@voltip/shared";

import type { PageFocus } from "./ui/anchors";

export type TabParams = {
  Talk: undefined;
  /** `desktop`: a computer's key, to show the phone's copy of its history (docs/dictation.md §20.8). */
  History: { desktop?: string } | undefined;
  Settings: undefined;
};

/** A page opened for one of its rows. */
export type FocusParams = { focus?: PageFocus };

export type RootParams = {
  Tabs: NavigatorScreenParams<TabParams> | undefined;
  /** One of the settings' five groups. */
  SettingsGroup: { group: SettingsGroupId } & FocusParams;
  ThisDevice: FocusParams | undefined;
  Pair: undefined;
  Verify: undefined;
  Scanner: undefined;
  Speech: FocusParams | undefined;
  /** `provider`: the service whose settings open with the page (docs/dictation.md §3.19). */
  Ai: ({ provider?: ProviderId } & FocusParams) | undefined;
  About: FocusParams | undefined;
  Presets: undefined;
  Dictionary: undefined;
  Rules: undefined;
  Scenes: undefined;
  Feedback: undefined;
  Usage: undefined;
  Bubble: undefined;
  ComputerSettings: { desktop: string };
  Entry: { id: string };
  MirrorEntry: { desktop: string; id: string };
};

export type RootNavigation = NativeStackNavigationProp<RootParams>;

/** The stack's navigation from any screen (tabs included). */
export function useRootNavigation(): RootNavigation {
  return useNavigation<RootNavigation>();
}

export function useRootRoute<R extends keyof RootParams>(): RouteProp<RootParams, R> {
  return useRoute<RouteProp<RootParams, R>>();
}

let visits = 0;

/** `anchor`'s row, for one visit. */
function focusOn(anchor: string): FocusParams {
  visits += 1;
  return { focus: { anchor, visit: visits } };
}

/** Goes back to 说话, the first tab. The tabs are below every other page: `navigate` would put a
 *  second set of them on top. */
export function backToTalk(navigation: Pick<RootNavigation, "dispatch">): void {
  navigation.dispatch(StackActions.popTo("Tabs", { screen: "Talk" }));
}

/** Opens a group of the settings, at a row of it when `anchor` names one. A page that was opened
 *  from the group itself goes back to it rather than piling it up once more. As every row of the
 *  settings does, it opens the page with `navigate`: a second tap before the page has covered the
 *  row finds it open. */
export function openSettingsGroup(
  navigation: RootNavigation,
  group: SettingsGroupId,
  anchor?: string,
): void {
  const params = { group, ...(anchor === undefined ? {} : focusOn(anchor)) };
  const { routes, index } = navigation.getState();
  const below = routes[index - 1];
  if (
    below?.name === "SettingsGroup" &&
    below.params !== undefined &&
    "group" in below.params &&
    below.params.group === group
  )
    navigation.popTo("SettingsGroup", params);
  else navigation.navigate("SettingsGroup", params);
}

/** The settings that are a page of their own on the phone, under the part their location names. */
const OWN_PAGES: Partial<Record<SettingEntry["id"], keyof RootParams>> = {
  presets: "Presets",
  scenes: "Scenes",
  device_name: "ThisDevice",
  bubble: "Bubble",
  feedback: "Feedback",
};

const PAGES: Partial<Record<SettingsPageId, keyof RootParams>> = {
  speech: "Speech",
  ai: "Ai",
  usage: "Usage",
  dictionary: "Dictionary",
  rules: "Rules",
};

/** Opens the page that holds a setting's full control, at its row. */
export function openSetting(navigation: RootNavigation, entry: SettingEntry): void {
  const { section } = SETTINGS_PARTS[entry.part];
  const page = OWN_PAGES[entry.id] ?? (entry.page === undefined ? undefined : PAGES[entry.page]);
  if (page === undefined && section !== "about")
    openSettingsGroup(navigation, section, entry.anchor);
  else navigation.dispatch(CommonActions.navigate(page ?? "About", focusOn(entry.anchor)));
}
