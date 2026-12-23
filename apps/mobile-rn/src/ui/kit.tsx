// The phone's building blocks on Material Design 3 (docs/mobile-rn.md §5): react-native-paper's
// components in the theme's palette (theme/themes.ts): grouped lists of rows on cards over the
// theme's page and its lights, a quiet title above each group, 16 dp from the edges; the accent is
// kept for what can be pressed or is selected. Every touch target is at least 48 dp
// (Paper's list rows and buttons already are).
import {
  Children,
  useContext,
  type ComponentProps,
  type ReactNode,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  type HostInstance,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  type ScrollViewInstance,
  type StyleProp,
  StyleSheet,
  type TextStyle,
  View,
  type ViewStyle,
  useWindowDimensions,
} from "react-native";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import type { Tone as LabelTone } from "@voltip/shared";
import {
  AnimatedFAB,
  Icon,
  List,
  Searchbar,
  Surface,
  Text,
  TouchableRipple,
} from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, Ellipse, RadialGradient, Stop } from "react-native-svg";

import { type AppTheme, type AuroraSpot, RADIUS } from "../theme/themes";
import { useAppTheme } from "../theme/useAppTheme";
import { AnchorsContext, type PageFocus } from "./anchors";
import { RowTile, TILE_ROW_TEXT, type TileHue } from "./IconTile";
import { useReducedMotion } from "./motion";
import { besideRail, isRailWindow } from "./rail";
import { ToggleMark } from "./Toggle";

export { useAppTheme };

/** The corner of a card (Sections, tiles, notices). */
export const CARD_RADIUS = RADIUS.card;
/** The corner of a block inside a card. */
export const INNER_RADIUS = RADIUS.inner;

/** The bar over a pushed page (navigation.tsx): its height below the status bar. */
export const HEADER_HEIGHT = 64;

/** The theme's lights (themes.ts `auroraOf`), as wide and tall as the window and fixed behind what
 *  scrolls. A view that does not start at the window's top says how far down it starts (`top`), so
 *  the bar over a page and the page itself show one continuous picture. */
export function Aurora({ top = 0, testID = "aurora" }: { top?: number; testID?: string }) {
  const theme = useAppTheme();
  const { width, height } = useWindowDimensions();
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
      testID={testID}>
      <Lights
        spots={theme.voltip.aurora}
        width={width}
        height={height}
        style={{ position: "absolute", left: 0, top: -top }}
      />
    </View>
  );
}

