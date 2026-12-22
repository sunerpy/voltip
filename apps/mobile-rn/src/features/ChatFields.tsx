import {
  type ChatDraft,
  type ChatThinking,
  automaticChat,
  chatReasoningWarning,
  chatThinkingChoices,
  chatTokenChoices,
  loadChatThinking,
} from "@voltip/shared";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "react-native-paper";
import { useBackend } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { Button } from "../ui/Button";
import { Hint, useAppTheme } from "../ui/kit";
import { TextInput } from "../ui/TextField";
import { SelectField } from "../ui/Select";
import { sheetColor } from "../ui/Sheet";

/** Only the local core knows the controls supported by this Chat target. */
export function ChatFields({
  chat,
  onChange,
}: {
  chat: ChatDraft;
  onChange: (edit: ChatDraft) => void;
}) {
  const { t } = useI18n();
  const theme = useAppTheme();
  const { backend } = useBackend();
  const { baseUrl, model } = chat;
  const [modes, setModes] = useState<ChatThinking[]>([]);
  useEffect(() => loadChatThinking(backend, baseUrl, model, setModes), [backend, baseUrl, model]);
  return (
    <View style={{ gap: 8 }}>
      <Hint>{t("engines.chat.scope")}</Hint>
      {modes.length > 0 && (
        <SelectField<ChatThinking | "auto">
          testID="chat-thinking"
          label={t("engines.chat.thinking")}
          value={chat.thinking ?? "auto"}
          options={chatThinkingChoices(modes, t)}
          onChange={(value) =>
            onChange({ ...chat, thinking: value === "auto" ? undefined : value })
          }
        />
      )}
      <SelectField
        testID="chat-tokens"
        label={t("engines.chat.maxTokens")}
        value={chat.limit}
        options={chatTokenChoices(t)}
        onChange={(limit) => onChange({ ...chat, limit })}
      />
      {chat.limit === "custom" && (
        <TextInput
          testID="chat-custom-tokens"
          mode="outlined"
          label={t("engines.chat.customTokens")}
          keyboardType="number-pad"
          style={{ backgroundColor: sheetColor(theme) }}
          value={chat.customTokens}
          onChangeText={(customTokens) => onChange({ ...chat, customTokens })}
        />
      )}
      <Hint>{t("engines.chat.tokensHelp")}</Hint>
      {chatReasoningWarning(chat, modes) && (
        <Text
          testID="chat-reasoning-warning"
          accessibilityLiveRegion="polite"
          variant="bodySmall"
          style={{ color: theme.voltip.warning }}>
          {t("engines.chat.reasoningWarning")}
        </Text>
      )}
      <Button
        testID="chat-reset"
        compact
        style={{ alignSelf: "flex-start" }}
        disabled={chat.thinking === undefined && chat.limit === "auto"}
        onPress={() => onChange(automaticChat(chat))}>
        {t("engines.chat.reset")}
      </Button>
    </View>
  );
}
