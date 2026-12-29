// 记录, the second tab (apps/mobile's History): what the phone recognised itself, searched and
// filtered by the core (`history_query`), newest first and grouped by day, with the counts of today,
// this week, this month and all time. Chips at the top show a paired computer's history instead:
// the phone's copy of it (docs/dictation.md §20.8), read-only, with the copy's state and no counts.
import { type RouteProp, useRoute } from "@react-navigation/native";
import {
  type HistoryBucket,
  type HistoryFilter,
  type TakeKind,
  HISTORY_FILTERS,
  OWN_PHONE_HISTORY_FILTERS,
  durationParts,
  emptyFilterHint,
  entryPreview,
  formatCount,
  groupByDay,
  historyFilterLabel,
  historyKindLabel,
  mirrorStateText,
  outcomeLabel,
  sceneLabel,
  shortClockLabel,
} from "@voltip/shared";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Icon, Text, TouchableRipple } from "react-native-paper";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";

import { useUiState } from "../backend/BackendProvider";
import { useI18n } from "../backend/i18n";
import { useNow } from "../backend/useNow";
import { useDebounced, useHistoryList } from "../hooks/useHistoryList";
import { usePublishedEdits } from "../hooks/usePublishedEdits";
import { useHomeStats } from "../hooks/useHomeStats";
import { type TabParams, openSettingsGroup, useRootNavigation } from "../routes";
import { Button } from "../ui/Button";
import {
  CARD_RADIUS,
  EmptyState,
  FilterChips,
  Mono,
  Page,
  RowDivider,
  SearchField,
  Section,
  TabTitle,
  useAppTheme,
} from "../ui/kit";
import { type StatSpan, type StatTileColors, statTileColors } from "../ui/statTile";

/** Among the computers' keys in the choice of whose history shows. */
const THIS_PHONE = "";

/** How long the search waits after the last keystroke, as on the desktop. */
const SEARCH_DEBOUNCE_MS = 200;

/** The time saved as a figure: the numbers large, the units small beside them. */
function Saved({ ms, ink, quiet }: { ms: number; ink: string; quiet: string }) {
  const { locale } = useI18n();
  return (
    <Text testID="phone-history-stat-saved" numberOfLines={1}>
      {durationParts(ms, locale).map((part, i) => (
        <Text key={part.unit}>
          {i > 0 ? " " : ""}
          <Text variant="headlineSmall" style={{ color: ink, fontWeight: "600" }}>
            {part.value}
          </Text>
          <Text variant="labelLarge" style={{ color: quiet }}>{` ${part.unit}`}</Text>
        </Text>
      ))}
    </Text>
  );
}

const KIND_ICONS: Record<TakeKind, string> = {
  dictation: "microphone-outline",
  edit: "pencil-outline",
  home: "home-outline",
  translate: "translate",
  ask: "chat-question-outline",
  translate_selection: "translate",
};

/** What a computer's take was for (docs/dictation.md §19.5, §39); a dictation says nothing. */
function KindLabel({ kind }: { kind: TakeKind }) {
  const theme = useAppTheme();
  const { locale } = useI18n();
  const label = historyKindLabel(kind, locale);
  if (label === undefined) return null;
  return (
    <View
      testID="phone-history-kind"
      style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon source={KIND_ICONS[kind]} size={14} color={theme.colors.primary} />
      <Text variant="bodySmall" style={{ color: theme.colors.primary }}>
        {label}
      </Text>
    </View>
  );
}

/** Each span's mark, from the icon set the app uses (Material Design Icons). */
const TILE_ICONS: Record<StatSpan, string> = {
  today: "white-balance-sunny",
  week: "calendar-week",
  month: "calendar-month",
  total: "clock-outline",
};

/** The total's card: the gradient and the accent's glow in its top right corner, on a layer of
 *  its own over the whole card. The Svg's own 100 % width and height, on the card itself,
 *  measured the card's padded content box and left the padding uncovered at the right and the
 *  bottom (Device Farm Pixel 8, 2026-10-11). */
function TotalBackdrop({ gradient }: { gradient: NonNullable<StatTileColors["gradient"]> }) {
  return (
    <View
      testID="phone-history-stat-glow"
      style={StyleSheet.absoluteFill}
      accessible={false}
      pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="total-ink" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={gradient.from} />
            <Stop offset="1" stopColor={gradient.to} />
          </LinearGradient>
          <RadialGradient id="total-glow" cx="88%" cy="12%" rx="85%" ry="85%" fx="88%" fy="12%">
            <Stop offset="0" stopColor={gradient.glow} stopOpacity={gradient.glowOpacity} />
            <Stop offset="1" stopColor={gradient.glow} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#total-ink)" />
        <Rect x={0} y={0} width={100} height={100} fill="url(#total-glow)" />
      </Svg>
    </View>
  );
}

