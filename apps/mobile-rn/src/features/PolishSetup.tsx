// Setting up the AI polish with a service of the user's own (docs/dictation.md §3.19): why nothing
// polishes while something asks for it, with the way on; the button that takes a service that is
// ready, or the way to Groq's form while there is none; and the notice of the built-in polish's end
// on 说话, with the other ways on. A saved key alone switches nothing: text goes to a service only
// after its button was pressed.
import {
  type PolishService,
  type ProviderId,
  configuredPolishServices,
  polishGap,
  polishStatusText,
  saveResultText,
  serviceTarget,
  setPolishEnabled,
  switchProvider,
} from "@voltip/shared";
import { type ReactNode, useCallback, useState } from "react";
import { View } from "react-native";
import { Icon, Text } from "react-native-paper";

import { useBackend, useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { useWriting } from "../hooks/useWriting";
import { useRootNavigation } from "../routes";
import { useShell } from "../shell";
import { ActionButton, IconButton } from "../ui/Button";
import { Hint, Section, StateLine, useAppTheme } from "../ui/kit";
import { OptionSheet } from "../ui/Select";

/** Where a take's text goes once `service` polishes it. */
function useTextTarget(): (service: PolishService) => string {
  const { t } = useI18n();
  return ({ provider, host }) => {
    const target = serviceTarget(provider, host ?? "", t);
    return target === undefined
      ? t("engines.privacy.textLocal")
      : t("engines.privacy.textSent", { target });
  };
}

/** What stands in the way of the polish, in the words every page uses, and the ways on; nothing
 *  while it runs, or while neither the switch nor the scene picked asks for it. */
export function PolishGap({ testID, children }: { testID: string; children: ReactNode }) {
  const theme = useAppTheme();
  const i18n = useI18n();
  const gap = polishGap(useUiState());
  if (gap === undefined) return null;
  const { label, detail } = polishStatusText(gap, i18n);
  return (
    <View
      style={{ alignItems: "flex-start", paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}
      testID={testID}>
      <StateLine tone="warning" small>
        {label}
      </StateLine>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        {detail}
      </Text>
      {children}
    </View>
  );
}

/** 「配置 AI 服务」: the settings of the service chosen, which lacks something, or the 润色与问答模型 page
 *  while none is chosen. */
export function ConfigurePolish({ testID }: { testID: string }) {
  const { t } = useI18n();
  const navigation = useRootNavigation();
  const provider = polishGap(useUiState())?.provider;
  return (
    <ActionButton
      testID={testID}
      onPress={() => {
        navigation.navigate("Ai", provider === undefined ? undefined : { provider });
      }}>
      {t("polish.configure")}
    </ActionButton>
  );
}

/** The first way on: 「使用已配置的 …」 for the one service that is ready, a sheet of them when
 *  there are more, 「配置 Groq 密钥」 while there is none. Each names who gets the text before it is
 *  chosen. */
export function UsePolishService({ disabled = false }: { disabled?: boolean }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const shell = useShell();
  const navigation = useRootNavigation();
  const services = configuredPolishServices(useUiState().engines);
  const target = useTextTarget();
  const { busy, write } = useWriting<"use">();
  const [choosing, setChoosing] = useState(false);
  const close = useCallback(() => {
    setChoosing(false);
  }, []);
  const use = async (provider: ProviderId) => {
    const result = await write("use", () => switchProvider(backend, "llm", provider));
    if (result === undefined) return;
    shell.toast(
      saveResultText(result, { provider, mode: "use" }, t),
      result.ok ? "neutral" : "danger",
    );
  };
  const [first] = services;
  if (first === undefined)
    return (
      <ActionButton
        mode="contained"
        disabled={disabled}
        testID="polish-setup-groq"
        onPress={() => {
          navigation.navigate("Ai", { provider: "groq" });
        }}>
        {t("refineRetired.configureGroq")}
      </ActionButton>
    );
  const label = (text: string) => (busy === undefined ? text : t("engines.saving"));
  if (services.length === 1)
    return (
      <View style={{ gap: 6 }}>
        <ActionButton
          mode="contained"
          busy={busy !== undefined}
          disabled={disabled}
          testID="polish-use"
          onPress={() => void use(first.provider)}>
          {label(
            t("refineRetired.useConfigured", { provider: t(`engines.provider.${first.provider}`) }),
          )}
        </ActionButton>
        <Hint testID="polish-use-target">{target(first)}</Hint>
      </View>
    );
  return (
    <>
      <ActionButton
        mode="contained"
        icon="chevron-down"
        busy={busy !== undefined}
        disabled={disabled}
        testID="polish-choose"
        onPress={() => {
          setChoosing(true);
        }}>
        {label(t("refineRetired.chooseConfigured"))}
      </ActionButton>
      <OptionSheet
        open={choosing}
        title={t("refineRetired.chooseConfigured")}
        options={services.map((s) => ({
          value: s.provider,
          label: t("refineRetired.configured", {
            provider: t(`engines.provider.${s.provider}`),
            model: s.model,
          }),
          description: target(s),
        }))}
        value={undefined}
        choose={(provider) => {
          close();
          void use(provider);
        }}
        close={close}
        testID="polish-choose"
      />
    </>
  );
}

/** 「查看教程」: the guide's page on setting up Groq, with pictures. */
export function SetupTutorial({ testID }: { testID: string }) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  return (
    <ActionButton
      mode="text"
      icon="open-in-new"
      testID={testID}
      onPress={() => {
        backend.guideOpen("groq", locale).catch(() => undefined);
      }}>
      {t("refineRetired.guide")}
    </ActionButton>
  );
}

/** 「内置 AI 润色已停止」 on 说话 (`UiState.refine_retired`): recognition goes on as before, and what
 *  can be done about the polish. It stays until a service of the user's own is chosen, nothing asks
 *  for the polish any more, or it is closed. */
export function RefineRetired() {
  const theme = useAppTheme();
  const { backend } = useBackend();
  const { t } = useI18n();
  const shell = useShell();
  const navigation = useRootNavigation();
  const { refine_retired: retired, settings, engines, devices } = useUiState();
  const { busy, write } = useWriting<"off">();
  if (retired === undefined) return null;
  const configured = configuredPolishServices(engines).length > 0;
  const recognitionOnly = async () => {
    const result = await write("off", () => setPolishEnabled(backend, false));
    if (result === undefined) return;
    if (result.ok) {
      shell.toast(t("mobile.refineRetired.turnedOff"), "neutral");
      return;
    }
    // Without an answer in time it is no error yet: the polish may be off already.
    shell.toast(
      result.unknown === true
        ? t("engines.saveResult.unknown")
        : t("mobile.toast.error", { message: result.reason }),
      "danger",
    );
  };
  return (
    <Section padded testID="refine-retired">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Icon source="creation-outline" size={22} color={theme.colors.primary} />
        <Text variant="titleMedium" accessibilityRole="header" style={{ flex: 1 }}>
          {t("refineRetired.title")}
        </Text>
        <IconButton
          icon="close"
          size={20}
          accessibilityLabel={t("refineRetired.close")}
          testID="refine-retired-close"
          style={{ width: 48, height: 48, margin: 0, marginRight: -12 }}
          onPress={() => {
            backend.invoke("refine_retired_close").catch(() => undefined);
          }}
        />
      </View>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {t("mobile.refineRetired.body")}
      </Text>
      {devices.length > 0 && (
        <Text
          variant="bodyMedium"
          testID="refine-retired-computers"
          style={{ color: theme.colors.onSurfaceVariant }}>
          {t("mobile.refineRetired.computers")}
        </Text>
      )}
      <View style={{ gap: 8 }}>
        <UsePolishService disabled={busy !== undefined} />
        <ActionButton
          testID="refine-retired-other"
          onPress={() => {
            navigation.navigate("Ai");
          }}>
          {configured ? t("refineRetired.configureOther") : t("refineRetired.chooseOther")}
        </ActionButton>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4 }}>
          {/* Off already: only a scene asks for the polish, and the scenes are below. */}
          {settings.engines.refine_enabled && (
            <ActionButton
              mode="text"
              busy={busy !== undefined}
              testID="refine-retired-off"
              onPress={() => void recognitionOnly()}>
              {t("refineRetired.recognitionOnly")}
            </ActionButton>
          )}
          <SetupTutorial testID="refine-retired-guide" />
        </View>
      </View>
      {retired.scenes > 0 && (
        <View
          testID="refine-retired-scenes"
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
          <Text variant="bodySmall" style={{ flexShrink: 1, color: theme.colors.onSurfaceVariant }}>
            {t("refineRetired.scenes", { n: retired.scenes })}
          </Text>
          <ActionButton
            mode="text"
            testID="refine-retired-open-scenes"
            onPress={() => {
              navigation.navigate("Scenes");
            }}>
            {t("refineRetired.openScenes")}
          </ActionButton>
        </View>
      )}
    </Section>
  );
}
