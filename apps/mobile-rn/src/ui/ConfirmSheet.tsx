// A confirmation asked from inside an open bottom sheet. The app's own dialog (`shell.confirm`)
// belongs to the page and would open behind the sheet, whose modal is a window of its own; this one
// opens over it, and Android's back closes it first.
import { ScrollView, View } from "react-native";
import { Text } from "react-native-paper";

import { useT } from "../backend/i18n";
import { ActionButton } from "./Button";
import { useAppTheme } from "./kit";
import { BottomSheet } from "./Sheet";

export function ConfirmSheet({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
  testID,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  testID: string;
}) {
  const theme = useAppTheme();
  const t = useT();
  return (
    <BottomSheet open={open} close={onCancel} title={title} testID={testID}>
      <ScrollView
        bounces={false}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: 8, gap: 16 }}>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {body}
        </Text>
        <View style={{ gap: 8 }}>
          <ActionButton danger testID={`${testID}-confirm`} onPress={onConfirm}>
            {confirmLabel}
          </ActionButton>
          <ActionButton mode="text" testID={`${testID}-cancel`} onPress={onCancel}>
            {t("mobile.cancel")}
          </ActionButton>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
