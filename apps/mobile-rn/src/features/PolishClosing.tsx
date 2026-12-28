// The closing of the built-in AI polish, told once to whoever uses it (docs/dictation.md §3.19): a
// sheet over 说话 that says why, what it means, that recognition is not affected and what to
// choose. It comes by itself, so it waits for its turn, and nothing is chosen for the user. The
// card on the page (`PolishSetup`) stays after it.
import {
  type UiState,
  configuredPolishServices,
  enginesReported,
  phoneTakeFinal,
  refineClosingText,
} from "@voltip/shared";
import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, ScrollView, View } from "react-native";
import { Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { useRootNavigation } from "../routes";
import { useShell } from "../shell";
import { ActionButton } from "../ui/Button";
import { useAppTheme } from "../ui/kit";
import { useOccupied } from "../ui/occupied";
import { BottomSheet } from "../ui/Sheet";
import { ComputersApart, SetupTutorial, UsePolishService } from "./PolishSetup";

/** The page is there first. */
export const AFTER_PAGE_MS = 500;
/** A take that has just ended: what became of it is read first. */
export const AFTER_TAKE_MS = 2500;

/** Whether the app is in front: Android pauses it under its own dialogs, such as the one that asks
 *  for the microphone. */
function useInFront(): boolean {
  const [front, setFront] = useState(true);
  useEffect(() => {
    const follow = (state: string | null | undefined) => {
      setFront(state !== "background" && state !== "inactive");
    };
    follow(AppState.currentState);
    const subscription = AppState.addEventListener("change", follow);
    return () => {
      subscription.remove();
    };
  }, []);
  return front;
}

/** A take records or is worked on, here or on a computer. */
function takeRuns({ dictation, phone_take: sent }: UiState): boolean {
  const { phase } = dictation.phase;
  return (
    phase === "listening" ||
    phase === "processing" ||
    (sent !== undefined && !phoneTakeFinal(sent.state))
  );
}

/** Nothing was recognised here and no computer is paired: the first-run page, to someone new. */
function untouched({ engines, devices, history_total, usage }: UiState): boolean {
  return (
    enginesReported(engines) &&
    devices.length === 0 &&
    history_total === 0 &&
    usage.days.every((day) => day.asr_seconds === 0 && day.refine === 0)
  );
}

/** Whether it is the sheet's turn: the core asks for it, 说话 is what the user sees, nothing is open
 *  over it, no take runs, and this is not somebody's first visit, however far that has come. Once it
 *  is there a take that starts leaves it, and so does leaving the app for the tutorial. */
function useTurn(answered: boolean): boolean {
  const state = useUiState();
  const focused = useIsFocused();
  const front = useInFront();
  const occupied = useOccupied();
  const running = takeRuns(state);
  const [shown, setShown] = useState(false);
  const [took, setTook] = useState(false);
  if (running && !took) setTook(true);
  // What a new user does first ends the first-run page, not the first visit.
  const [firstVisit, setFirstVisit] = useState(false);
  const fresh = untouched(state);
  if (fresh && !firstVisit && (running || !focused)) setFirstVisit(true);
  const wanted =
    !answered &&
    state.refine_closing?.reminder === "dialog" &&
    enginesReported(state.engines) &&
    focused;
  if (shown && !wanted) setShown(false);
  const clear = wanted && !shown && front && !occupied && !running && !fresh && !firstVisit;
  useEffect(() => {
    if (!clear) return;
    const timer = setTimeout(
      () => {
        setShown(true);
      },
      took ? AFTER_TAKE_MS : AFTER_PAGE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [clear, took]);
  return shown && wanted;
}

export function PolishClosing() {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const shell = useShell();
  const navigation = useRootNavigation();
  const { refine_closing: closing, engines } = useUiState();
  const [answered, setAnswered] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const open = useTurn(answered);
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
  }, [open]);
  // It goes at once: not being saved only brings it back with the app's next start.
  const answer = useCallback(() => {
    setAnswered(true);
    backend.invoke("refine_reminder", { reminder: "reminded" }).catch(() => undefined);
  }, [backend]);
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
