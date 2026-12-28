import type { GuidePage, ProviderId, ProviderStatus } from "@voltip/shared";
import { Button } from "../../components/Button";
import { useI18n } from "../../i18n/I18nProvider";
import { useBackend } from "../../backend/BackendProvider";

/** The providers whose setup the guide shows step by step with pictures, on a page of its own. */
const TUTORIALS: Partial<Readonly<Record<ProviderId, GuidePage>>> = { groq: "groq" };

export function providerTutorial(provider: ProviderId): GuidePage | undefined {
  return TUTORIALS[provider];
}

/** Where `provider`'s key comes from, under a key field that has no 配置方法 beside it: the page
 *  that makes one, and how to get there in the guide. Nothing for a service without a key page. */
export function KeyLinks({ provider }: { provider: ProviderStatus }) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  if (!provider.console) return null;
  const tutorial = providerTutorial(provider.id);
  return (
    <div
      className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-1"
      data-testid="provider-key-links">
      <Button
        size="sm"
        variant="text"
        icon="external"
        onClick={() => {
          backend.providerConsoleOpen(provider.id).catch(() => undefined);
        }}>
        {t("engines.getKey")}
      </Button>
      <Button
        size="sm"
        variant="text"
        icon="external"
        onClick={() => {
          (tutorial === undefined
            ? backend.guideOpen("providers", locale, provider.id)
            : backend.guideOpen(tutorial, locale)
          ).catch(() => undefined);
        }}>
        {t(tutorial === undefined ? "engines.setup.guide" : "engines.setup.tutorial")}
      </Button>
    </div>
  );
}