/** Radial lights in a box of `width` × `height`. */
export function Lights({
  spots,
  width,
  height,
  style,
}: {
  spots: readonly AuroraSpot[];
  width: number;
  height: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Svg width={width} height={height} style={style}>
      <Defs>
        {spots.map((spot, i) => (
          <RadialGradient key={spot.color} id={`aurora-${i}`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={spot.color} stopOpacity={spot.opacity} />
            <Stop offset="1" stopColor={spot.color} stopOpacity={0} />
          </RadialGradient>
        ))}
      </Defs>
      {spots.map((spot, i) => (
        <Ellipse
          key={spot.color}
          cx={spot.cx * width}
          cy={spot.cy * height}
          rx={spot.rx * width}
          ry={spot.ry * height}
          fill={`url(#aurora-${i})`}
        />
      ))}
    </Svg>
  );
}

/** How far below the window's top a pushed page starts: under the status bar and its bar. */
export function useBelowHeader(): number {
  return useSafeAreaInsets().top + HEADER_HEIGHT;
}

/** A soft shadow under a card; the flat themes have none. */
export function cardShadow(theme: AppTheme, y = 8, blur = 24, opacity = 0.07): ViewStyle {
  return theme.voltip.flat ? {} : floatShadow(theme, y, blur, opacity);
}

/** The shadow under what floats over the page, in every theme. */
export function floatShadow(theme: AppTheme, y: number, blur: number, opacity: number): ViewStyle {
  const alpha = theme.dark ? Math.min(0.45, opacity * 3.5) : opacity;
  return { boxShadow: `0 ${y}px ${blur}px ${rgba(theme.voltip.shadow, alpha)}` };
}

/** `#rrggbb` at `alpha`. */
export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The widest a page's column gets: on a tablet, an unfolded phone or a phone on its side the
 *  page's blocks keep a phone's reading width, centred (docs/mobile-rn.md §5). */
export const PAGE_MAX_WIDTH = 720;

/** The room left above a row a page scrolls to: its part's title stays in view. */
const REVEAL_ABOVE = 72;

/** A screen's scrolling body: 16 dp from the edges and from the system's side insets (a phone on
 *  its side has its navigation bar and camera cutout there), its blocks 16 dp apart in a column at
 *  most [PAGE_MAX_WIDTH] wide, over the theme's lights, scrolled clear of the keyboard. A tab's page
 *  starts under the status bar with its own title and runs under the floating tab dock; on a phone
 *  on its side the tabs are a rail at the left ([isRailWindow]), and the page starts beside it. Opened with `focus`, it scrolls to that row (`Anchor`). */
export function Page({
  children,
  testID,
  onEndReached,
  gap = 16,
  title,
  focus,
}: {
  children: ReactNode;
  testID?: string;
  /** Called when the end of the content scrolls into view (paged lists). */
  onEndReached?: () => void;
  gap?: number;
  /** A tab's own title block ([TabTitle]), first on the page. */
  title?: ReactNode;
  /** The row the page was opened for. */
  focus?: PageFocus | undefined;
}) {
  const theme = useAppTheme();
  // A page pushed on the stack runs to the bottom of the screen (edge to edge): its end stays above
  // the navigation bar. Under the tabs the dock floats over the page: its end scrolls clear of it.
  const dock = useContext(BottomTabBarHeightContext);
  const inTabs = dock !== undefined;
  const insets = useSafeAreaInsets();
  const belowHeader = useBelowHeader();
  const window = useWindowDimensions();
  const rail = inTabs && isRailWindow(window.width, window.height);
  // Beside the rail the end stays above the navigation bar, as on a pushed page.
  const bottom = inTabs && !rail ? dock : insets.bottom;
  const scroll = useRef<ScrollViewInstance>(null);
  const column = useRef<HostInstance>(null);
  const reveal = useCallback((row: HostInstance) => {
    if (column.current === null) return;
    row.measureLayout(column.current, (_x, y) => {
      scroll.current?.scrollTo({
        y: Math.max(0, y + styles.page.padding - REVEAL_ABOVE),
        animated: false,
      });
    });
  }, []);
  const anchors = useMemo(() => ({ focus, reveal }), [focus, reveal]);
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Aurora top={inTabs ? 0 : belowHeader} />
      <ScrollView
        ref={scroll}
        testID={testID}
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.page,
          {
            paddingBottom: 32 + bottom,
            paddingLeft: rail ? besideRail(insets.left) : 16 + insets.left,
            paddingRight: 16 + insets.right,
          },
          inTabs && { paddingTop: insets.top + 8 },
        ]}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={64}
        onScroll={
          onEndReached === undefined
            ? undefined
            : ({ nativeEvent: e }) => {
                if (e.layoutMeasurement.height + e.contentOffset.y >= e.contentSize.height - 240)
                  onEndReached();
              }
        }>
        <View
          ref={column}
          style={[styles.column, { gap }]}
          testID={testID === undefined ? undefined : `${testID}-column`}>
          <AnchorsContext.Provider value={anchors}>
            {title}
            {children}
          </AnchorsContext.Provider>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** A tab's title (board 03): 30 dp bold over a line of its state, a round button at its right.
 *  It scrolls with the page. */
export function TabTitle({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: ReactNode;
  right?: ReactNode;
}) {
  const theme = useAppTheme();
  return (
    <View style={styles.tabTitle}>
      <View style={{ flex: 1, gap: 4, paddingTop: 8 }}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{
            fontSize: 30,
            lineHeight: 38,
            fontWeight: "700",
            color: theme.colors.onBackground,
          }}>
          {title}
        </Text>
        {subtitle}
      </View>
      {right}
    </View>
  );
}

