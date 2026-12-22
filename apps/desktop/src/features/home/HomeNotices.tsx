import { BannerStack, RefineNotice, RefineRetired, useServiceUsage, useUiState } from "@voltip/ui";
import { AI_ROUTE, SPEECH_ROUTE, useRouter } from "../../app/router";
import { BackupNotice } from "../backup/BackupNotice";
import { PermissionNotice } from "../permissions/PermissionNotice";
import { UsageNotices } from "../usage/UsageNotices";

/** What needs the user's attention, above everything else on the page: a missing permission, a day's
 *  quota near its end or at it, the built-in polish that ended (docs/dictation.md §3.19) or turned
 *  takes down, a backup that was not written. One of them is open at a time. */
export function HomeNotices({ usesMicrophone }: { usesMicrophone: boolean }) {
  const { navigate } = useRouter();
  const state = useUiState();
  const usage = useServiceUsage("llm");
  // The usage notice says it when the built-in polish's day is used up.
  const polishOut =
    state.usage.builtin && state.engines.llm_provider === "builtin" && usage.tone === "out";
  const openAi = () => {
    navigate(AI_ROUTE);
  };
  return (
    <BannerStack>
      <PermissionNotice usesMicrophone={usesMicrophone} />
      <UsageNotices
        openSpeech={() => {
          navigate(SPEECH_ROUTE);
        }}
        openLocalModels={() => {
          navigate({ name: "speech", section: "local" });
        }}
        openAi={openAi}
      />
      <RefineRetired
        onConfigure={(provider) => {
          navigate(
            provider === undefined ? { name: "ai", anchor: "providers" } : { name: "ai", provider },
          );
        }}
        onOpenScenes={() => {
          navigate({ name: "settings", section: "ai", anchor: "scenes" });
        }}
      />
      {!(polishOut && state.refine_notice?.failure === "quota") && <RefineNotice onOpen={openAi} />}
      <BackupNotice />
    </BannerStack>
  );
}
