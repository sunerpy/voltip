import { Tabs, useT } from "@voltip/ui";
import { useCallback, useEffect, useState } from "react";
import { AI_ROUTE, type Route, SPEECH_ROUTE, useRouter } from "../app/router";
import { useSettingAnchor } from "../app/setting-anchor";
import { AiModelsPane, SpeechModelsPane } from "./settings/engines/EnginesPane";
import { PAGE_MARGINS } from "../shell/page-margins";

export type ModelsRoute = Extract<Route, { name: "speech" | "ai" }>;

const PANEL_ID = "vt-models-panel";
const tabId = (name: ModelsRoute["name"]) => `vt-models-tab-${name}`;

/** AI 与模型, a page of the main layout (docs/frontend.md §4): 语音模型 (`/speech`) and
 *  润色与问答模型 (`/ai`) as two views of one page, each with a route of its own. A form-like page, so it keeps a
 *  readable measure instead of the table pages' 1440 px. */
export function Models({ route }: { route: ModelsRoute }) {
  const { navigate } = useRouter();
  const t = useT();
  const { name, anchor } = route;
  const shown = useCallback(() => {
    navigate(name === "speech" ? SPEECH_ROUTE : AI_ROUTE, { replace: true });
  }, [navigate, name]);
  // `/speech/local` opens the drawer first (`SpeechPanel`) and keeps the anchor for its row.
  useSettingAnchor(
    route.name === "speech" && route.section === "local" ? undefined : anchor,
    shown,
  );
  return (
    <div
      className={`mx-auto flex w-full max-w-[1440px] flex-col gap-4 ${PAGE_MARGINS}`}
      data-testid="page-models">
      <Tabs<ModelsRoute["name"]>
        label={t("page.title.models")}
        value={name}
        onChange={(next) => {
          navigate({ name: next });
        }}
        items={[
          {
            value: "speech",
            label: t("page.title.speech"),
            id: tabId("speech"),
            panelId: PANEL_ID,
          },
          { value: "ai", label: t("page.title.ai"), id: tabId("ai"), panelId: PANEL_ID },
        ]}
        className="self-start"
      />
      <div
        key={name}
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabId(name)}
        data-testid={`page-${name}`}>
        {route.name === "speech" ? <SpeechPanel route={route} /> : <AiPanel route={route} />}
      </div>
    </div>
  );
}

/** 语音模型. `/speech/local` (a notice's 下载本机模型, a setting in there) opens the on-device
 *  provider's drawer and `/speech/provider/<id>` (the home page's 填写密钥) that provider's, then
 *  they become `/speech`, so that asking again opens it again. */
function SpeechPanel({ route }: { route: Extract<ModelsRoute, { name: "speech" }> }) {
  const { navigate } = useRouter();
  const wanted = route.section === "local" ? "local" : route.provider;
  const [asked, setAsked] = useState({ wanted, open: wanted, times: 0 });
  if (asked.wanted !== wanted)
    setAsked(
      wanted === undefined
        ? { ...asked, wanted }
        : { wanted, open: wanted, times: asked.times + 1 },
    );
  const { anchor } = route;
  useEffect(() => {
    if (wanted === undefined) return;
    navigate(anchor === undefined ? SPEECH_ROUTE : { name: "speech", anchor }, { replace: true });
  }, [wanted, anchor, navigate]);
  return <SpeechModelsPane key={asked.times} provider={asked.open} />;
}

/** 润色与问答模型. `/ai/provider/<id>` (「配置 AI 服务」 anywhere) opens that provider's settings, and closing
 *  them leaves the page's own address behind, so that the same link opens them again. */
function AiPanel({ route }: { route: Extract<ModelsRoute, { name: "ai" }> }) {
  const { navigate } = useRouter();
  return (
    <AiModelsPane
      provider={route.provider}
      onProviderClosed={() => {
        if (route.provider !== undefined) navigate(AI_ROUTE, { replace: true });
      }}
    />
  );
}
