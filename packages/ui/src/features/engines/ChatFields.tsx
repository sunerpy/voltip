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
import { useBackend } from "../../backend/BackendProvider";
import { Button } from "../../components/Button";
import { Input } from "../../components/Input";
import { Select } from "../../components/Select";
import { useT } from "../../i18n/I18nProvider";

/** Mounted only for an expanded, complete Chat Completions target. */
export function ChatFields({
  chat,
  onChange,
}: {
  chat: ChatDraft;
  onChange: (edit: ChatDraft) => void;
}) {
  const t = useT();
  const { backend } = useBackend();
  const { baseUrl, model } = chat;
  const [modes, setModes] = useState<ChatThinking[]>([]);
  useEffect(() => loadChatThinking(backend, baseUrl, model, setModes), [backend, baseUrl, model]);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-inner bg-inset p-3">
      <p className="text-aux leading-normal text-fg-muted">{t("engines.chat.scope")}</p>
      {modes.length > 0 && (
        <Select<ChatThinking | "auto">
          label={t("engines.chat.thinking")}
          value={chat.thinking ?? "auto"}
          options={chatThinkingChoices(modes, t)}
          onChange={(value) =>
            onChange({ ...chat, thinking: value === "auto" ? undefined : value })
          }
        />
      )}
      <Select
        label={t("engines.chat.maxTokens")}
        value={chat.limit}
        options={chatTokenChoices(t)}
        onChange={(limit) => onChange({ ...chat, limit })}
      />
      {chat.limit === "custom" && (
        <Input
          label={t("engines.chat.customTokens")}
          mono
          inputMode="numeric"
          value={chat.customTokens}
          onChange={(e) => onChange({ ...chat, customTokens: e.target.value })}
        />
      )}
      <p className="text-aux leading-normal text-fg-muted">{t("engines.chat.tokensHelp")}</p>
      {chatReasoningWarning(chat, modes) && (
        <p role="status" className="text-aux leading-normal text-warning">
          {t("engines.chat.reasoningWarning")}
        </p>
      )}
      <Button
        className="self-start"
        variant="text"
        size="sm"
        disabled={chat.thinking === undefined && chat.limit === "auto"}
        onClick={() => onChange(automaticChat(chat))}>
        {t("engines.chat.reset")}
      </Button>
    </div>
  );
}
