import type { Permission } from "@voltip/shared";
import {
  BannerStack,
  BuiltinPolishCard,
  RefineNotice,
  useServiceUsage,
  useUiState,
} from "@voltip/ui";
import { AI_ROUTE, SPEECH_ROUTE, aiProviderRoute, useRouter } from "../../app/router";
import { BackupNotice } from "../backup/BackupNotice";
import { PermissionNotice } from "../permissions/PermissionNotice";
import { UsageNotices } from "../usage/UsageNotices";
import { KeysNotice } from "./KeysNotice";

/** What needs the user's attention, above everything else on the page, the weightiest first: a day's
 *  quota that is used up (the recognition's only where the guide card says something else), a missing
 *  permission (what stops a take itself is the guide card's to say),
 *  a quota near its end, the built-in polish that closes or ended (docs/dictation.md §3.19) or turned
 *  takes down, a backup that was not written, the keys an update gave. The first one stands there, the others behind one line. */
export function HomeNotices({
  permissions,
  speechUsedUp,
  onRequest,
}: {
  permissions: readonly Permission[];
  /** The guide card says that the built-in recognition's day is used up: not said here again. */
  speechUsedUp: boolean;
  onRequest: (permission: Permission) => void;
}) {
  const { navigate } = useRouter();
  const state = useUiState();
  const usage = useServiceUsage("llm");
  const speech = useServiceUsage("asr");
  // The usage notice says it when the built-in polish's day is used up.
  const polishOut =
    state.usage.builtin && state.engines.llm_provider === "builtin" && usage.tone === "out";
  const openAi = () => {
    navigate(AI_ROUTE);
  };
  const first = permissions[0];
  const permission = first !== undefined && (
    <PermissionNotice
      key="permission"
      permission={first}
      onRequest={() => {
        onRequest(first);
      }}
    />
  );
  const usedUp = usage.tone === "out" || (speech.tone === "out" && !speechUsedUp);
  return (
    <BannerStack>
      {!usedUp && permission}
      <UsageNotices
        key="usage"
        speechOutShown={speechUsedUp}
        openSpeech={() => {
          navigate(SPEECH_ROUTE);
        }}
        openLocalModels={() => {
          navigate({ name: "speech", section: "local" });
        }}
        openAi={openAi}
      />
      {usedUp && permission}
      <BuiltinPolishCard
        onConfigure={(provider) => {
          navigate(aiProviderRoute(provider));
        }}
        onOpenScenes={() => {
          navigate({ name: "settings", section: "ai", anchor: "scenes" });
        }}
      />
      {!(polishOut && state.refine_notice?.failure === "quota") && <RefineNotice onOpen={openAi} />}
      <BackupNotice />
      <KeysNotice />
    </BannerStack>
  );
}
