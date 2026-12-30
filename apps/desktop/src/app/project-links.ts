import type { Backend, ProjectLink } from "@voltip/shared";
import { errorText } from "../features/vocabulary/vocabulary";
import { type ShellActions, copyWithToast } from "./shell-context";

/** The project's repository, the one the shell opens (the root `Cargo.toml`'s `repository`; a test
 *  holds the two together): the link to copy when the browser does not open. */
export const PROJECT_REPOSITORY = "https://github.com/sunerpy/voltip";

/** A version's release page, as the shell builds it (`voltip_core::ui::release_page_url`). */
export function releasePageUrl(version: string): string {
  return `${PROJECT_REPOSITORY}/releases/tag/v${version}`;
}

/** Open a project page (`project_link_open`); a refusal (no browser, no opener) becomes a toast
 *  instead of a click that silently does nothing. */
export function openProjectLink(
  backend: Backend,
  shell: Pick<ShellActions, "toast">,
  link: ProjectLink,
): void {
  backend.projectLinkOpen(link).catch((e: unknown) => {
    shell.toast({ message: errorText(e), duration: 5000 });
  });
}

/** How long the message with the link to copy stays: long enough to reach its button. */
const OFFER_MS = 8000;

/** Open a page in the browser with `open`; when that fails, say so and offer `url` to copy.
 *  Resolves to whether the browser took the page. */
export async function openOrOfferLink(
  open: () => Promise<void>,
  url: string,
  shell: Pick<ShellActions, "toast" | "t">,
): Promise<boolean> {
  try {
    await open();
    return true;
  } catch (_error) {
    shell.toast({
      message: shell.t("shell.prompts.openFailed"),
      tone: "danger",
      duration: OFFER_MS,
      action: {
        label: shell.t("shell.prompts.copyLink"),
        onClick: () => {
          void copyWithToast(shell, url, shell.t("shell.prompts.linkCopied"));
        },
      },
    });
    return false;
  }
}
