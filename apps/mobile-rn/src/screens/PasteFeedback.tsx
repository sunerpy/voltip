// Optional one-shot diagnostics belong to an open Problem form. Opening the form,
// expanding the row and recording a take are never consent to transmit its log.
import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { List } from "react-native-paper";

import { type BubbleStatus, useBubble } from "../backend/bubble";
import { useI18n } from "../backend/i18n";
import { validPasteReport } from "../backend/paste-feedback";
import { Button } from "../ui/Button";
import { Hint, Mono, Section, SwitchRow, useAppTheme } from "../ui/kit";

function available(s: BubbleStatus) {
  return s.enabled && s.running && (s.pasteEnabled || s.directPasteEnabled);
}

function preview(s: BubbleStatus) {
  return s.enabled && s.running && s.pasteDebugEnabled && validPasteReport(s.pasteDebugLog)
    ? s.pasteDebugLog
    : undefined;
}

export function usePasteFeedback(problem: boolean) {
  const control = useBubble();
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [recording, setRecording] = useState(false);
  const [report, setReport] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [failed, setFailed] = useState(false);
  const starting = useRef<Promise<BubbleStatus> | undefined>(undefined);
  const owned = useRef(false);
  const revision = useRef(0);

  const clear = useCallback(() => {
    const stopping = owned.current;
    owned.current = false;
    ++revision.current;
    setRecording(false);
    setReport(undefined);
    setSelected(undefined);
    setFailed(false);
    if (stopping) void control?.recordPaste(false).catch(() => undefined);
  }, [control]);

  const update = useCallback(
    (s: BubbleStatus) => {
      setReady(available(s));
      if (!owned.current) return;
      if (!s.enabled || !s.running || !s.pasteDebugEnabled) {
        clear();
        return;
      }
      const log = preview(s);
      setReport(log);
      // The choice belongs to the displayed bytes, never to future recordings.
      setSelected((old) => (old === log ? old : undefined));
      setFailed(s.pasteDebugLog !== undefined && log === undefined);
    },
    [clear],
  );

  useFocusEffect(
    useCallback(() => {
      if (!control || !problem) return;
      const refresh = async () => {
        const request = ++revision.current;
        setReport(undefined);
        try {
          // The previous visit's stop may still be in flight. Do not mistake a
          // status from before our own start for the end of this recording.
          if (starting.current) await starting.current;
          if (request !== revision.current) return;
          const next = await control.status();
          if (request === revision.current) update(next);
        } catch {
          if (request !== revision.current) return;
          setSelected(undefined);
          if (owned.current) setFailed(true);
        }
      };
      const read = () => {
        void refresh();
      };
      const changed = control.onChange(read);
      const foreground = AppState.addEventListener("change", (state) => {
        if (state === "active") read();
      });
      read();
      return () => {
        changed.remove();
        foreground.remove();
        clear();
        setExpanded(false);
        setReady(false);
      };
    }, [control, problem, clear, update]),
  );

  const record = async () => {
    if (!control || !ready || owned.current) return;
    const request = ++revision.current;
    owned.current = true;
    setRecording(true);
    setFailed(false);
    const pending = control.recordPaste(true);
    starting.current = pending;
    try {
      const next = await pending;
      if (request !== revision.current) return;
      update(next);
      if (!next.pasteDebugEnabled) setFailed(true);
    } catch {
      if (request !== revision.current) return;
      clear();
      setFailed(true);
    } finally {
      if (starting.current === pending) starting.current = undefined;
    }
  };

  const reset = () => {
    clear();
    setExpanded(false);
  };
  const included = problem && expanded && recording && selected === report ? selected : undefined;
  // A stop or replacement may have raced the last render. Never silently drop,
  // substitute or send an unverified report when Send was pressed with it on.
  const confirm = async (expected: string) => {
    if (!control || expected !== included || !owned.current || !validPasteReport(expected))
      return false;
    const request = revision.current;
    const current = await control.status().catch(() => undefined);
    if (request !== revision.current || !owned.current) return false;
    if (current && preview(current) === expected) return true;
    if (current) update(current);
    else setReport(undefined);
    setSelected(undefined);
    return false;
  };
  return {
    visible: problem && !!control && (ready || recording),
    expanded,
    recording,
    report,
    included,
    failed,
    refreshing: selected !== undefined && report === undefined,
    toggle: () => (expanded ? reset() : setExpanded(true)),
    changeRecording: () => {
      if (recording) clear();
      else void record();
    },
    include: (value: boolean) => setSelected(value ? report : undefined),
    reset,
    confirm,
  };
}

export function PasteFeedback({
  model,
  disabled,
  configured,
}: {
  model: ReturnType<typeof usePasteFeedback>;
  disabled: boolean;
  configured: boolean;
}) {
  const { t } = useI18n();
  const theme = useAppTheme();
  if (!model.visible) return null;
  return (
    <Section>
      <List.Item
        testID="feedback-paste-toggle"
        title={t("mobile.feedback.pasteLog")}
        titleNumberOfLines={2}
        left={(props) => <List.Icon {...props} icon="clipboard-text-outline" />}
        right={(props) => (
          <List.Icon {...props} icon={model.expanded ? "chevron-up" : "chevron-down"} />
        )}
        accessibilityRole="button"
        accessibilityState={{ expanded: model.expanded, disabled }}
        onPress={model.toggle}
        disabled={disabled}
      />
      {model.expanded && (
        <>
          <View style={{ gap: 10, paddingHorizontal: 16, paddingBottom: 14 }}>
            {!model.recording ? (
              <Hint>{t("mobile.feedback.pasteAbout")}</Hint>
            ) : model.report !== undefined ? (
              <>
                <Mono
                  selectable
                  testID="feedback-paste-log"
                  style={{
                    backgroundColor: theme.colors.surfaceVariant,
                    borderRadius: 8,
                    padding: 10,
                    lineHeight: 18,
                  }}>
                  {model.report}
                </Mono>
                <Hint>{t("mobile.feedback.pasteReady")}</Hint>
              </>
            ) : !model.failed ? (
              <Hint testID="feedback-paste-waiting">{t("mobile.feedback.pasteWaiting")}</Hint>
            ) : null}
            {model.failed && (
              <Hint tone="danger" testID="feedback-paste-error">
                {t("mobile.feedback.pasteFailed")}
              </Hint>
            )}
            <Button
              compact
              mode="outlined"
              style={{ alignSelf: "flex-start" }}
              disabled={disabled}
              testID="feedback-paste-record"
              onPress={model.changeRecording}>
              {!model.recording
                ? t("mobile.feedback.pasteStart")
                : model.report
                  ? t("mobile.feedback.pasteClear")
                  : t("mobile.feedback.pasteCancel")}
            </Button>
          </View>
          {model.report && configured && (
            <SwitchRow
              testID="feedback-paste-include"
              title={t("mobile.feedback.pasteInclude")}
              description={t("mobile.feedback.pasteConsent")}
              value={model.included !== undefined}
              disabled={disabled}
              onValueChange={model.include}
            />
          )}
        </>
      )}
    </Section>
  );
}
