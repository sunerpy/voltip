import { usePreventRemove } from "@react-navigation/native";
import type { EditChange, EditedText, EntryEdits } from "@voltip/shared";
import { formatCount, textChars } from "@voltip/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Keyboard, View } from "react-native";
import { Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useBackend } from "../backend/BackendProvider";
import { useT } from "../backend/i18n";
import { useShell } from "../shell";
import { TextInput } from "../ui/TextField";
import { Button } from "../ui/Button";
import { Hint, useAppTheme } from "../ui/kit";

export type EditSession = {
  id: string;
  source: EditedText["source"];
  original: string;
  edits: EntryEdits;
  overwrite: boolean;
};

/** One editor owns one revision chain. Serialising background writes with the last tap
 * prevents a delayed draft from overwriting the saved version. */
export function TranscriptEditor({
  session,
  writable,
  onClose,
  onSave,
}: {
  session: EditSession;
  writable: boolean;
  onClose: () => void;
  onSave: (edits: EntryEdits) => void;
}) {
  const { backend } = useBackend();
  const shell = useShell();
  const t = useT();
  const theme = useAppTheme();
  const inset = useSafeAreaInsets();
  const [text, setText] = useState(session.edits.draft?.text ?? session.original);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<"conflict" | "saveFailed" | "discardFailed" | null>(null);
  const state = useRef(session.edits);
  const pending = useRef(Promise.resolve());
  const finishing = useRef(false);
  const input = useRef(text);
  const dirty = text !== session.original;
  const enqueue = useCallback(
    (change: EditChange) => {
      const task = pending.current.then(async () => {
        // A draft might still be in flight when the author returns to the original text.
        // Compare after previous writes, so an older draft cannot outlive that change.
        if (
          (change.kind === "discard" && !state.current.draft) ||
          (change.kind === "draft" && state.current.draft?.text === change.text)
        ) {
          return state.current;
        }
        const next = await backend.historyEdit({
          id: session.id,
          expected: state.current.revision,
          change,
        });
        state.current = next;
        return next;
      });
      pending.current = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    [backend, session.id],
  );
  const failed = useCallback((e: unknown) => {
    setFailure(String(e).includes("history_edit_conflict") ? "conflict" : "saveFailed");
  }, []);
  const draft = useCallback(
    (value: string) => {
      if (finishing.current || !writable || failure === "conflict" || failure === "discardFailed")
        return;
      const action: EditChange =
        value === session.original
          ? { kind: "discard" }
          : { kind: "draft", source: session.source, text: value };
      void enqueue(action).catch(failed);
    },
    [enqueue, failed, failure, session, writable],
  );
  useEffect(() => {
    const timer = setTimeout(() => draft(text), 1200);
    return () => clearTimeout(timer);
  }, [draft, text]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (next) => {
      if (next !== "active") draft(input.current);
    });
    return () => listener.remove();
  }, [draft]);
  const finish = useCallback(
    async (save: boolean) => {
      if (finishing.current) return;
      finishing.current = true;
      setSaving(true);
      Keyboard.dismiss();
      try {
        await pending.current;
        if (!save) {
          if (state.current.draft && writable && failure !== "conflict")
            await enqueue({ kind: "discard" });
          onClose();
        } else {
          const next = await enqueue({ kind: "save", text: input.current, source: session.source });
          onSave(next);
        }
      } catch (e) {
        finishing.current = false;
        setSaving(false);
        if (save || String(e).includes("history_edit_conflict")) failed(e);
        else setFailure("discardFailed");
      }
    },
    [enqueue, failed, failure, onClose, onSave, pending, session.source, writable],
  );
  const cancel = useCallback(() => {
    if (finishing.current) return;
    if (!dirty) {
      void finish(false);
      return;
    }
    shell.confirm({
      title: t("mobile.entry.dropTitle"),
      body: t("mobile.entry.dropBody"),
      confirmLabel: t("mobile.entry.discard"),
      cancelLabel: t("mobile.entry.resume"),
      onConfirm: () => {
        void finish(false);
      },
    });
  }, [dirty, finish, shell, t]);
  usePreventRemove(true, cancel);
  const save = () => {
    if (!dirty || !text.trim() || !writable || saving) return;
    if (session.overwrite) {
      shell.confirm({
        title: t("mobile.entry.replaceTitle"),
        body: t("mobile.entry.replaceBody"),
        confirmLabel: t("mobile.entry.replace"),
        onConfirm: () => {
          void finish(true);
        },
      });
    } else void finish(true);
  };
  const copy = () => {
    void backend.pasteText(text).then(
      (outcome) => {
        if (outcome.kind === "failed") shell.toast(t("mobile.recent.copyFailed"), "danger");
        else shell.toast(t("history.detail.copied", { n: textChars(text) }));
      },
      () => shell.toast(t("mobile.recent.copyFailed"), "danger"),
    );
  };
  return (
    <View
      style={{
        flex: 1,
        paddingHorizontal: 16 + Math.max(inset.left, inset.right),
        paddingBottom: Math.max(12, inset.bottom),
        gap: 12,
      }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Button mode="text" onPress={cancel} disabled={saving} testID="transcript-cancel">
          {t("common.cancel")}
        </Button>
        <Text style={{ color: theme.voltip.subtle }}>
          {t("mobile.entry.chars", { n: formatCount(textChars(text)) })}
        </Text>
        {writable && failure !== "conflict" ? (
          <Button
            mode="contained"
            testID="transcript-save"
            disabled={saving || !dirty || !text.trim()}
            loading={saving}
            onPress={save}>
            {t("common.save")}
          </Button>
        ) : (
          <Button mode="outlined" testID="transcript-copy" onPress={copy}>
            {t("mobile.recent.copy")}
          </Button>
        )}
      </View>
      {!writable || failure !== null ? (
        <Hint tone="danger">
          {!writable
            ? t("mobile.entry.unavailable")
            : failure === "conflict"
              ? t("mobile.entry.conflict")
              : failure === "discardFailed"
                ? t("mobile.entry.discardFailed")
                : t("mobile.entry.saveFailed")}
        </Hint>
      ) : (
        <Hint>{t("mobile.entry.privacy")}</Hint>
      )}
      <TextInput
        mode="outlined"
        testID="transcript-input"
        accessibilityLabel={t("mobile.entry.editing")}
        autoFocus
        multiline
        scrollEnabled
        textAlignVertical="top"
        editable={!saving}
        value={text}
        onChangeText={(value) => {
          input.current = value;
          setText(value);
        }}
        style={{ flex: 1, fontSize: 17, backgroundColor: theme.voltip.control }}
        contentStyle={{ paddingVertical: 16, lineHeight: 28 }}
        selectionColor={theme.colors.primary}
      />
      {(failure === "saveFailed" || failure === "discardFailed") && writable && (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button testID="transcript-copy" mode="outlined" onPress={copy}>
            {t("mobile.recent.copy")}
          </Button>
          {failure === "discardFailed" && (
            <Button testID="transcript-leave" disabled={saving} onPress={onClose}>
              {t("mobile.entry.leave")}
            </Button>
          )}
        </View>
      )}
    </View>
  );
}
