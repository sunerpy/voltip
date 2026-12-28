// When the built-in AI polish closes (docs/dictation.md §3.19), beside its name wherever it is
// shown: 「1 月 15 日关闭」, 「即将停止」 once the day has come.
import { type ProviderId, builtinClosingTag } from "@voltip/shared";
import { type StyleProp, View, type ViewStyle } from "react-native";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { Tag } from "../ui/kit";

/** The tag's words for `provider`; nothing for another service, and nothing while no closing is
 *  known. */
export function useClosingTag(provider: ProviderId | undefined): string | undefined {
  return builtinClosingTag(useUiState().refine_closing, provider, useI18n());
}

export function ClosingTag({
  provider,
  style,
}: {
  /** The service named beside it. */
  provider: ProviderId | undefined;
  style?: StyleProp<ViewStyle>;
}) {
  const tag = useClosingTag(provider);
  if (tag === undefined) return null;
  return (
    <View testID="closing-tag" style={[{ alignSelf: "flex-start", flexShrink: 1 }, style]}>
      <Tag tone="warn">{tag}</Tag>
    </View>
  );
}
