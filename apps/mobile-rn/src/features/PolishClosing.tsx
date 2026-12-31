// The closing of the built-in AI polish, told once to whoever uses it (docs/dictation.md §3.19): a
// sheet over 说话 that says why, what it means, that recognition is not affected and what to
// choose. It comes by itself, so it waits for its turn (`AutoPrompts`, which comes before every other
// prompt), and nothing is chosen for the user. The card on the page (`PolishSetup`) stays after it.
import { configuredPolishServices, refineClosingText } from "@voltip/shared";
import { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { Text } from "react-native-paper";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { useRootNavigation } from "../routes";
import { useShell } from "../shell";
import { ActionButton } from "../ui/Button";
import { useAppTheme } from "../ui/kit";
import { BottomSheet } from "../ui/Sheet";
import { ComputersApart, SetupTutorial, UsePolishService } from "./PolishSetup";

/** The sheet while it is its turn (`open`). Any answer, 稍后处理 included, is `onAnswered`: the
 *  scheduler saves it and lets it go at once. */
export function PolishClosing({ open, onAnswered }: { open: boolean; onAnswered: () => void }) {
  const theme = useAppTheme();
  const i18n = useI18n();
  const { t } = i18n;
  const shell = useShell();
  const navigation = useRootNavigation();
  const { refine_closing: closing, engines } = useUiState();
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
  }, [open]);
  const answer = onAnswered;
  if (closing === undefined) return null;
  const { title, lines } = refineClosingText(closing, i18n, "phone");
  const [why, recognition, groq] = lines;
  const ready = configuredPolishServices(engines).length > 0;
  const soft = { color: theme.colors.onSurfaceVariant };
  return (
    <BottomSheet open={open} close={answer} title={title} maxHeight={0.9} testID="polish-closing">
      <ScrollView
        bounces={false}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: 8, gap: 12 }}>
        <Text variant="bodyMedium" style={soft}>
          {why}
        </Text>
        <Text variant="bodyMedium">{recognition}</Text>
        {!ready && (
          <Text variant="bodyMedium" style={soft}>
            {groq}
          </Text>
        )}
        <ComputersApart testID="polish-closing-computers" />
        {problem !== undefined && (
          <Text
            variant="bodySmall"
            accessibilityRole="alert"
            testID="polish-closing-problem"
            style={{ color: theme.colors.error }}>
            {problem}
          </Text>
        )}
        <View style={{ gap: 8, paddingTop: 4 }}>
          <UsePolishService
            onStart={() => {
              setProblem(undefined);
            }}
            onConfigure={answer}
            onUsed={answer}
            onProblem={(text) => {
              // The page's message lies behind the sheet.
              if (shown.current) setProblem(text);
              else shell.toast(text, "danger");
            }}
          />
          <ActionButton
            testID="polish-closing-other"
            onPress={() => {
              answer();
              navigation.navigate("Ai");
            }}>
            {ready ? t("refineRetired.configureOther") : t("refineRetired.chooseOther")}
          </ActionButton>
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4 }}>
            <SetupTutorial testID="polish-closing-guide" />
            <ActionButton mode="text" testID="polish-closing-later" onPress={answer}>
              {t("refineClosing.later")}
            </ActionButton>
          </View>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