/** One span's time saved, in its own hue (`statTileColors`): a large figure under the span's name
 *  and icon. A narrow screen or a large font size gives a text a second line rather than cut it:
 *  the count stands nowhere else on the page. */
function Tile({ id, label, bucket }: { id: StatSpan; label: string; bucket: HistoryBucket }) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const colors = statTileColors(theme, id);
  return (
    <View
      testID={`phone-history-stat-${id}`}
      style={{
        width: "48.4%",
        minHeight: 124,
        justifyContent: "space-between",
        gap: 12,
        paddingVertical: 16,
        paddingHorizontal: 14,
        borderRadius: CARD_RADIUS,
        overflow: "hidden",
        backgroundColor: colors.background ?? colors.border,
        borderWidth: 1,
        borderColor: colors.border,
      }}>
      {colors.gradient && <TotalBackdrop gradient={colors.gradient} />}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          testID="phone-history-stat-chip"
          style={{
            width: 28,
            height: 28,
            borderRadius: 9,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.chip,
          }}>
          <Icon source={TILE_ICONS[id]} size={16} color={colors.icon} />
        </View>
        <Text variant="labelLarge" style={{ flexShrink: 1, fontWeight: "700", color: colors.fg }}>
          {label}
        </Text>
      </View>
      <View style={{ gap: 4 }}>
        <Saved ms={bucket.savedMs} ink={colors.fg} quiet={colors.muted} />
        <Text
          variant="labelSmall"
          style={{ color: colors.muted }}
          testID="phone-history-stat-caption">
          {`${t("home.session.saved")} · ${t("home.session.count", { n: formatCount(bucket.count) })}`}
        </Text>
      </View>
    </View>
  );
}

