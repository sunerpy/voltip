import { Icon, Lamp, cx, useBackend, useI18n, useUiState } from "@voltip/ui";
import { useShell } from "../../app/shell-context";
import { downloadProgress } from "../../pages/settings/General";

/** What waits, in a word or two, and what pressing it does: the version or the download's progress,
 *  which open the dialog, or the restart a downloaded update needs, which one click starts: the
 *  dialog opens on its install (docs/frontend.md §7). Nothing when there is nothing to update. */
function useUpdateEntry(): { label: string; title: string; run: () => void } | undefined {
  const { t } = useI18n();
  const { backend } = useBackend();
  const { update } = useUiState();
  const shell = useShell();
  const open = () => {
    shell.setUpdateOpen(true);
  };
  switch (update.state) {
    case "available":
      return {
        label: t("update.badge.available", { version: update.version }),
        title: t("update.badgeTitle"),
        run: open,
      };
    case "downloading":
      return {
        label: t("update.badge.downloading", {
          progress: downloadProgress(update.received, update.total),
        }),
        title: t("update.badgeTitle"),
        run: open,
      };
    case "ready":
      return {
        label: t("update.badge.ready"),
        title: t("update.badgeRestartTitle", { version: update.version }),
        // The click is the user's go-ahead: no second question in the dialog.
        run: () => {
          open();
          void backend.invoke("update_install");
        },
      };
    default:
      return undefined;
  }
}

const TINT =
  "border border-accent/25 bg-accent-soft font-medium text-accent-text transition-colors hover:border-accent/50";

/** The sidebar's row for a new version, over today's usage; the rail has its glyph and a dot. */
export function UpdateEntry({ collapsed, onOpen }: { collapsed: boolean; onOpen: () => void }) {
  const entry = useUpdateEntry();
  if (entry === undefined) return null;
  return (
    <button
      type="button"
      data-testid="update-badge"
      aria-label={collapsed ? entry.label : undefined}
      title={collapsed ? `${entry.label}\n${entry.title}` : entry.title}
      onClick={() => {
        onOpen();
        entry.run();
      }}
      className={cx(
        "flex h-control w-full items-center rounded-control text-control",
        TINT,
        collapsed ? "justify-center" : "gap-3 px-2.5",
      )}>
      <span className="relative inline-flex shrink-0">
        <Icon name="download" size={18} />
        {collapsed && <Lamp tone="accent" size={6} className="absolute -top-0.5 -right-1" />}
      </span>
      {!collapsed && <span className="min-w-0 truncate">{entry.label}</span>}
    </button>
  );
}

/** The same in the title bar, while the sidebar is hidden. */
export function UpdateBadge() {
  const entry = useUpdateEntry();
  if (entry === undefined) return null;
  return (
    <button
      type="button"
      data-testid="update-badge"
      aria-label={entry.label}
      title={entry.title}
      onClick={entry.run}
      className={cx(
        "inline-flex h-control-sm shrink-0 items-center gap-1.5 rounded-control px-2.5 text-aux whitespace-nowrap",
        TINT,
      )}>
      <Icon name="download" size={14} className="shrink-0" />
      {/* The title bar needs the room for its title and the switches: the picture stays. */}
      <span className="[@container_titlebar_(max-width:82rem)]:hidden">{entry.label}</span>
    </button>
  );
}
