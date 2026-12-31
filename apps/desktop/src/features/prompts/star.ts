// The invitation to star Voltip on GitHub (docs/dictation.md §40): its words, and the way to the
// project's page that 关于与更新 and the invitation share.
import {
  type Backend,
  type Locale,
  type PromptStats,
  type StarMoment,
  type TFunction,
  formatDuration,
} from "@voltip/shared";
import { PROJECT_REPOSITORY, openOrOfferLink } from "../../app/project-links";
import type { ShellActions } from "../../app/shell-context";

/** The moments that come as a message in the corner of the window; the other one is a dialog. */
export const STAR_TOAST_MOMENTS: readonly StarMoment[] = ["first_success", "saved_hour"];

/** The invitation's title and sentence at `moment`, with the figures the core counted. */
export function starText(
  moment: StarMoment,
  { days, takes, saved_ms }: PromptStats,
  t: TFunction,
  locale: Locale,
): { title: string; body: string } {
  const taken = t("prompts.stats.takes", { n: takes });
  const saved = formatDuration(saved_ms, locale);
  switch (moment) {
    case "first_success":
      return {
        title: t("prompts.star.firstSuccess.title", { takes: taken }),
        body: t("prompts.star.firstSuccess.body"),
      };
    case "long_use":
      return {
        title: t("prompts.star.longUse.title"),
        body: t("prompts.star.longUse.body", {
          days: t("prompts.stats.days", { n: days }),
          takes: taken,
          saved,
        }),
      };
    case "saved_hour":
      return {
        title: t("prompts.star.savedHour.title", { saved }),
        body: t("prompts.star.savedHour.body"),
      };
  }
}

/** Open the project's page for a Star (`project_link_open source`). Only once the browser took it is
 *  the core told (`star_opened`): no invitation comes again. When it did not, a message offers the
 *  link to copy. Resolves to whether it opened. */
export async function openStarPage(
  backend: Backend,
  shell: Pick<ShellActions, "toast" | "t">,
): Promise<boolean> {
  const opened = await openOrOfferLink(
    () => backend.projectLinkOpen("source"),
    PROJECT_REPOSITORY,
    shell,
  );
  if (opened) backend.invoke("star_opened").catch(() => undefined);
  return opened;
}