/** A round button on the page (board 03's 本机 beside the title): 44 dp, glass on the pair. */
export function RoundButton({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useAppTheme();
  return (
    <TouchableRipple
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      borderless
      hitSlop={2}
      style={[
        styles.round,
        { backgroundColor: theme.voltip.control, borderColor: theme.voltip.controlEdge },
        cardShadow(theme, 6, 16, 0.08),
      ]}>
      <Icon source={icon} size={22} color={theme.colors.onSurfaceVariant} />
    </TouchableRipple>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  /** Before the label; the quick fix's 词典 | 替换规则 has none (board 13). */
  icon?: string;
  disabled?: boolean;
  testID?: string;
}

/** Two or three choices in a pill (board 03's 发送到 MacBook Pro / 在手机上识别): the chosen one
 *  raised on its track. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  oneLine = false,
  disabled = false,
  testID,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  /** Labels that hold a name someone chose, of any length, are cut to one line; the others take
   *  the lines they need. */
  oneLine?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  const theme = useAppTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[
        styles.segmented,
        { backgroundColor: theme.voltip.track, borderColor: theme.voltip.controlEdge },
      ]}>
      {options.map((option) => {
        const chosen = option.value === value;
        const off = disabled || option.disabled === true;
        return (
          <TouchableRipple
            key={option.value}
            testID={option.testID}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: chosen, disabled: off }}
            disabled={off}
            borderless
            // 36 dp drawn, 48 dp to touch.
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => {
              if (!chosen) onChange(option.value);
            }}
            style={[
              styles.segment,
              chosen && { backgroundColor: theme.voltip.thumb },
              // In a flat theme the accent is the ink: an edge marks the choice.
              chosen && theme.voltip.flat && { borderColor: theme.colors.outline },
              chosen && theme.voltip.glass && !theme.dark && cardShadow(theme, 2, 8, 0.12),
              off && !chosen && { opacity: 0.5 },
            ]}>
            <View style={styles.segmentInner}>
              {option.icon !== undefined && (
                <Icon
                  source={option.icon}
                  size={16}
                  color={chosen ? theme.colors.primary : theme.voltip.subtle}
                />
              )}
              <Text
                numberOfLines={oneLine ? 1 : undefined}
                style={{
                  flexShrink: 1,
                  fontSize: 13,
                  lineHeight: 18,
                  fontWeight: chosen ? "600" : "500",
                  textAlign: "center",
                  color: chosen ? theme.colors.primary : theme.colors.onSurfaceVariant,
                }}>
                {option.label}
              </Text>
            </View>
          </TouchableRipple>
        );
      })}
    </View>
  );
}

/** A quiet pill on the page that opens a choice (board 03's 场景 · 不使用场景 ⌄). */
export function Chip({
  icon,
  children,
  onPress,
  label,
  disabled,
  testID,
}: {
  icon?: string;
  children: ReactNode;
  onPress?: () => void;
  label?: string;
  disabled?: boolean;
  testID?: string;
}) {
  const theme = useAppTheme();
  return (
    <TouchableRipple
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      borderless
      hitSlop={{ top: 8, bottom: 8 }}
      style={[
        styles.chip,
        { backgroundColor: theme.voltip.control, borderColor: theme.voltip.controlEdge },
        disabled === true && { opacity: 0.5 },
      ]}>
      <View style={styles.chipInner}>
        {icon !== undefined && (
          <Icon source={icon} size={14} color={theme.colors.onSurfaceVariant} />
        )}
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: "500",
            color: theme.colors.onSurface,
          }}>
          {children}
        </Text>
        {onPress !== undefined && (
          <Icon source="chevron-down" size={14} color={theme.voltip.subtle} />
        )}
      </View>
    </TouchableRipple>
  );
}

