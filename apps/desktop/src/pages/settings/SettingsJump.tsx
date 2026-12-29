import {
  settingsFor,
  SETTINGS_PARTS,
  type SettingsGroupId,
  type SettingsPartId,
} from "@voltip/shared";
import {
  Icon,
  Menu,
  type IconName,
  buttonClass,
  type MenuItem,
  useUiState,
  useT,
} from "@voltip/ui";
import { showPart } from "../../app/setting-anchor";

/** The same landmarks identify a section in its jump menu and in a search result. */
export const PART_ICONS: Record<SettingsPartId, IconName> = {
  keys: "keyboard",
  recording: "mic",
  text: "globe",
  insert: "paste",
  services: "cpu",
  polish: "sparkles",
  scenes: "grid",
  words: "book",
  interface: "palette",
  display: "monitor",
  overlay: "wave",
  startup: "monitor",
  start: "play",
  history: "history",
  recordings: "folder",
  context: "shield",
  backup: "download",
  phones: "phone",
  bubble: "chat",
  proxy: "globe",
  integrations: "link",
  about: "info",
};

/** Long pages have several parts. Jump straight to the part, even if one of its rows has the
 *  same catalogue anchor (e.g. overlay). A jump does not add a history entry or reset a draft. */
export function SettingsJump({
  section,
  content,
}: {
  section: SettingsGroupId;
  content: { readonly current: HTMLElement | null };
}) {
  const t = useT();
  const label = t("settings.jump");
  const state = useUiState();
  const parts = new Set(settingsFor("desktop", state).map((entry) => entry.part));
  const items: MenuItem[] = [];
  for (const id of parts) {
    if (SETTINGS_PARTS[id].section !== section) continue;
    items.push({ kind: "action", id, label: t(SETTINGS_PARTS[id].label), icon: PART_ICONS[id] });
    if (id === "keys") {
      items.push(
        {
          kind: "action",
          id: "translation",
          label: t("home.modes.translate.name"),
          icon: "translate",
        },
        { kind: "action", id: "assistant", label: t("home.modes.ask.name"), icon: "ask" },
      );
    }
  }
  return (
    <Menu
      label={label}
      data-testid="settings-jump"
      trigger={
        <>
          {label}
          <Icon name="chevronDown" size={14} />
        </>
      }
      triggerClassName={`settings-jump ${buttonClass("outline", "sm")}`}
      sections={[{ items }]}
      align="end"
      onSelect={(id) => {
        const target = content.current?.querySelector<HTMLElement>(
          '[data-part="' + id + '"], [data-jump="' + id + '"]',
        );
        if (target) showPart(target);
      }}
    />
  );
}