export function History() {
  const theme = useAppTheme();
  const navigation = useRootNavigation();
  const route = useRoute<RouteProp<TabParams, "History">>();
  const { t, locale } = useI18n();
  const state = useUiState();
  const asked = route.params?.desktop;
  const desktop = state.mirrors.some((m) => m.desktop === asked) ? asked : undefined;
  const copy = state.mirrors.find((m) => m.desktop === desktop);
  const total = copy === undefined ? state.history_total : copy.entries;
  const retention = state.settings.history;
  // Milliseconds: `useNow` is Unix seconds, and the days, the counts and the filters take ms.
  const now = useNow() * 1000;
  const stats = useHomeStats(now);
  const [query, setQuery] = useState("");
  const [chosen, setFilter] = useState<HistoryFilter>("all");
  // docs/dictation.md §39: translations and questions are the computer's takes; a filter chosen
  // there does not follow back to this phone's own.
  const filters = desktop === undefined ? OWN_PHONE_HISTORY_FILTERS : HISTORY_FILTERS;
  const filter = filters.includes(chosen) ? chosen : "all";
  const search = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const list = useHistoryList(filter, search, now, desktop);
  const edits = usePublishedEdits(desktop === undefined ? list.entries : []);
  const groups = useMemo(() => groupByDay(list.entries, now, locale), [list.entries, now, locale]);
  const filterLabel = (f: HistoryFilter) =>
    f === "failed" ? t("mobile.history.failed") : historyFilterLabel(f, t);
  const show = (next: string | undefined) => {
    navigation.navigate("Tabs", {
      screen: "History",
      params: next === undefined ? {} : { desktop: next },
    });
  };

  return (
    <Page
      testID="phone-history"
      title={<TabTitle title={t("mobile.tab.history")} />}
      onEndReached={list.more ? list.loadMore : undefined}>
      {state.mirrors.length > 0 && (
        <FilterChips
          label={t("mirror.source")}
          value={desktop ?? THIS_PHONE}
          onChange={(key) => show(key === THIS_PHONE ? undefined : key)}
          options={[
            { value: THIS_PHONE, label: t("mirror.thisPhone"), icon: "cellphone" },
            ...state.mirrors.map((m) => ({ value: m.desktop, label: m.name, icon: "monitor" })),
          ]}
        />
      )}
      {copy === undefined ? (
        <View style={{ gap: 8 }}>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "space-between",
              rowGap: 12,
            }}
            testID="phone-history-stats">
            <Tile id="today" label={t("home.tiles.today")} bucket={stats.today} />
            <Tile id="week" label={t("home.tiles.week")} bucket={stats.week} />
            <Tile id="month" label={t("home.tiles.month")} bucket={stats.month} />
            <Tile id="total" label={t("home.tiles.total")} bucket={stats.total} />
          </View>
          <TouchableRipple
            testID="phone-history-retention"
            accessibilityRole="button"
            onPress={() => {
              openSettingsGroup(navigation, "data", "history_keep");
            }}
            style={{ borderRadius: 8 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                minHeight: 48,
                paddingHorizontal: 4,
              }}>
              <Text variant="bodySmall" style={{ flex: 1, color: theme.colors.onSurfaceVariant }}>
                {retention.enabled
                  ? t("history.banner.retention", { keep: formatCount(retention.keep) })
                  : t("history.banner.off", { n: formatCount(total) })}
              </Text>
              <Icon source="chevron-right" size={18} color={theme.voltip.subtle} />
            </View>
          </TouchableRipple>
        </View>
      ) : (
        <Text
          variant="bodySmall"
          testID="phone-history-mirror-state"
          style={{ color: theme.colors.onSurfaceVariant, paddingHorizontal: 4 }}>
          {mirrorStateText(copy, Math.floor(now / 1000), locale)}
        </Text>
      )}
      <SearchField
        testID="phone-history-search"
        placeholder={t("mobile.history.search")}
        accessibilityLabel={t("history.search.label")}
        value={query}
        onChangeText={setQuery}
      />
      <FilterChips
        label={t("history.filter.label")}
        value={filter}
        onChange={setFilter}
        options={filters.map((f) => ({
          value: f,
          label: filterLabel(f),
          testID: `history-filter-${f}`,
        }))}
      />
      {total === 0 && (
        <Section>
          <EmptyState
            icon="history"
            title={copy === undefined ? t("history.empty.none") : t("mirror.empty")}>
            {copy === undefined ? t("mobile.history.emptyBody") : t("mirror.emptyBody")}
          </EmptyState>
        </Section>
      )}
      {total > 0 && list.settled && list.matching === 0 && (
        <Section>
          <EmptyState
            icon="magnify"
            title={
              search
                ? t("history.empty.noMatch", { query: search })
                : t("history.empty.noneInFilter", { filter: filterLabel(filter) })
            }>
            {search
              ? t("history.empty.noMatchBody", { n: formatCount(total) })
              : filter === "starred" && copy === undefined
                ? t("mobile.history.starHint")
                : emptyFilterHint(filter, t)}
          </EmptyState>
          {search.length > 0 && (
            <Button
              style={{ marginBottom: 12 }}
              onPress={() => {
                setQuery("");
              }}>
              {t("history.empty.clearSearch")}
            </Button>
          )}
        </Section>
      )}
      {groups.map((group) => (
        <Section key={group.day} title={group.day} right={<Mono>{group.items.length}</Mono>}>
          {group.items.map((entry, i) => {
            const outcome = outcomeLabel(entry.outcome, locale);
            const edited = desktop === undefined ? edits?.get(entry.id) : undefined;
            const matched =
              search.trim() && edited
                ? edited.toLowerCase().includes(search.trim().toLowerCase())
                : undefined;
            return (
              <View key={entry.id}>
                {i > 0 && <RowDivider />}
                <TouchableRipple
                  testID="phone-history-row"
                  accessibilityRole="button"
                  onPress={() => {
                    if (desktop === undefined) navigation.navigate("Entry", { id: entry.id });
                    else navigation.navigate("MirrorEntry", { desktop, id: entry.id });
                  }}>
                  <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 4 }}>
                    <Text variant="bodyLarge" numberOfLines={2}>
                      {edited ??
                        (entry.text.trim().length > 0 ? entryPreview(entry) : entry.raw_text)}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Mono style={{ color: theme.voltip.subtle }}>
                        {shortClockLabel(entry.at_ms)}
                      </Mono>
                      <KindLabel kind={entry.kind} />
                      {edited !== undefined && (
                        <Text style={{ color: theme.colors.primary }} variant="labelSmall">
                          {t(
                            matched === undefined
                              ? "mobile.entry.edited"
                              : matched
                                ? "mobile.entry.editedMatch"
                                : "mobile.entry.originalMatch",
                          )}
                        </Text>
                      )}
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        {outcome.text}
                      </Text>
                      {entry.origin !== undefined && (
                        <Text
                          variant="bodySmall"
                          numberOfLines={1}
                          style={{ flexShrink: 1, color: theme.colors.onSurfaceVariant }}>
                          {t(`history.origin.${entry.origin.kind}`, {
                            device: entry.origin.device,
                          })}
                        </Text>
                      )}
                      {entry.scene !== undefined && (
                        <Text
                          variant="bodySmall"
                          numberOfLines={1}
                          style={{ flexShrink: 1, color: theme.colors.onSurfaceVariant }}>
                          {sceneLabel(entry.scene, locale)}
                        </Text>
                      )}
                      <View style={{ flex: 1 }} />
                      {entry.starred && (
                        <Icon source="star" size={14} color={theme.colors.primary} />
                      )}
                    </View>
                  </View>
                </TouchableRipple>
              </View>
            );
          })}
        </Section>
      ))}
      {list.more && (
        <View style={{ alignItems: "center", gap: 4 }}>
          <Button mode="outlined" onPress={list.loadMore}>
            {t("history.loadMore")}
          </Button>
          <Mono>
            {t("history.loaded", {
              shown: formatCount(list.entries.length),
              n: formatCount(list.matching),
            })}
          </Mono>
        </View>
      )}
    </Page>
  );
}