/** Filters in a row that scrolls sideways, one of them chosen. */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const theme = useAppTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.filters}
      contentContainerStyle={styles.filtersInner}
      accessibilityLabel={label}>
      {options.map((option) => {
        const chosen = option.value === value;
        const ink = chosen ? theme.colors.primary : theme.colors.onSurfaceVariant;
        return (
          <TouchableRipple
            key={option.value}
            testID={option.testID}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: chosen }}
            borderless
            // The list clips what reaches past it: its own padding has the room for this.
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => {
              onChange(option.value);
            }}
            style={[
              styles.filter,
              chosen
                ? {
                    backgroundColor: theme.colors.primaryContainer,
                    borderColor: rgba(theme.colors.primary, 0.3),
                  }
                : {
                    backgroundColor: theme.voltip.control,
                    borderColor: theme.voltip.controlEdge,
                  },
            ]}>
            <View style={styles.chipInner}>
              {option.icon !== undefined && <Icon source={option.icon} size={16} color={ink} />}
              <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: "500", color: ink }}>
                {option.label}
              </Text>
            </View>
          </TouchableRipple>
        );
      })}
    </ScrollView>
  );
}

/** The field that searches the page it is on: a card's glass, the whole width. */
export function SearchField({ style, ...props }: ComponentProps<typeof Searchbar>) {
  const theme = useAppTheme();
  return (
    <Searchbar
      mode="bar"
      // By name, as every other icon of the app: from its own copy of the set (App.tsx).
      icon="magnify"
      clearIcon="close"
      autoCapitalize="none"
      autoCorrect={false}
      {...props}
      style={[
        styles.search,
        { backgroundColor: theme.voltip.card, borderColor: theme.voltip.cardEdge },
        style,
      ]}
      inputStyle={styles.searchText}
    />
  );
}

/** The sentence under a screen's title, before its first block. */
export function Lede({ children }: { children: ReactNode }) {
  const theme = useAppTheme();
  return (
    <Text
      variant="bodyMedium"
      style={{ color: theme.colors.onSurfaceVariant, paddingHorizontal: 4 }}>
      {children}
    </Text>
  );
}

/** Small print under a block. */
export function Hint({
  children,
  tone,
  testID,
}: {
  children: ReactNode;
  tone?: "danger" | "muted";
  testID?: string;
}) {
  const theme = useAppTheme();
  return (
    <Text
      testID={testID}
      variant="bodySmall"
      style={{
        color: tone === "danger" ? theme.colors.error : theme.colors.onSurfaceVariant,
        paddingHorizontal: 4,
      }}>
      {children}
    </Text>
  );
}

/** The title above a group (a [Section]'s, or a page's own block): small and grey, so the accent
 *  stays for what can be pressed. */
export function SectionTitle({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
}) {
  const theme = useAppTheme();
  return (
    <Text
      variant="titleSmall"
      accessibilityRole="header"
      style={[{ color: theme.colors.onSurfaceVariant, fontSize: 13, lineHeight: 18 }, style]}>
      {children}
    </Text>
  );
}

