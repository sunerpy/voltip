// The new features and fixes of one or more versions on the phone (docs/dictation.md §40): by itself
// once after an update over 说话, and from 设置 › 关于与更新 › 新功能介绍. A full-screen dialog shows
// one item a page, with its screenshot, its sentence and the way to it, the last page the fixes; a
// swipe or 上一个 / 下一个 turns the page. Versions with fixes alone get a sheet of one page.
import {
  type TFunction,
  type WhatsNewBlock,
  type WhatsNewEntry,
  type WhatsNewTarget,
  coreMessageText,
  featuresOf,
  fixesOf,
} from "@voltip/shared";
import { useMemo, useState } from "react";
import { Image, PanResponder, ScrollView, View } from "react-native";
import { Icon, Text } from "react-native-paper";

import { useI18n } from "../../backend/i18n";
import { ActionButton, Button } from "../../ui/Button";
import { FullScreenDialog } from "../../ui/FullScreenDialog";
import { Hint, useAppTheme } from "../../ui/kit";
import { BottomSheet, useBackCloses } from "../../ui/Sheet";
import { useWhatsNewContent } from "./content";

type Page =
  | { kind: "feature"; version: string; entry: WhatsNewEntry<string> }
  | { kind: "fixes"; version: string };

/** Every new feature of `blocks`, newest version first, then one page of fixes if there are any. */
export function whatsNewPages(blocks: readonly WhatsNewBlock<string>[]): Page[] {
  const features = blocks.flatMap((block) =>
    featuresOf(block).map((entry): Page => ({ kind: "feature", version: block.version, entry })),
  );
  const fixed = blocks.find((block) => fixesOf(block).length > 0);
  return fixed === undefined ? features : [...features, { kind: "fixes", version: fixed.version }];
}

/** The title: 新功能介绍 from the settings; after an update the version, or since which version
 *  when there are several, and the fixes of a version that has nothing else. */
export function whatsNewTitle(
  blocks: readonly WhatsNewBlock<string>[],
  { automatic, since }: { automatic: boolean; since?: string },
  t: TFunction,
): string {
  const [only] = blocks;
  if (!automatic || only === undefined) return t("whatsNew.title.recent");
  if (blocks.length > 1 && since !== undefined)
    return t("whatsNew.title.since", { version: since });
  return featuresOf(only).length === 0
    ? t("whatsNew.title.fixes", { version: only.version })
    : t("whatsNew.title.version", { version: only.version });
}

/** How far or how fast a sideways swipe has to go to turn the page. */
export const SWIPE_DISTANCE = 60;
export const SWIPE_VELOCITY = 0.5;

/** The pages a swipe turns: a swipe to the left shows the next one, to the right the one before. */
export function swipeStep(dx: number, vx: number): -1 | 0 | 1 {
  if (dx <= -SWIPE_DISTANCE || vx <= -SWIPE_VELOCITY) return 1;
  if (dx >= SWIPE_DISTANCE || vx >= SWIPE_VELOCITY) return -1;
  return 0;
}

/** The screenshots' frame where a picture does not say its own size: the desktop's 1104 × 622. */
const IMAGE_ASPECT = 1104 / 622;

export interface WhatsNewDialogProps {
  open: boolean;
  /** Newest first, each with the phone's items only (`dueBlocks`, `recentBlocks`). */
  blocks: readonly WhatsNewBlock<string>[];
  title: string;
  /** Versions before these had new features too: 完整更新说明 has them. */
  earlier?: boolean;
  /** It came by itself after an update: it says where it is to be found again. */
  automatic?: boolean;
  onClose: () => void;
  /** 前往查看: the page or the setting an item names. */
  onGoTo: (target: WhatsNewTarget) => void;
  /** 完整更新说明: the release page of `version` (`release_page_open`). */
  onFullNotes: (version: string) => Promise<void>;
}

export function WhatsNewDialog(props: WhatsNewDialogProps) {
  const pages = whatsNewPages(props.blocks);
  return pages.some((p) => p.kind === "feature") ? (
    <Paged {...props} pages={pages} />
  ) : (
    <Compact {...props} empty={pages.length === 0} />
  );
}

