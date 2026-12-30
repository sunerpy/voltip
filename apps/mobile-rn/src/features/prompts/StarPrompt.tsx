// The invitation to star Voltip on GitHub on the phone (docs/dictation.md §40): a card at the
// bottom of 说话 after the first takes and an hour saved, which goes by itself; a dialog with the
// figures after a while of use. Its page is the project's (`project_link_open source`); only once
// the browser took it is the core told (`star_opened`), and no invitation comes again.
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import {
  type Backend,
  type Locale,
  type PromptStats,
  type StarMoment,
  type TFunction,
  coreMessageText,
  formatDuration,
} from "@voltip/shared";
import { useContext, useEffect, useRef } from "react";
import { View, useWindowDimensions } from "react-native";
import { Dialog, Icon, Portal, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useI18n } from "../../backend/i18n";
import type { Shell } from "../../shell";
import { Button, IconButton } from "../../ui/Button";
import { cardShadow, useAppTheme } from "../../ui/kit";
import { useOccupies } from "../../ui/occupied";
import { besideRail, isRailWindow } from "../../ui/rail";

/** How long the card stays. */
export const STAR_CARD_MS = 20_000;

/** The moments that come as the card; the other one is a dialog. */
export const STAR_CARD_MOMENTS: readonly StarMoment[] = ["first_success", "saved_hour"];

/** The invitation's title and sentence at `moment`, with the figures the core counted. */
export function starText(
  moment: StarMoment,
  { days, takes, saved_ms }: PromptStats,
  t: TFunction,
  locale: Locale,
): { title: string; body: string } {
  const taken = t("prompts.stats.takes", { n: takes });
  const saved = formatDuration(saved_ms, locale);
  switch (moment) {
    case "first_success":
      return {
        title: t("prompts.star.firstSuccess.title", { takes: taken }),
        body: t("prompts.star.firstSuccess.body"),
      };
    case "long_use":
      return {
        title: t("prompts.star.longUse.title"),
        body: t("prompts.star.longUse.body", {
          days: t("prompts.stats.days", { n: days }),
          takes: taken,
          saved,
        }),
      };
    case "saved_hour":
      return {
        title: t("prompts.star.savedHour.title", { saved }),
        body: t("prompts.star.savedHour.body"),
      };
  }
}

/** Open the project's page for a Star. The core hears of it once the browser took it; a failure is
 *  said in a message. Resolves to whether it opened. */
export async function openStarPage(
  backend: Backend,
  shell: Pick<Shell, "toast">,
  t: TFunction,
): Promise<boolean> {
  try {
    await backend.projectLinkOpen("source");
  } catch (e: unknown) {
    shell.toast(
      t("mobile.toast.error", {
        message: coreMessageText(e instanceof Error ? e.message : String(e), t),
      }),
      "danger",
    );
    return false;
  }
  backend.invoke("star_opened").catch(() => undefined);
  return true;
}

export interface StarPromptProps {
  moment: StarMoment;
  stats: PromptStats;
  /** 去 GitHub Star. */
  onOpen: () => void;
  /** 以后再说, ✕, back, or the card's time ran out: this time only. */
  onLater: () => void;
}

/** The card over the bottom of 说话, clear of the tab dock (or beside the rail of a phone on its
 *  side). It takes nothing from the page and goes after `STAR_CARD_MS`. */
export function StarCard({ moment, stats, onOpen, onLater }: StarPromptProps) {
  const theme = useAppTheme();
  const { t, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const dock = useContext(BottomTabBarHeightContext) ?? 0;
  const rail = isRailWindow(window.width, window.height);
  const { title, body } = starText(moment, stats, t, locale);
  const later = useRef(onLater);
  useEffect(() => {
    later.current = onLater;
  }, [onLater]);
  useEffect(() => {
    const timer = setTimeout(() => {
      later.current();
    }, STAR_CARD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <View
      pointerEvents="box-none"
      testID="star-card-place"
      style={{
        position: "absolute",
        left: rail ? besideRail(insets.left) : 16 + insets.left,
        right: 16 + insets.right,
        bottom: (rail ? insets.bottom : dock) + 8,
        alignItems: "center",
      }}>
      <View
        testID="star-card"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[
          {
            width: "100%",
            maxWidth: 480,
            padding: 16,
            paddingRight: 4,
            paddingTop: 8,
            gap: 8,
            borderRadius: theme.voltip.radius.card,
            borderWidth: 1,
            borderColor: theme.voltip.cardEdge,
            backgroundColor: theme.colors.elevation.level2,
          },
          cardShadow(theme, 8, 24, 0.16),
        ]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Icon source="star-outline" size={22} color={theme.colors.primary} />
          <Text variant="titleSmall" style={{ flex: 1 }}>
            {title}
          </Text>
          <IconButton
            icon="close"
            size={20}
            accessibilityLabel={t("prompts.star.close")}
            testID="star-close"
            onPress={onLater}
          />
        </View>
        <Text
          variant="bodyMedium"
          style={{ color: theme.colors.onSurfaceVariant, paddingLeft: 34, paddingRight: 12 }}>
          {body}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingRight: 8 }}>
          <Button mode="text" testID="star-later" onPress={onLater}>
            {t("prompts.star.later")}
          </Button>
          <Button mode="contained" icon="star-outline" testID="star-open" onPress={onOpen}>
            {t("prompts.star.open")}
          </Button>
        </View>
      </View>
    </View>
  );
}

/** The dialog after a while of use, with the days, the takes and the time saved. */
export function StarDialog({
  open,
  moment,
  stats,
  onOpen,
  onLater,
}: StarPromptProps & { open: boolean }) {
  const { t, locale } = useI18n();
  const { title, body } = starText(moment, stats, t, locale);
  useOccupies(open);
  return (
    <Portal>
      <Dialog visible={open} onDismiss={onLater} testID="star-dialog">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Content>
          <Text variant="bodyMedium">{body}</Text>
        </Dialog.Content>
        <Dialog.Actions>
          <Button testID="star-later" onPress={onLater}>
            {t("prompts.star.later")}
          </Button>
          <Button mode="contained" icon="star-outline" testID="star-open" onPress={onOpen}>
            {t("prompts.star.open")}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
