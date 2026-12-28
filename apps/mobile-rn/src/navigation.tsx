// The phone's screens (docs/mobile-rn.md §5): a native stack whose first screen holds the three
// tabs (说话 / 记录 / 设置, a dock floating over the page), with every other page pushed on top of it, so a detail page has the whole screen and the
// system's own transition. Android's back pops the stack; 记录 and 设置 go back to 说话; 说话 says a
// second back leaves (Talk.tsx).
import {
  BottomTabBarHeightCallbackContext,
  type BottomTabBarProps,
  createBottomTabNavigator,
} from "@react-navigation/bottom-tabs";
import { CommonActions } from "@react-navigation/native";
import {
  type NativeStackHeaderProps,
  createNativeStackNavigator,
} from "@react-navigation/native-stack";
import type { MessageKey } from "@voltip/shared";
import { type ComponentType, useContext } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { Appbar, Icon, Text, TouchableRipple } from "react-native-paper";

import { useT } from "./backend/i18n";
import { About } from "./screens/About";
import { Bubble } from "./screens/Bubble";
import { AiModels } from "./screens/AiModels";
import { ComputerSettings } from "./screens/ComputerSettings";
import { Dictionary } from "./screens/Dictionary";
import { Entry } from "./screens/Entry";
import { Feedback } from "./screens/Feedback";
import { History } from "./screens/History";
import { MirrorEntry } from "./screens/MirrorEntry";
import { Pair } from "./screens/Pair";
import { Presets } from "./screens/Presets";
import { Rules } from "./screens/Rules";
import { Scanner } from "./screens/Scanner";
import { Scenes } from "./screens/Scenes";
import { Settings } from "./screens/Settings";
import { SettingsGroup } from "./screens/settings/SettingsGroup";
import { SpeechModels } from "./screens/SpeechModels";
import { Talk } from "./screens/Talk";
import { ThisDevice } from "./screens/ThisDevice";
import { Usage } from "./screens/Usage";
import { Verify } from "./screens/Verify";
import { type RootParams, type TabParams } from "./routes";
import { Aurora, HEADER_HEIGHT, floatShadow, useAppTheme } from "./ui/kit";
import { RAIL_GAP, RAIL_WIDTH, isRailWindow } from "./ui/rail";

const Stack = createNativeStackNavigator<RootParams>();
const Tab = createBottomTabNavigator<TabParams>();

/** Material 3's small top app bar: back when there is somewhere to go back to, the title, and the
 *  screen's actions. It shows the top of the theme's lights, which the page below continues
 *  (`Aurora`): one surface from the status bar down. */
function StackHeader({ navigation, options, back }: NativeStackHeaderProps) {
  const t = useT();
  const theme = useAppTheme();
  const title = typeof options.title === "string" ? options.title : "";
  return (
    <View style={{ overflow: "hidden", backgroundColor: theme.colors.background }}>
      <Aurora testID="header-aurora" />
      <Appbar.Header
        mode="small"
        statusBarHeight={undefined}
        style={{ height: HEADER_HEIGHT, backgroundColor: "transparent" }}>
        {back !== undefined && (
          <Appbar.BackAction
            testID="header-back"
            accessibilityLabel={t("mobile.back")}
            onPress={() => {
              navigation.goBack();
            }}
          />
        )}
        {/* As Android's own app bars: a title grows with the font size, up to what its bar holds. */}
        <Appbar.Content title={title} titleStyle={styles.title} titleMaxFontSizeMultiplier={1.3} />
        {options.headerRight?.({ canGoBack: back !== undefined })}
      </Appbar.Header>
    </View>
  );
}

/** The dock's height and its gap to the bottom inset and to a snackbar above it. */
export const DOCK_HEIGHT = 64;
export const DOCK_GAP = 8;
/** The corners of the dock and of the chosen tab in it. */
const DOCK_RADIUS = 22;
const TAB_RADIUS = 16;
/** The dock keeps a phone's width on a wide window (a tablet, a phone on its side). */
export const DOCK_MAX_WIDTH = 480;