/** 完整更新说明, and what it said when the browser did not open. The dialog is a window of its own
 *  over the page's messages, so it says so itself. */
function useFullNotes(onFullNotes: (version: string) => Promise<void>) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const open = (version: string) => {
    setProblem(undefined);
    onFullNotes(version).catch((e: unknown) => {
      setProblem(
        t("mobile.toast.error", {
          message: coreMessageText(e instanceof Error ? e.message : String(e), t),
        }),
      );
    });
  };
  return { problem, open };
}

function Footer({
  version,
  earlier,
  automatic,
  onFullNotes,
}: {
  version: string | undefined;
  earlier: boolean;
  automatic: boolean;
  onFullNotes: (version: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const notes = useFullNotes(onFullNotes);
  return (
    <View style={{ gap: 4 }}>
      {version !== undefined && (
        <View style={{ flexDirection: "row" }}>
          <Button
            mode="text"
            icon="open-in-new"
            compact
            testID="whats-new-notes"
            onPress={() => {
              notes.open(version);
            }}>
            {t("whatsNew.fullNotes")}
          </Button>
        </View>
      )}
      {notes.problem !== undefined && (
        <Hint tone="danger" testID="whats-new-problem">
          {notes.problem}
        </Hint>
      )}
      {earlier && <Hint testID="whats-new-earlier">{t("whatsNew.earlier")}</Hint>}
      {automatic && <Hint testID="whats-new-later">{t("whatsNew.laterHint")}</Hint>}
    </View>
  );
}

function Paged({
  open,
  blocks,
  pages,
  title,
  earlier = false,
  automatic = false,
  onClose,
  onGoTo,
  onFullNotes,
}: WhatsNewDialogProps & { pages: readonly Page[] }) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const [at, setAt] = useState(0);
  const count = pages.length;
  const index = Math.min(at, count - 1);
  const page = pages[index];
  const last = index >= count - 1;
  useBackCloses(open, onClose);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderRelease: (_e, g) => {
          const by = swipeStep(g.dx, g.vx);
          if (by !== 0) setAt((n) => Math.max(0, Math.min(count - 1, Math.min(n, count - 1) + by)));
        },
      }),
    [count],
  );
  return (
    <FullScreenDialog
      visible={open}
      title={title}
      onClose={onClose}
      scrolls={false}
      testID="whats-new">
      <View style={{ flex: 1 }} {...pan.panHandlers} testID="whats-new-pages">
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: 24, gap: 12 }}
          accessibilityLiveRegion="polite">
          {page?.kind === "feature" ? (
            <Feature entry={page.entry} version={page.version} onGoTo={onGoTo} />
          ) : (
            <View style={{ gap: 12 }}>
              <Text variant="titleLarge" accessibilityRole="header">
                {t("whatsNew.fixesHeading")}
              </Text>
              <Fixes blocks={blocks} headings={blocks.length > 1} />
            </View>
          )}
        </ScrollView>
      </View>
      <View
        style={{
          gap: 8,
          paddingHorizontal: 16,
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.outlineVariant,
        }}>
        <Footer
          version={page?.version}
          earlier={earlier}
          automatic={automatic}
          onFullNotes={onFullNotes}
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8 }}>
          <Text
            variant="labelMedium"
            testID="whats-new-page"
            style={{ flex: 1, color: theme.colors.onSurfaceVariant }}>
            {t("whatsNew.page", { n: index + 1, total: count })}
          </Text>
          <Button
            mode="text"
            disabled={index === 0}
            testID="whats-new-previous"
            onPress={() => {
              setAt(index - 1);
            }}>
            {t("whatsNew.previous")}
          </Button>
          <Button
            mode="contained"
            testID="whats-new-next"
            onPress={() => {
              if (last) onClose();
              else setAt(index + 1);
            }}>
            {last ? t("whatsNew.done") : t("whatsNew.next")}
          </Button>
        </View>
      </View>
    </FullScreenDialog>
  );
}

