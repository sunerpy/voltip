// Paper's Button with the app's corner (docs/mobile-rn.md §5): 11 dp instead of Material's full
// pill. Everything else is Paper's.
import type { ComponentProps } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import {
  ActivityIndicator,
  Icon,
  Button as PaperButton,
  IconButton as PaperIconButton,
  Text,
  TouchableRipple,
} from "react-native-paper";

import type { AppTheme } from "../theme/themes";
import { rgba, useAppTheme } from "./kit";

/** The corner of a button. */
export const BUTTON_RADIUS = 11;

/** Paper draws a button 40 dp high; it takes 48 dp to touch. */
const TOUCH = { top: 4, bottom: 4 };

/** An outlined button's edge: a line in the accent, lighter than a field's, which has to show where
 *  to type. */
function edge(theme: AppTheme): ViewStyle {
  return { backgroundColor: theme.voltip.control, borderColor: rgba(theme.colors.primary, 0.32) };
}

export function Button({ style, ...props }: ComponentProps<typeof PaperButton>) {
  const theme = useAppTheme();
  return (
    <PaperButton
      hitSlop={TOUCH}
      {...props}
      style={[
        { borderRadius: BUTTON_RADIUS },
        props.mode === "outlined" && props.disabled !== true && edge(theme),
        style,
      ]}
    />
  );
}

/** A button that is only an icon: 44 dp to touch. Paper's is 40, less for a smaller icon, and clips
 *  the touches past it. */
export function IconButton({ style, ...props }: ComponentProps<typeof PaperIconButton>) {
  return <PaperIconButton {...props} style={[styles.icon, style]} />;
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
  accessibilityLabel,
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
  /** Read aloud instead of the words on it, where several buttons have the same. */
  accessibilityLabel?: string;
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
      accessibilityLabel={accessibilityLabel ?? children}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      borderless
      style={[
        styles.action,
        mode === "contained" && {
          backgroundColor: disabled && !busy ? theme.colors.surfaceDisabled : theme.colors.primary,
        },
        mode === "outlined" && [{ borderWidth: 1 }, edge(theme)],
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
  icon: { width: 44, height: 44, margin: 4 },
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