/** A part of a settings page (`SETTINGS_PARTS`): its name over its cards. */
export function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const theme = useAppTheme();
  return (
    <View style={{ gap: 12 }} testID={`part-${id}`}>
      <Text
        variant="titleMedium"
        accessibilityRole="header"
        style={{ color: theme.colors.onBackground, paddingHorizontal: 4 }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A group of rows: its title, the rows on one card with a hairline, dividers between them, a note
 *  under it. What stands at the title's right goes under it where both do not fit on one line. */
export function Section({
  title,
  right,
  footer,
  children,
  testID,
  padded = false,
}: {
  title?: string;
  right?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  testID?: string;
  /** Content that is not rows (a form, a card body): 16 dp inside the container. */
  padded?: boolean;
}) {
  const theme = useAppTheme();
  return (
    <View style={{ gap: 8 }} testID={testID}>
      {(title !== undefined || right !== undefined) && (
        <View style={styles.sectionHead}>
          {title !== undefined && <SectionTitle style={styles.sectionTitle}>{title}</SectionTitle>}
          {right}
        </View>
      )}
      <Surface
        mode="flat"
        elevation={0}
        style={[
          styles.group,
          {
            backgroundColor: theme.voltip.card,
            borderColor: theme.voltip.cardEdge,
            borderRadius: theme.voltip.radius.card,
          },
          cardShadow(theme),
          padded && styles.groupPadded,
        ]}>
        {children}
      </Surface>
      {footer !== undefined && (typeof footer === "string" ? <Hint>{footer}</Hint> : footer)}
    </View>
  );
}

/** The hairline between two rows of a [Section]; past the tile of the row under it. */
export function RowDivider({ inset = 16 }: { inset?: number }) {
  const theme = useAppTheme();
  return (
    <View
      testID="row-divider"
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.colors.outlineVariant,
        marginLeft: inset,
      }}
    />
  );
}

/** Whether a row leads with a tile: its own `icon`, or that of the row an anchor wraps. */
function leadsWithTile(child: ReactNode): boolean {
  if (!isValidElement<{ icon?: unknown; children?: ReactNode }>(child)) return false;
  if (child.props.icon !== undefined) return true;
  return Children.toArray(child.props.children).slice(0, 1).some(leadsWithTile);
}

/** Rows with a divider between each two (arrays and conditional rows flattened first). */
export function Rows({ children }: { children: ReactNode }) {
  const shown = Children.toArray(children);
  return (
    <>
      {shown.map((child, i) => (
        <View key={isValidElement(child) && child.key !== null ? child.key : i}>
          {i > 0 && <RowDivider {...(leadsWithTile(child) ? { inset: TILE_ROW_TEXT } : {})} />}
          {child}
        </View>
      ))}
    </>
  );
}

/** A row's text is never cut: at a large font size it takes the lines it needs. */
const ALL_LINES = 0;

/** A row's title, a little heavier than what it is set to. */
export const ROW_TITLE: TextStyle = { fontWeight: "500" };

/** A row that opens a page: its tile, title, what the page is set to, a chevron. */
export function NavRow({
  icon,
  hue,
  title,
  description,
  badge,
  note,
  onPress,
  testID,
  disabled,
}: {
  icon?: string;
  hue?: TileHue;
  title: string;
  description?: string | undefined;
  /** A short tag under the description. */
  badge?: ReactNode;
  /** Something that needs attention there, in the warning colour. */
  note?: string | undefined;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
}) {
  const theme = useAppTheme();
  return (
    <List.Item
      testID={testID}
      title={title}
      titleStyle={ROW_TITLE}
      titleNumberOfLines={ALL_LINES}
      description={
        note === undefined && badge === undefined
          ? description
          : ({ color, fontSize }) => (
              <>
                {description !== undefined && (
                  <Text style={{ color, fontSize }}>{description}</Text>
                )}
                {badge}
                {note !== undefined && (
                  <Text variant="bodySmall" style={{ color: theme.voltip.warning }}>
                    {note}
                  </Text>
                )}
              </>
            )
      }
      descriptionNumberOfLines={ALL_LINES}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      left={icon === undefined ? undefined : () => <RowTile icon={icon} hue={hue} />}
      right={(p) => <RowEnd {...p} icon="chevron-right" />}
    />
  );
}

/** What a row does, at its end and in its middle however many lines its text takes. */
export function RowEnd({ style, ...props }: ComponentProps<typeof List.Icon>) {
  return <List.Icon {...props} style={[style, { alignSelf: "center" }]} />;
}