/** How far the dock's bottom edge sits above the screen's: clear of the system's inset, and of
 *  the edge itself where there is none. */
export function dockBottom(inset: number): number {
  return Math.max(inset, 12) + DOCK_GAP;
}

/** Where a snackbar goes so that it clears the dock. */
export function aboveDock(inset: number): number {
  return dockBottom(inset) + DOCK_HEIGHT + DOCK_GAP;
}

/** The tabs' dock: a panel floating over the page, 24 dp from the sides (and their
 *  insets) and clear of the system's bottom inset, at most [DOCK_MAX_WIDTH] wide and centred, the
 *  chosen tab on the accent's soft tone. It tells the pages how tall it is, so their ends
 *  scroll clear of it. On a phone on its side it is a rail at the left instead ([isRailWindow]),
 *  as tall as its tabs and centred between the status bar and the bottom inset; the pages keep
 *  clear of it at the side ([besideRail]) and it reports no height. */
function TabDock({ state, descriptors, navigation, insets }: BottomTabBarProps) {
  const theme = useAppTheme();
  const t = useT();
  const reportHeight = useContext(BottomTabBarHeightCallbackContext);
  const window = useWindowDimensions();
  const rail = isRailWindow(window.width, window.height);
  return (
    <View
      pointerEvents="box-none"
      onLayout={(e) => {
        reportHeight?.(rail ? 0 : e.nativeEvent.layout.height);
      }}
      style={
        rail
          ? [
              styles.railWrap,
              {
                paddingLeft: insets.left + RAIL_GAP,
                paddingTop: insets.top,
                paddingBottom: insets.bottom,
              },
            ]
          : [
              styles.dockWrap,
              {
                paddingBottom: dockBottom(insets.bottom),
                paddingTop: DOCK_GAP,
                paddingLeft: 24 + insets.left,
                paddingRight: 24 + insets.right,
              },
            ]
      }>
      <View
        testID="tab-dock"
        accessibilityRole="tablist"
        accessibilityLabel={t("mobile.tab.label")}
        style={[
          rail ? styles.rail : styles.dock,
          { backgroundColor: theme.voltip.dock, borderColor: theme.voltip.dockEdge },
          floatShadow(theme, 16, 40, 0.16),
        ]}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const options = descriptors[route.key]?.options;
          const label = typeof options?.title === "string" ? options.title : route.name;
          const color = focused ? theme.colors.primary : theme.voltip.subtle;
          return (
            <View key={route.key} style={rail ? styles.railCell : styles.tabCell}>
              <TouchableRipple
                testID={`tab-${route.name.toLowerCase()}`}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: focused }}
                borderless
                onPress={() => {
                  const event = navigation.emit({
                    type: "tabPress",
                    target: route.key,
                    canPreventDefault: true,
                  });
                  if (focused || event.defaultPrevented) return;
                  navigation.dispatch({
                    ...CommonActions.navigate(route.name, route.params),
                    target: state.key,
                  });
                }}
                style={[
                  rail ? styles.railTab : styles.tab,
                  focused && { backgroundColor: theme.colors.primaryContainer },
                ]}>
                <View style={styles.tabInner}>
                  {options?.tabBarIcon?.({ focused, color, size: 22 })}
                  <Text style={[styles.tabLabel, { color }]} numberOfLines={1}>
                    {label}
                  </Text>
                </View>
              </TouchableRipple>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function tabIcon(name: string, focusedName: string) {
  return ({ focused, color }: { focused: boolean; color: string }) => (
    <Icon source={focused ? focusedName : name} size={22} color={color} />
  );
}

/** The three tabs. Each page draws its own title ([TabTitle]), so the lights run behind it. */
function Tabs() {
  const t = useT();
  return (
    <Tab.Navigator
      backBehavior="firstRoute"
      tabBar={(props) => <TabDock {...props} />}
      screenOptions={{ headerShown: false }}>
      <Tab.Screen
        name="Talk"
        component={Talk}
        options={{
          title: t("mobile.tab.talk"),
          tabBarIcon: tabIcon("microphone-outline", "microphone"),
        }}
      />
      <Tab.Screen
        name="History"
        component={History}
        options={{ title: t("mobile.tab.history"), tabBarIcon: tabIcon("history", "history") }}
      />
      <Tab.Screen
        name="Settings"
        component={Settings}
        options={{ title: t("mobile.tab.settings"), tabBarIcon: tabIcon("cog-outline", "cog") }}
      />
    </Tab.Navigator>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, lineHeight: 28, fontWeight: "600" },
  dockWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  dock: {
    width: "100%",
    maxWidth: DOCK_MAX_WIDTH,
    alignSelf: "center",
    height: DOCK_HEIGHT,
    borderRadius: DOCK_RADIUS,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  railWrap: { position: "absolute", left: 0, top: 0, bottom: 0, justifyContent: "center" },
  rail: {
    width: RAIL_WIDTH,
    borderRadius: DOCK_RADIUS,
    borderWidth: 1,
    paddingVertical: 8,
    alignItems: "center",
    gap: 4,
  },
  tabCell: { flex: 1, alignItems: "center" },
  tab: { width: 82, height: 52, borderRadius: TAB_RADIUS, justifyContent: "center" },
  railCell: { alignItems: "center" },
  railTab: { width: 60, height: 56, borderRadius: TAB_RADIUS, justifyContent: "center" },
  tabInner: { alignItems: "center", gap: 2 },
  tabLabel: { fontSize: 11, lineHeight: 15, fontWeight: "500" },
});

/** Every pushed page with its title, but a group of the settings, which takes its own from the
 *  group. */
const PAGES: {
  name: Exclude<keyof RootParams, "Tabs" | "SettingsGroup" | "Scanner">;
  title: MessageKey;
  component: ComponentType<object>;
}[] = [
  { name: "ThisDevice", title: "mobile.title.device", component: ThisDevice },
  { name: "Pair", title: "mobile.title.pair", component: Pair },
  { name: "Verify", title: "mobile.title.verify", component: Verify },
  { name: "Speech", title: "page.title.speech", component: SpeechModels },
  { name: "Ai", title: "page.title.ai", component: AiModels },
  { name: "About", title: "settings.group.about", component: About },
  { name: "Presets", title: "presets.section.title", component: Presets },
  { name: "Dictionary", title: "page.title.dictionary", component: Dictionary },
  { name: "Rules", title: "settings.words.rules", component: Rules },
  { name: "Scenes", title: "mobile.title.scenes", component: Scenes },
  { name: "Feedback", title: "mobile.title.feedback", component: Feedback },
  { name: "Usage", title: "page.title.usage", component: Usage },
  { name: "Bubble", title: "mobile.title.bubble", component: Bubble },
  { name: "ComputerSettings", title: "mobile.title.computerSettings", component: ComputerSettings },
  { name: "Entry", title: "mobile.title.entry", component: Entry },
  { name: "MirrorEntry", title: "mobile.title.mirrorEntry", component: MirrorEntry },
];

export function RootNavigator({ initial }: { initial: "Tabs" | "Verify" }) {
  const t = useT();
  return (
    <Stack.Navigator
      initialRouteName={initial}
      screenOptions={{ header: (props) => <StackHeader {...props} />, animation: "default" }}>
      <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
      <Stack.Screen
        name="SettingsGroup"
        component={SettingsGroup}
        options={({ route }) => ({ title: t(`settings.group.${route.params.group}`) })}
      />
      {PAGES.map((page) => (
        <Stack.Screen
          key={page.name}
          name={page.name}
          component={page.component}
          options={{ title: t(page.title) }}
        />
      ))}
      <Stack.Screen
        name="Scanner"
        component={Scanner}
        options={{ headerShown: false, animation: "fade", presentation: "fullScreenModal" }}
      />
    </Stack.Navigator>
  );
}
