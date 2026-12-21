// 设置 › 悬浮球 (docs/dictation.md §20.12; Penpot 「用量与额度」 boards 18a/18b): a talk button over
// other apps whose result goes onto the clipboard. Until the microphone, 显示在其他应用上层 and the
// notification are granted, the page lists them with the way to each; then how to talk (and how to
// tuck the bubble into the edge), 自动粘贴 (behind a disclosure the user agrees to, with the way to
// its accessibility service), 空闲时自动收起, whether the take is polished (the same switch as 说话
// and AI 模型), whether the result shows beside the bubble and whether 不复制 shows with it. The page
// reads the state again whenever it comes back into view: a permission or the accessibility
// service is granted in the system's settings, outside the app.
import { useFocusEffect } from "@react-navigation/native";
import { usageInline } from "@voltip/shared";
import { useCallback, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { Icon, Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import {
  AUTO_STOW_CHOICES,
  type AutoStowSeconds,
  type BubbleConfig,
  type BubbleControl,
  type BubbleMode,
  type BubbleStatus,
  bubbleStrings,
  grantedCount,
  useBubble,
} from "../backend/bubble";
import { useI18n } from "../backend/i18n";
import { useBuiltinInUse, useServiceUsage, useUsageNow } from "../features/Usage";
import { useShell } from "../shell";
import { Button } from "../ui/Button";
import {
  Hint,
  Lede,
  Mono,
  Page,
  Rows,
  Section,
  Segmented,
  SwitchRow,
  rgba,
  useAppTheme,
} from "../ui/kit";

function withoutDebugLog(status: BubbleStatus | undefined) {
  if (!status?.pasteDebugLog) return status;
  const next = { ...status };
  delete next.pasteDebugLog;
  return next;
}

/** The bubble's state, read again whenever the page comes into view or the app to the front. */
function useBubbleStatus(control: BubbleControl) {
  const [status, setStatus] = useState<BubbleStatus | undefined>(undefined);
  const latest = useRef(0);
  const latestSave = useRef(0);
  const read = useCallback(() => {
    const request = ++latest.current;
    control.status().then(
      (snapshot) => {
        if (request === latest.current) setStatus(snapshot);
      },
      () => undefined,
    );
  }, [control]);
  useFocusEffect(
    useCallback(() => {
      // A new take may have cleared the report already. Hide it before the refresh,
      // even if the request never returns. read() also supersedes pending reads.
      const refresh = () => {
        setStatus(withoutDebugLog);
        read();
      };
      const changed = control.onChange(refresh);
      const foreground = AppState.addEventListener("change", (next) => {
        if (next === "active") refresh();
      });
      refresh();
      return () => {
        ++latest.current;
        ++latestSave.current;
        changed.remove();
        foreground.remove();
      };
    }, [control, read]),
  );
  const configure = async (config: BubbleConfig) => {
    const save = ++latestSave.current;
    const stopping = config.enabled === false || config.pasteDebugEnabled === false;
    if (stopping) {
      ++latest.current;
      setStatus(withoutDebugLog);
    }
    const next = await control.configure(config);
    if (stopping && save === latestSave.current) {
      // A subsequent read may fail. Keep only the acknowledged stop, never a
      // whole configure snapshot that could undo another switch or restore a log.
      setStatus((previous) => {
        if (!previous) return previous;
        const updated = { ...previous, pasteDebugEnabled: next.pasteDebugEnabled };
        if (config.enabled === false) {
          updated.enabled = next.enabled;
          updated.running = next.running;
        }
        delete updated.pasteDebugLog;
        return updated;
      });
    }
    return next;
  };
  return { status, read, configure };
}

type PermissionId = "microphone" | "overlay" | "notifications";

const PERMISSION_ICON: Readonly<Record<PermissionId, string>> = {
  microphone: "microphone-outline",
  overlay: "picture-in-picture-bottom-right",
  notifications: "message-text-outline",
};

/** One permission: what it is for, and 已允许 or the way to grant it. */
function PermissionRow({
  id,
  granted,
  onGrant,
}: {
  id: PermissionId;
  granted: boolean;
  onGrant: () => void;
}) {
  const theme = useAppTheme();
  const { t } = useI18n();
  return (
    <View style={styles.permission} testID={`bubble-permission-${id}`}>
      <View
        style={[
          styles.permissionIcon,
          {
            backgroundColor: granted ? theme.voltip.okSoft : rgba(theme.colors.primary, 0.1),
          },
        ]}>
        <Icon
          source={granted ? "check" : PERMISSION_ICON[id]}
          size={18}
          color={granted ? theme.voltip.okText : theme.colors.primary}
        />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="titleSmall">{t(`mobile.bubble.${id}`)}</Text>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {t(`mobile.bubble.${id}Body`)}
        </Text>
      </View>
      {granted ? (
        <Text
          testID={`bubble-permission-${id}-granted`}
          style={[styles.granted, { color: theme.voltip.okText }]}>
          {t("mobile.bubble.granted")}
        </Text>
      ) : (
        <Button
          compact
          mode={id === "overlay" ? "contained" : "outlined"}
          testID={`bubble-permission-${id}-grant`}
          onPress={onGrant}>
          {id === "overlay" ? t("mobile.bubble.openSettings") : t("mobile.bubble.allow")}
        </Button>
      )}
    </View>
  );
}

function BubblePage({ control }: { control: BubbleControl }) {
  const theme = useAppTheme();
  const { t, locale } = useI18n();
  const { backend } = useBackend();
  const shell = useShell();
  const { settings } = useUiState();
  const { status, read, configure } = useBubbleStatus(control);
  const usage = useServiceUsage("asr");
  const builtin = useBuiltinInUse("asr");
  const now = useUsageNow();
  if (status === undefined) return <Page testID="phone-bubble">{null}</Page>;
  const done = grantedCount(status.permissions);
  const ready = done === 3;
  const save = (change: Omit<BubbleConfig, "strings">) => {
    return configure({ ...change, strings: bubbleStrings(t) }).then(
      (next) => {
        if (change.enabled === true && !next.running) {
          shell.toast(t("mobile.bubble.notStarted"), "danger");
        }
        read();
        return next;
      },
      (e: unknown) => {
        shell.toast(
          t("mobile.bubble.failed", { message: e instanceof Error ? e.message : String(e) }),
          "danger",
        );
        read();
        return undefined;
      },
    );
  };
  const enablePaste = (change: { pasteEnabled: true } | { directPasteEnabled: true }) => {
    const saveAndOpen = (options: typeof change & { acceptPasteDisclosure?: true }) => {
      void save(options).then((next) => {
        if (next === undefined) return;
        const enabled = "pasteEnabled" in change ? next.pasteEnabled : next.directPasteEnabled;
        if (!enabled) {
          // A fast tap turning off the last mode may already have revoked shared consent.
          if (!options.acceptPasteDisclosure && !next.pasteDisclosureAccepted) disclose();
          return;
        }
        if (!next.accessibilityEnabled) control.openAccessibilitySettings().catch(() => undefined);
      });
    };
    const disclose = () => {
      shell.confirm({
        title: t("mobile.bubble.pasteDisclosureTitle"),
        body: t("mobile.bubble.pasteDisclosure", { service: status.accessibilityLabel }),
        confirmLabel: t("mobile.bubble.pasteAgree"),
        cancelLabel: t("mobile.bubble.pasteDecline"),
        tone: "primary",
        onConfirm: () => saveAndOpen({ ...change, acceptPasteDisclosure: true }),
      });
    };
    // An old swipe setting covers only the gesture. The new disclosure covers both modes.
    if (status.pasteDisclosureAccepted && (status.pasteEnabled || status.directPasteEnabled)) {
      saveAndOpen(change);
    } else {
      disclose();
    }
  };
  const grant = (id: PermissionId) => () => {
    const ask =
      id === "microphone"
        ? control.requestMicrophone()
        : id === "notifications"
          ? control.requestNotifications()
          : control.openOverlaySettings().then(() => false);
    ask.then(read, read);
  };
  const canDebug =
    status.enabled && status.running && (status.pasteEnabled || status.directPasteEnabled);
  const debugSwitch = (canDebug || status.pasteDebugEnabled) && (
    <SwitchRow
      title={t("mobile.bubble.pasteDebug")}
      description={t("mobile.bubble.pasteDebugBody")}
      value={status.pasteDebugEnabled}
      onValueChange={(pasteDebugEnabled) => {
        void save({ pasteDebugEnabled });
      }}
      testID="bubble-paste-debug"
    />
  );
  return (
    <Page testID="phone-bubble" gap={20}>
      <Lede>{t("mobile.bubble.lede")}</Lede>
      <Section>
        <SwitchRow
          title={t("mobile.bubble.show")}
          description={status.running ? t("mobile.bubble.on") : t("mobile.bubble.needs")}
          value={status.running}
          disabled={!ready}
          onValueChange={(on) => {
            void save({ enabled: on });
          }}
          testID="bubble-toggle"
        />
        {!ready && (
          <View
            style={[styles.progress, { borderTopColor: theme.colors.outlineVariant }]}
            testID="bubble-progress">
            <Text style={[styles.progressText, { color: theme.voltip.warning }]}>
              {t("mobile.bubble.progress", { done, total: 3 })}
            </Text>
          </View>
        )}
      </Section>
      {!ready && (
        <Section title={t("mobile.bubble.permissions")}>
          <Rows>
            <PermissionRow
              id="microphone"
              granted={status.permissions.microphone}
              onGrant={grant("microphone")}
            />
            <PermissionRow
              id="overlay"
              granted={status.permissions.overlay}
              onGrant={grant("overlay")}
            />
            <PermissionRow
              id="notifications"
              granted={status.permissions.notifications}
              onGrant={grant("notifications")}
            />
          </Rows>
        </Section>
      )}
      {!ready && status.pasteDebugEnabled && (
        <Section title={t("mobile.bubble.gestures")}>{debugSwitch}</Section>
      )}
      {ready && (
        <>
          <Section
            title={t("mobile.bubble.mode")}
            padded
            footer={<Hint testID="bubble-stow-hint">{t("mobile.bubble.stowHint")}</Hint>}>
            <Segmented<BubbleMode>
              testID="bubble-mode"
              label={t("mobile.bubble.mode")}
              value={status.mode}
              onChange={(mode) => {
                void save({ mode });
              }}
              options={[
                { value: "hold", label: t("mobile.bubble.modeHold"), testID: "bubble-mode-hold" },
                { value: "tap", label: t("mobile.bubble.modeTap"), testID: "bubble-mode-tap" },
              ]}
            />
          </Section>
          <Section title={t("mobile.bubble.gestures")}>
            <Rows>
              <SwitchRow
                title={t("mobile.bubble.pasteEnabled")}
                description={t("mobile.bubble.pasteEnabledBody")}
                value={status.pasteEnabled}
                onValueChange={(enabled) => {
                  if (enabled) enablePaste({ pasteEnabled: true });
                  else void save({ pasteEnabled: false });
                }}
                testID="bubble-paste-enabled"
              />
              <SwitchRow
                title={t("mobile.bubble.directPasteEnabled")}
                description={t("mobile.bubble.directPasteEnabledBody")}
                value={status.directPasteEnabled}
                onValueChange={(enabled) => {
                  if (enabled) enablePaste({ directPasteEnabled: true });
                  else void save({ directPasteEnabled: false });
                }}
                testID="bubble-direct-paste-enabled"
              />
              {debugSwitch}
            </Rows>
            {status.lastPasteResult !== undefined && (
              <View style={styles.pasteService}>
                <Hint testID="bubble-last-paste">
                  {t(`mobile.bubble.lastPaste.${status.lastPasteResult}`)}
                </Hint>
              </View>
            )}
            {status.pasteDebugEnabled && status.enabled && status.running && (
              <View style={styles.pasteService}>
                {status.pasteDebugLog === undefined ? (
                  <Hint testID="bubble-paste-debug-empty">
                    {t("mobile.bubble.pasteDebugEmpty")}
                  </Hint>
                ) : (
                  <Mono
                    selectable
                    style={[styles.pasteLog, { backgroundColor: theme.colors.surfaceVariant }]}
                    testID="bubble-paste-debug-log">
                    {status.pasteDebugLog}
                  </Mono>
                )}
                <Hint>{t("mobile.bubble.pasteDebugLifetime")}</Hint>
              </View>
            )}
            {(status.pasteEnabled || status.directPasteEnabled) && !status.accessibilityEnabled && (
              <View style={styles.pasteService} testID="bubble-paste-needs-service">
                <Hint>
                  {t("mobile.bubble.pasteNeedsService", { service: status.accessibilityLabel })}
                </Hint>
                <Hint testID="bubble-paste-restricted">{t("mobile.bubble.pasteRestricted")}</Hint>
                <View style={styles.pasteButtons}>
                  <Button
                    compact
                    mode="contained"
                    testID="bubble-paste-open-settings"
                    onPress={() => {
                      control.openAccessibilitySettings().catch(() => undefined);
                    }}>
                    {t("mobile.bubble.openSettings")}
                  </Button>
                  <Button
                    compact
                    mode="outlined"
                    testID="bubble-paste-app-info"
                    onPress={() => {
                      control.openAppSettings().catch(() => undefined);
                    }}>
                    {t("mobile.bubble.openAppInfo")}
                  </Button>
                </View>
              </View>
            )}
          </Section>
          <Section
            title={t("mobile.bubble.autoStow")}
            padded
            footer={<Hint testID="bubble-auto-stow-hint">{t("mobile.bubble.autoStowHint")}</Hint>}>
            <Segmented<`${AutoStowSeconds}`>
              label={t("mobile.bubble.autoStow")}
              testID="bubble-auto-stow"
              value={`${status.autoStowSeconds}`}
              onChange={(seconds) => {
                void save({
                  autoStowSeconds: AUTO_STOW_CHOICES.find((choice) => `${choice}` === seconds) ?? 0,
                });
              }}
              options={AUTO_STOW_CHOICES.map((seconds) => ({
                value: `${seconds}`,
                label:
                  seconds === 0
                    ? t("mobile.bubble.autoStowOff")
                    : t("mobile.bubble.autoStowSeconds", { n: seconds }),
                testID: `bubble-auto-stow-${seconds === 0 ? "off" : seconds}`,
              }))}
            />
          </Section>
          <Section title={t("mobile.bubble.result")}>
            <Rows>
              <SwitchRow
                title={t("mobile.bubble.refine")}
                description={t("mobile.bubble.refineBody")}
                value={settings.engines.refine_enabled}
                onValueChange={(refine_enabled) => {
                  void backend.invoke("settings_set_engines", {
                    engines: { ...settings.engines, refine_enabled },
                  });
                }}
                testID="bubble-refine"
              />
              <SwitchRow
                title={t("mobile.bubble.showResult")}
                description={t("mobile.bubble.showResultBody")}
                value={status.showResult}
                onValueChange={(showResult) => {
                  void save({ showResult });
                }}
                testID="bubble-show-result"
              />
              <SwitchRow
                title={t("mobile.bubble.showDiscard")}
                description={
                  status.showResult
                    ? t("mobile.bubble.showDiscardBody")
                    : t("mobile.bubble.showDiscardNeeds")
                }
                value={status.showDiscard}
                disabled={!status.showResult}
                onValueChange={(showDiscard) => {
                  void save({ showDiscard });
                }}
                testID="bubble-show-discard"
              />
            </Rows>
          </Section>
          {builtin && usage.tone !== "pending" && (
            <Hint testID="bubble-usage">
              {t("mobile.bubble.usage", { usage: usageInline(usage, now, locale) })}
            </Hint>
          )}
        </>
      )}
      <View style={{ gap: 4 }}>
        <Hint>{t("mobile.bubble.vendor")}</Hint>
        <Button
          compact
          style={{ alignSelf: "flex-start" }}
          testID="bubble-vendor"
          onPress={() => {
            backend.guideOpen("bubble", locale).catch(() => undefined);
          }}>
          {t("mobile.bubble.vendorLink")}
        </Button>
      </View>
    </Page>
  );
}

export function Bubble() {
  const control = useBubble();
  if (control === undefined) return null;
  return <BubblePage control={control} />;
}

const styles = StyleSheet.create({
  progress: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginHorizontal: 16,
    paddingVertical: 12,
  },
  progressText: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  permission: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  permissionIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  granted: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  pasteService: { paddingHorizontal: 16, paddingBottom: 14, gap: 8 },
  pasteLog: { borderRadius: 8, padding: 10, lineHeight: 18 },
  pasteButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