/** A row with a switch: the whole row toggles it. */
export function SwitchRow({
  icon,
  hue,
  title,
  description,
  value,
  onValueChange,
  disabled,
  testID,
}: {
  icon?: string;
  hue?: TileHue;
  title: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <List.Item
      testID={testID}
      title={title}
      titleStyle={ROW_TITLE}
      titleNumberOfLines={ALL_LINES}
      description={description}
      descriptionNumberOfLines={ALL_LINES}
      disabled={disabled}
      onPress={() => {
        onValueChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: disabled === true }}
      left={icon === undefined ? undefined : () => <RowTile icon={icon} hue={hue} />}
      right={() => (
        <View style={styles.switchWrap} pointerEvents="none">
          <ToggleMark value={value} {...(disabled === undefined ? {} : { disabled })} />
        </View>
      )}
    />
  );
}

/** A read-only fact: its label left, the value right (and wrapping under it when long), and under
 *  both a `note` on why it is so. */
export function FactRow({
  label,
  value,
  note,
  mono,
  selectable,
}: {
  label: string;
  value: ReactNode;
  note?: string | undefined;
  mono?: boolean;
  selectable?: boolean;
}) {
  const theme = useAppTheme();
  const row = (
    <View style={styles.fact}>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, flexShrink: 0 }}>
        {label}
      </Text>
      {typeof value === "string" || typeof value === "number" ? (
        <Text
          variant="bodyMedium"
          selectable={selectable}
          style={[styles.factValue, mono === true && styles.mono]}>
          {value}
        </Text>
      ) : (
        <View style={styles.factValueBox}>{value}</View>
      )}
    </View>
  );
  if (note === undefined) return row;
  return (
    <View>
      {row}
      <Text variant="bodySmall" style={[styles.factNote, { color: theme.colors.onSurfaceVariant }]}>
        {note}
      </Text>
    </View>
  );
}

/** How something stands; `talk` and `polish` are what a take is at, in the talk button's colours. */
export type Tone = "ok" | "accent" | "danger" | "idle" | "warning" | "talk" | "polish";

/** A label's tone (`@voltip/shared`'s labels) as the kit's lamps have it. */
export function labelTone(tone: LabelTone): Tone {
  switch (tone) {
    case "warn":
      return "warning";
    case "neutral":
      return "idle";
    default:
      return tone;
  }
}

export function toneColor(theme: AppTheme, tone: Tone): string {
  switch (tone) {
    case "ok":
      return theme.voltip.ok;
    case "accent":
      return theme.voltip.accent;
    case "danger":
      return theme.voltip.danger;
    case "warning":
      return theme.voltip.warning;
    case "idle":
      return theme.voltip.subtle;
    case "talk":
      return theme.voltip.fn.talk.mark;
    case "polish":
      return theme.voltip.fn.polish.mark;
  }
}

/** A status dot; `pulse` breathes while something is under way, unless the system asks for less
 *  motion. */
export function Lamp({
  tone,
  pulse = false,
  size = 8,
  testID,
}: {
  tone: Tone;
  pulse?: boolean;
  size?: number;
  testID?: string;
}) {
  const theme = useAppTheme();
  const [opacity] = useState(() => new Animated.Value(1));
  const still = useReducedMotion();
  useEffect(() => {
    if (!pulse || still) {
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.35, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [pulse, still, opacity]);
  return (
    <Animated.View
      testID={testID}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: toneColor(theme, tone),
        opacity,
      }}
    />
  );
}

/** A status line that may wrap: the lamp beside its first line. It is as wide as its text, and
 *  narrower when the row it sits in needs the room (it wraps then): beside a title that takes the
 *  rest of a row, it must not take the row itself. */
export function StateLine({
  tone,
  pulse,
  children,
  small = false,
  testID,
  numberOfLines,
}: {
  tone: Tone;
  pulse?: boolean;
  children: ReactNode;
  small?: boolean;
  testID?: string;
  numberOfLines?: number;
}) {
  const theme = useAppTheme();
  return (
    <View style={styles.stateLine} testID={testID}>
      <View style={{ paddingTop: small ? 5 : 7 }}>
        <Lamp
          tone={tone}
          {...(pulse === undefined ? {} : { pulse })}
          size={small ? 6 : 8}
          {...(testID === undefined ? {} : { testID: `${testID}-lamp` })}
        />
      </View>
      <Text
        variant={small ? "bodySmall" : "bodyMedium"}
        numberOfLines={numberOfLines}
        style={{ flexShrink: 1, color: theme.colors.onSurface }}>
        {children}
      </Text>
    </View>
  );
}

