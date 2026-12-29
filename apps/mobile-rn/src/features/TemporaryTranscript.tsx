// A private working copy for results that have no editable local history row.
import { textChars } from "@voltip/shared";
import { useState } from "react";
import { Modal, View } from "react-native";
import { Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBackend } from "../backend/BackendProvider";
import { useT } from "../backend/i18n";
import { useShell } from "../shell";
import { Button } from "../ui/Button";
import { Hint, useAppTheme } from "../ui/kit";
import { TextInput } from "../ui/TextField";

export function TemporaryTranscript({ text, onClose }: { text: string; onClose: () => void }) {
  const t = useT();
  const theme = useAppTheme();
  const { backend } = useBackend();
  const shell = useShell();
  const inset = useSafeAreaInsets();
  const [value, setValue] = useState(text);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      const outcome = await backend.pasteText(value);
      if (outcome.kind === "failed") {
        setFailed(true);
        return;
      }
      shell.toast(t("history.detail.copied", { n: textChars(value) }));
      onClose();
    } catch {
      setFailed(true);
    }
  };
  return (
    <Modal visible onRequestClose={onClose} animationType="slide">
      <View
        style={{
          flex: 1,
          backgroundColor: theme.colors.background,
          paddingTop: inset.top + 12,
          paddingBottom: inset.bottom + 12,
          paddingHorizontal: 16 + Math.max(inset.left, inset.right),
          gap: 12,
        }}>
        <View
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text variant="titleMedium">{t("mobile.entry.editing")}</Text>
          <Button onPress={onClose} testID="temporary-done">
            {t("common.done")}
          </Button>
        </View>
        <Hint>{t("mobile.entry.temporary")}</Hint>
        <TextInput
          testID="temporary-transcript"
          value={value}
          autoFocus
          accessibilityLabel={t("mobile.entry.editing")}
          mode="outlined"
          multiline
          style={{ flex: 1, fontSize: 17 }}
          onChangeText={setValue}
        />
        {failed && <Hint tone="danger">{t("mobile.recent.copyFailed")}</Hint>}
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
          <Button
            mode="contained"
            disabled={!value.trim()}
            testID="temporary-copy"
            onPress={() => void copy()}>
            {t("mobile.recent.copy")}
          </Button>
          <Button
            mode="outlined"
            disabled={!value.trim()}
            onPress={() =>
              void backend.invoke("phone_share_text", { text: value }).catch(() => setFailed(true))
            }>
            {t("mobile.recent.share")}
          </Button>
        </View>
      </View>
    </Modal>
  );
}
