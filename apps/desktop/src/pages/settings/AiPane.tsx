import { SettingsPane } from "@voltip/ui";
import { PolishPart } from "./PolishPart";
import { ServicesPart } from "./ServicesPart";
import { ScenesPart, WordsPart } from "./scenes/ScenesPart";

/** 设置 › AI 与模型 (docs/frontend.md §4): what AI polish does with a take, the services that recognise
 *  and polish it, the scenes, and the words it is corrected by. */
export function AiPane() {
  return (
    <SettingsPane data-testid="ai-models-pane">
      <PolishPart />
      <ServicesPart />
      <ScenesPart />
      <WordsPart />
    </SettingsPane>
  );
}
