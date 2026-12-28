// One of the settings' five groups (docs/mobile-rn.md §5), opened from the 设置 tab, a search hit or
// a summary elsewhere, at the row that led here.
import type { SettingsGroupId } from "@voltip/shared";
import type { ComponentType } from "react";

import { type FocusParams, useRootRoute } from "../../routes";
import { Ai } from "./Ai";
import { Connect } from "./Connect";
import { Data } from "./Data";
import { General } from "./General";
import { Speak } from "./Speak";

const GROUPS: Record<SettingsGroupId, ComponentType<FocusParams>> = {
  speak: Speak,
  ai: Ai,
  general: General,
  data: Data,
  connect: Connect,
};

export function SettingsGroup() {
  const { group, focus } = useRootRoute<"SettingsGroup">().params;
  const Group = GROUPS[group];
  return <Group focus={focus} />;
}
