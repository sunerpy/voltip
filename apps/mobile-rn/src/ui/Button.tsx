// Paper's Button with the app's corner (docs/mobile-rn.md §5, the "简约中性" style): 12 dp, like
// the cards and fields, instead of Material's full pill. Everything else is Paper's.
import type { ComponentProps } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import {
  ActivityIndicator,
  Icon,
  Button as PaperButton,
  Text,
  TouchableRipple,
} from "react-native-paper";

import { useAppTheme } from "./kit";

/** The corner of a button. */
export const BUTTON_RADIUS = 12;

/** Paper draws a button 40 dp high; it takes 48 dp to touch. */
const TOUCH = { top: 4, bottom: 4 };

export function Button({ style, ...props }: ComponentProps<typeof PaperButton>) {
  return (
    <PaperButton hitSlop={TOUCH} {...props} style={[{ borderRadius: BUTTON_RADIUS }, style]} />
  );
}

/** A button as wide as its place whose label wraps, for the actions stacked in a card or at the end
 *  of a form: Paper's keeps the label on one line and cuts off what does not fit, which a long
 *  provider's name and the system's largest text need. At least 48 dp high; `busy` turns a spinner
 *  in it and refuses presses, as `disabled` does. */
export function ActionButton({
  mode = "outlined",
  icon,
  children,
  onPress,
  busy = false,
  disabled = false,
  danger = false,
  style,
  testID,
}: {
  mode?: "contained" | "outlined" | "text";
  icon?: string;
  children: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  /** The label in the error colour: something is deleted. */
  danger?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const theme = useAppTheme();
  const off = disabled || busy;
  const ink =
    disabled && !busy
      ? theme.colors.onSurfaceDisabled
      : mode === "contained"
        ? theme.colors.onPrimary
        : danger
          ? theme.colors.error
          : theme.colors.primary;
  return (
    <TouchableRipple
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={children}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      borderless
      style={[
        styles.action,
        mode === "contained" && {
          backgroundColor: disabled && !busy ? theme.colors.surfaceDisabled : theme.colors.primary,
        },
        mode === "outlined" && { borderWidth: 1, borderColor: theme.colors.outline },
        style,
      ]}>
      <View style={styles.actionInner}>
        {busy ? (
          <ActivityIndicator size={18} color={ink} />
        ) : (
          icon !== undefined && <Icon source={icon} size={18} color={ink} />
        )}
        <Text variant="labelLarge" style={[styles.actionLabel, { color: ink }]}>
          {children}
        </Text>
      </View>
    </TouchableRipple>
  );
}

const styles = StyleSheet.create({
  action: {
    minHeight: 48,
    maxWidth: "100%",
    borderRadius: BUTTON_RADIUS,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  actionInner: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  actionLabel: { flexShrink: 1, textAlign: "center" },
});
