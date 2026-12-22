// The rows of a page something elsewhere can lead to (docs/mobile-rn.md §5): a search hit, or the
// summary of a setting on another page, opens the page that holds it (`Page`'s `focus`), scrolls to
// its row and tints it for a moment.
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  type HostInstance,
  type StyleProp,
  View,
  type ViewStyle,
} from "react-native";
import { useTheme } from "react-native-paper";

import { useRootNavigation } from "../routes";
import type { AppTheme } from "../theme/themes";

export interface PageFocus {
  /** The row's anchor in the settings catalogue. */
  anchor: string;
  /** Tells two visits to the same row apart. */
  visit: number;
}

interface Anchors {
  focus: PageFocus | undefined;
  /** Scrolls the page to the row. */
  reveal: (row: HostInstance) => void;
}

export const AnchorsContext = createContext<Anchors>({
  focus: undefined,
  reveal: () => undefined,
});

/** How long the row stays tinted. */
export const HIGHLIGHT_MS = 2000;

/** A row (or a card, or a group of cards) by its anchor. */
export function Anchor({
  id,
  children,
  style,
}: {
  id: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme<AppTheme>();
  const { focus, reveal } = useContext(AnchorsContext);
  const navigation = useRootNavigation();
  const row = useRef<HostInstance>(null);
  const [seen, setSeen] = useState<number | undefined>(undefined);
  const visit = focus?.anchor === id ? focus.visit : undefined;
  const lit = visit !== undefined && visit !== seen;
  useEffect(() => {
    if (!lit) return;
    const show = () => {
      if (row.current !== null) reveal(row.current);
    };
    const frame = requestAnimationFrame(() => {
      show();
      if (row.current !== null) AccessibilityInfo.sendAccessibilityEvent(row.current, "focus");
    });
    // A page still sliding in may not be laid out yet, and a scroll before that stops at the top:
    // once more when it has arrived, which moves nothing when the first one did.
    const arrived = navigation.addListener("transitionEnd", show);
    const timer = setTimeout(() => {
      setSeen(visit);
    }, HIGHLIGHT_MS);
    return () => {
      cancelAnimationFrame(frame);
      arrived();
      clearTimeout(timer);
    };
  }, [lit, visit, reveal, navigation]);
  return (
    <View
      ref={row}
      // Android drops a view that draws nothing, and measuring needs it.
      collapsable={false}
      testID={`setting-${id}`}
      style={[style, lit && { backgroundColor: theme.colors.primaryContainer }]}>
      {children}
    </View>
  );
}
