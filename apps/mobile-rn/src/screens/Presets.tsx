// 预设, opened from 设置 › AI 与模型 (docs/mobile-rn.md §5): the presets of the AI polish, chosen,
// copied and edited here only.
import { PresetsSection } from "../features/Presets";
import { Page } from "../ui/kit";

export function Presets() {
  return (
    <Page testID="phone-presets">
      <PresetsSection />
    </Page>
  );
}
