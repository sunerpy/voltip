// 试润色 on the 润色与问答模型 page (docs/dictation.md §3.19): the service that polishes now, tried on a
// sentence of the app's own with the preset in use, so that the user sees what it does before the
// next take. Nothing of the history or the clipboard is sent, and nothing is saved.
import { type ProviderId, fallbackRows, formatMs } from "@voltip/shared";
import { View } from "react-native";
import { Text } from "react-native-paper";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { ActionButton } from "../ui/Button";
import { Hint, INNER_RADIUS, Mono, useAppTheme } from "../ui/kit";
import { usePresetTrial } from "./Presets";

/** For a service of the user's own that can polish now; the built-in one needs no trying out. A
 *  fallback model that stands in is the one that answers, so it is the one named. */
export function TryPolish() {
  const { engines } = useUiState();
  const { active } = fallbackRows(engines, "llm");
  const provider = active?.provider ?? engines.llm_provider;
  if (!engines.refine_ready || provider === undefined || provider === "builtin") return null;
  // Another service or model is tried afresh.
  return <Trial key={`${provider}:${active?.model ?? engines.refine_model}`} provider={provider} />;
}

/** One side of the comparison: its name over the text. */
function Passage({ label, text, testID }: { label: string; text: string; testID: string }) {
  const theme = useAppTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {label}
      </Text>
      <View
        style={{ padding: 12, borderRadius: INNER_RADIUS, backgroundColor: theme.voltip.inset }}>
        <Text variant="bodyMedium" selectable testID={testID}>
          {text}
        </Text>
      </View>
    </View>
  );
}

function Trial({ provider }: { provider: ProviderId }) {
  const { t } = useI18n();
  const { engines, settings } = useUiState();
  const { pending, outcome, run } = usePresetTrial();
  const sample = t("engines.tryPolish.sample");
  const here = engines.providers.find((p) => p.id === provider)?.on_device === true;
  return (
    <View style={{ gap: 8 }} testID="try-polish">
      <ActionButton
        icon="creation-outline"
        busy={pending}
        testID="try-polish-run"
        onPress={() => {
          run({ preset: settings.engines.refine_preset }, sample);
        }}>
        {pending ? t("engines.tryPolish.running") : t("engines.tryPolish.run")}
      </ActionButton>
      <Hint>
        {here
          ? t("engines.tryPolish.helpLocal")
          : t("engines.tryPolish.help", { provider: t(`engines.provider.${provider}`) })}
      </Hint>
      <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
        {outcome?.status === "ok" && (
          <>
            <Passage
              label={t("engines.tryPolish.before")}
              text={sample}
              testID="try-polish-before"
            />
            <Passage
              label={t("engines.tryPolish.after")}
              text={outcome.text}
              testID="try-polish-after"
            />
            <Mono testID="try-polish-result">
              {t("presets.editor.trial.result", {
                model: outcome.model,
                time: formatMs(outcome.latency_ms),
              })}
            </Mono>
          </>
        )}
        {outcome?.status === "failed" && (
          <Hint tone="danger" testID="try-polish-failed">
            {t("engines.tryPolish.failed", { reason: outcome.reason })}
          </Hint>
        )}
      </View>
    </View>
  );
}