function Feature({
  entry,
  version,
  onGoTo,
}: {
  entry: WhatsNewEntry<string>;
  version: string;
  onGoTo: (target: WhatsNewTarget) => void;
}) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const content = useWhatsNewContent();
  const { title, body } = content.text(entry.id, t);
  const image = entry.image === undefined ? undefined : content.image(entry.image);
  const asset = image === undefined ? undefined : Image.resolveAssetSource(image);
  const width = asset?.width ?? 0;
  const height = asset?.height ?? 0;
  const aspect = width > 0 && height > 0 ? width / height : IMAGE_ASPECT;
  const { goTo } = entry;
  const frame = {
    width: "100%" as const,
    aspectRatio: aspect,
    maxHeight: 420,
    borderRadius: theme.voltip.radius.card,
  };
  return (
    <View style={{ gap: 12 }} testID={`whats-new-item-${entry.id}`}>
      {image === undefined ? (
        <View
          testID="whats-new-picture"
          style={[
            frame,
            {
              aspectRatio: IMAGE_ASPECT,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: theme.colors.primaryContainer,
            },
          ]}>
          <Icon source="creation" size={40} color={theme.colors.primary} />
        </View>
      ) : (
        <Image
          source={image}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          testID="whats-new-image"
          style={[frame, { borderWidth: 1, borderColor: theme.colors.outlineVariant }]}
        />
      )}
      <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {t("whatsNew.versionHeading", { version })} · {t("whatsNew.kind.feature")}
      </Text>
      <Text variant="titleLarge" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {body}
      </Text>
      {goTo !== undefined && (
        <View style={{ flexDirection: "row" }}>
          <Button
            mode="contained-tonal"
            icon="arrow-right"
            contentStyle={{ flexDirection: "row-reverse" }}
            testID="whats-new-go"
            onPress={() => {
              onGoTo(goTo);
            }}>
            {t("whatsNew.goTo")}
          </Button>
        </View>
      )}
    </View>
  );
}

/** The fixes, under their versions' headings when there are several. */
function Fixes({
  blocks,
  headings,
}: {
  blocks: readonly WhatsNewBlock<string>[];
  headings: boolean;
}) {
  const theme = useAppTheme();
  const { t } = useI18n();
  const content = useWhatsNewContent();
  return (
    <View style={{ gap: 16 }} testID="whats-new-fixes">
      {blocks
        .filter((block) => fixesOf(block).length > 0)
        .map((block) => (
          <View key={block.version} style={{ gap: 8 }}>
            {headings && (
              <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                {t("whatsNew.versionHeading", { version: block.version })}
              </Text>
            )}
            {fixesOf(block).map((entry) => {
              const { title, body } = content.text(entry.id, t);
              return (
                <View key={entry.id} style={{ gap: 2 }}>
                  <Text variant="titleSmall">{title}</Text>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {body}
                  </Text>
                </View>
              );
            })}
          </View>
        ))}
    </View>
  );
}

/** Fixes alone, or nothing at all (from the settings): one sheet. */
function Compact({
  open,
  blocks,
  title,
  earlier = false,
  automatic = false,
  onClose,
  onFullNotes,
  empty,
}: WhatsNewDialogProps & { empty: boolean }) {
  const theme = useAppTheme();
  const { t } = useI18n();
  return (
    <BottomSheet
      open={open}
      close={onClose}
      title={title}
      maxHeight={0.9}
      testID="whats-new-compact">
      <ScrollView
        bounces={false}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: 8, gap: 16 }}>
        {empty ? (
          <Text
            variant="bodyMedium"
            testID="whats-new-empty"
            style={{ color: theme.colors.onSurfaceVariant }}>
            {t("whatsNew.empty")}
          </Text>
        ) : (
          <Fixes blocks={blocks} headings={blocks.length > 1} />
        )}
        <Footer
          version={blocks[0]?.version}
          earlier={earlier}
          automatic={automatic}
          onFullNotes={onFullNotes}
        />
        <ActionButton mode="contained" testID="whats-new-done" onPress={onClose}>
          {t("whatsNew.done")}
        </ActionButton>
      </ScrollView>
    </BottomSheet>
  );
}
