import { Button, Dialog, floatingTheme, ToastViewport, useI18n } from "@voltip/ui";
import { useAppearance } from "../app/appearance";
import { useShell } from "../app/shell-context";
import { UpdateDialog } from "../features/update/UpdateDialog";

/** What a window's pages ask of the shell around them and the shell draws: the confirmation, the
 *  update dialog and the messages. The main window's shell and 设置's own window (docs/frontend.md
 *  §6.4) each draw their own. */
export function ShellOverlays() {
  const shell = useShell();
  const appearance = useAppearance();
  const { t } = useI18n();
  return (
    <>
      <Dialog
        open={shell.pending !== undefined}
        title={shell.pending?.title ?? ""}
        facts={shell.pending?.facts}
        onClose={shell.closeConfirm}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={shell.closeConfirm} data-autofocus>
              {shell.pending?.cancelLabel ?? t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant={shell.pending?.tone === "primary" ? "primary" : "danger"}
              onClick={() => {
                shell.pending?.onConfirm();
                shell.closeConfirm();
              }}>
              {shell.pending?.confirmLabel}
            </Button>
          </>
        }>
        {shell.pending?.body}
      </Dialog>
      <UpdateDialog
        open={shell.updateOpen}
        onClose={() => {
          shell.setUpdateOpen(false);
        }}
      />
      <ToastViewport
        toasts={shell.toasts.toasts}
        onDismiss={shell.toasts.dismiss}
        theme={floatingTheme(appearance.resolvedTheme)}
      />
    </>
  );
}
