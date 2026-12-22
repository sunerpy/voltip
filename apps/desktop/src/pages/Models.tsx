import { type ProviderId } from "@voltip/shared";
import { useEffect, useRef } from "react";
import { AI_ROUTE, useRouter } from "../app/router";
import { AiModelsPane, SpeechModelsPane } from "./settings/engines/EnginesPane";

/** 语音模型 as a page of the main layout (user feedback 2026-09-28: every sidebar entry but 设置 is
 *  a page, not a dialog): the recognition providers, the local model library and the recognition
 *  options. A form-like page, so it keeps a readable measure instead of the table pages' 1440 px. */
export function SpeechModels({ section }: { section?: "local" }) {
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col p-6" data-testid="page-speech">
      <SpeechModelsPane {...(section === "local" ? { openLocal: true } : {})} />
    </div>
  );
}

/** The parts of the AI 模型 page a link scrolls to, by the test id of each. */
const AI_SECTIONS = { presets: "presets-section", providers: "providers-llm" } as const;

/** AI 模型 as a page: whether the clean-up runs, its presets, and the LLM providers behind it and
 *  voice edit. `section` (the preset menus' 管理预设…, 选择其他服务) scrolls that part into view;
 *  `provider` (`/ai/provider/<id>`) opens that provider's settings, and closing them leaves the
 *  page's own address behind, so that the same link opens them again. */
export function AiModels({
  section,
  provider,
}: {
  section?: keyof typeof AI_SECTIONS | undefined;
  provider?: ProviderId | undefined;
}) {
  const page = useRef<HTMLDivElement>(null);
  const { navigate } = useRouter();
  useEffect(() => {
    if (section === undefined) return;
    const target = page.current?.querySelector(`[data-testid="${AI_SECTIONS[section]}"]`);
    target?.scrollIntoView?.({ block: "start" });
  }, [section]);
  return (
    <div
      ref={page}
      className="mx-auto flex w-full max-w-[1100px] flex-col p-6"
      data-testid="page-ai">
      <AiModelsPane
        provider={provider}
        onProviderClosed={() => {
          if (provider !== undefined) navigate(AI_ROUTE, { replace: true });
        }}
      />
    </div>
  );
}