/** A small label in a soft shade beside a name: a state (使用中, 就绪, a provider's problem), or a
 *  neutral one for a kind (内置) or an ability (边说边识别, 热词; docs/dictation.md §3.15). */
export function Tag({
  tone,
  children,
}: {
  tone: "accent" | "ok" | "warn" | "neutral";
  children: string;
}) {
  const theme = useAppTheme();
  const shades = {
    accent: [theme.colors.primaryContainer, theme.colors.onPrimaryContainer],
    ok: [theme.voltip.okSoft, theme.voltip.okText],
    warn: [theme.voltip.warningSoft, theme.colors.onSurface],
    neutral: [theme.colors.surfaceVariant, theme.colors.onSurfaceVariant],
  } as const;
  const [bg, fg] = shades[tone];
  return (
    <View
      style={{ backgroundColor: bg, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text variant="labelSmall" style={{ color: fg }}>
        {children}
      </Text>
    </View>
  );
}

/** Nothing to show yet, and why. */
export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: string;
  title: string;
  children?: ReactNode;
}) {
  const theme = useAppTheme();
  return (
    <View style={styles.empty}>
      <Icon source={icon} size={32} color={theme.voltip.subtle} />
      <Text variant="titleMedium" style={{ textAlign: "center" }}>
        {title}
      </Text>
      {children !== undefined && (
        <Text
          variant="bodyMedium"
          style={{ color: theme.colors.onSurfaceVariant, textAlign: "center" }}>
          {children}
        </Text>
      )}
    </View>
  );
}

/** An inline notice in a soft shade of its tone, with an action at its end when there is one. */
export function Notice({
  tone = "accent",
  icon,
  children,
  action,
  testID,
}: {
  tone?: "accent" | "danger" | "warning" | "ok";
  icon?: string;
  children: ReactNode;
  action?: ReactNode;
  testID?: string;
}) {
  const theme = useAppTheme();
  const shades: Record<"accent" | "danger" | "warning" | "ok", readonly [string, string]> = {
    accent: [theme.colors.primaryContainer, theme.colors.onPrimaryContainer],
    danger: [theme.voltip.dangerSoft, theme.voltip.danger],
    warning: [theme.voltip.warningSoft, theme.colors.onSurface],
    ok: [theme.voltip.okSoft, theme.voltip.okText],
  };
  const shade = shades[tone];
  return (
    <View
      testID={testID}
      accessibilityRole={tone === "danger" ? "alert" : undefined}
      style={[styles.notice, { backgroundColor: shade[0] }]}>
      {icon !== undefined && <Icon source={icon} size={20} color={shade[1]} />}
      <View style={{ flex: 1, gap: 4 }}>
        {typeof children === "string" ? (
          <Text variant="bodyMedium" style={{ color: shade[1] }}>
            {children}
          </Text>
        ) : (
          children
        )}
        {action}
      </View>
    </View>
  );
}

/** A row of LEDs for a level (0…1) and its peak. */
export function Meter({
  level,
  peak,
  segments = 32,
  label,
}: {
  level: number;
  peak?: number;
  segments?: number;
  label: string;
}) {
  const theme = useAppTheme();
  const lit = Math.round(level * segments);
  const peakAt = peak === undefined ? -1 : Math.min(segments - 1, Math.round(peak * segments) - 1);
  return (
    <View
      style={styles.meter}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(level * 100) }}>
      {Array.from({ length: segments }, (_, i) => (
        <View
          key={i}
          style={[
            styles.led,
            {
              backgroundColor:
                i === peakAt
                  ? theme.voltip.accent
                  : i < lit
                    ? theme.colors.onSurface
                    : theme.colors.outlineVariant,
            },
          ]}
        />
      ))}
    </View>
  );
}

/** Text in the monospaced face (readouts, fingerprints, codes). */
export function Mono({
  children,
  style,
  selectable,
  numberOfLines,
  testID,
  variant = "bodySmall",
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  numberOfLines?: number;
  testID?: string;
  variant?: ComponentProps<typeof Text>["variant"];
}) {
  const theme = useAppTheme();
  return (
    <Text
      variant={variant}
      selectable={selectable}
      numberOfLines={numberOfLines}
      testID={testID}
      style={[styles.mono, { color: theme.colors.onSurfaceVariant }, style]}>
      {children}
    </Text>
  );
}

/** A tappable block (a card row that is not a list row). */
export function Pressable({
  onPress,
  children,
  style,
  label,
  testID,
}: {
  onPress: () => void;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  label?: string;
  testID?: string;
}) {
  return (
    <TouchableRipple
      onPress={onPress}
      style={style}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      borderless={false}>
      <View>{children}</View>
    </TouchableRipple>
  );
}

/** The width a child laid out at (for menus as wide as their field). */
export function widthOf(e: LayoutChangeEvent): number {
  return e.nativeEvent.layout.width;
}

export const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 32 },
  column: { width: "100%", maxWidth: PAGE_MAX_WIDTH, alignSelf: "center" },
  tabTitle: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 4 },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  segmented: { flexDirection: "row", borderRadius: 22, borderWidth: 1, padding: 3, gap: 4 },
  segment: {
    flex: 1,
    minHeight: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "transparent",
    justifyContent: "center",
  },
  segmentInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  chip: {
    alignSelf: "flex-start",
    minHeight: 32,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: "center",
  },
  chipInner: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12 },
  /** The room above and below a filter is for its touches, not a gap. */
  filters: { marginVertical: -4 },
  filtersInner: { gap: 8, paddingVertical: 4 },
  filter: { minHeight: 36, borderRadius: 18, borderWidth: 1, justifyContent: "center" },
  search: { height: 50, borderRadius: 25, borderWidth: 1 },
  /** Paper's field keeps 56 dp of its own. */
  searchText: { fontSize: 15, minHeight: 0, paddingLeft: 0 },
  sectionHead: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 4,
    minHeight: 24,
  },
  /** Its own words' width, not a basis of 0: that is what decides whether the line breaks. */
  sectionTitle: { flexGrow: 1, flexShrink: 1 },
  group: { borderRadius: CARD_RADIUS, overflow: "hidden", borderWidth: 1 },
  groupPadded: { padding: 16, gap: 12 },
  switchWrap: { justifyContent: "center", paddingLeft: 8 },
  fact: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  /** Close under the fact it explains. */
  factNote: { paddingHorizontal: 16, paddingBottom: 12, marginTop: -8 },
  factValue: { flexShrink: 1, textAlign: "right" },
  factValueBox: { flexShrink: 1, alignItems: "flex-end" },
  stateLine: { flexDirection: "row", alignItems: "flex-start", gap: 8, flexShrink: 1 },
  empty: { alignItems: "center", gap: 8, paddingHorizontal: 24, paddingVertical: 32 },
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderRadius: CARD_RADIUS,
    padding: 16,
  },
  meter: { flexDirection: "row", gap: 2, height: 8 },
  led: { flex: 1, borderRadius: 1 },
  mono: { fontFamily: Platform.select({ android: "monospace", default: "Menlo" }) },
});

/** The page's main action, floating at its bottom end (Material's extended FAB), clear of the
 *  navigation bar. */
export function FloatingAction({
  icon,
  label,
  onPress,
  disabled,
  testID,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  return (
    <AnimatedFAB
      icon={icon}
      label={label}
      extended
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={label}
      testID={testID}
      style={{ position: "absolute", right: 16, bottom: 16 + insets.bottom }}
    />
  );
}
