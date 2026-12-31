// The official account FirLab on the phone (docs/dictation.md §40). WeChat cannot scan a code on
// the screen of the phone it runs on, so the name to search for comes first: 复制“FirLab” puts it
// on the clipboard (`paste_text`). 保存二维码 saves the code (`useSaveQrCode`) for WeChat's Scan to
// read from the gallery. By itself the sheet comes in a Chinese interface only and offers 以后再说
// and 已关注; 关于与更新 has its two actions in a row of its own. Following changes nothing in the
// app, and the sheet says so.
import { useCallback, useState } from "react";
import { Image, ScrollView, View } from "react-native";
import { Text } from "react-native-paper";

import { useBackend } from "../../backend/BackendProvider";
import { useT } from "../../backend/i18n";
import { useSaveQrCode } from "../../backend/qr-code";
import { ActionButton } from "../../ui/Button";
import { useAppTheme } from "../../ui/kit";
import { BottomSheet } from "../../ui/Sheet";
import qr from "./wechat-qr.png";

/** The code's side on screen; the file has more pixels for a sharp code. */
const QR_DP = 160;

/** What copying the name or saving the code says: a message, in the danger colour when it failed. */
export type WechatSay = (message: string, tone?: "neutral" | "danger") => void;

/** 复制“FirLab” and 保存二维码, saying how each went through `say`. `save` is `undefined` where the
 *  app cannot save the code. A save through the share sheet says nothing: the sheet is what the
 *  user sees. */
export function useWechatActions(say: WechatSay): {
  copy: () => void;
  save: (() => void) | undefined;
} {
  const { backend } = useBackend();
  const t = useT();
  const saveQrCode = useSaveQrCode();
  const copy = useCallback(() => {
    const failed = () => {
      say(t("mobile.recent.copyFailed"), "danger");
    };
    backend.pasteText(t("prompts.wechat.name")).then((outcome) => {
      if (outcome.kind === "failed") failed();
      else say(t("mobile.prompts.wechat.copied"));
    }, failed);
  }, [backend, say, t]);
  const save = useCallback(() => {
    saveQrCode?.().then(
      (way) => {
        if (way === "saved") say(t("mobile.prompts.wechat.saved"));
      },
      () => {
        say(t("mobile.prompts.wechat.saveFailed"), "danger");
      },
    );
  }, [saveQrCode, say, t]);
  return { copy, save: saveQrCode === undefined ? undefined : save };
}

export function WechatSheet({
  open,
  onClose,
  onFollowed,
}: {
  open: boolean;
  /** 以后再说, back, a tap beside it. */
  onClose: () => void;
  /** 已关注. */
  onFollowed: () => void;
}) {
  const theme = useAppTheme();
  const t = useT();
  // The page's messages lie behind the sheet, a window of its own: it says them itself.
  const [said, setSaid] = useState<{ message: string; tone: "neutral" | "danger" } | undefined>(
    undefined,
  );
  const say = useCallback<WechatSay>((message, tone = "neutral") => {
    setSaid({ message, tone });
  }, []);
  const { copy, save } = useWechatActions(say);
  const soft = { color: theme.colors.onSurfaceVariant };
  return (
    <BottomSheet
      open={open}
      close={onClose}
      title={t("prompts.wechat.title")}
      maxHeight={0.9}
      testID="wechat">
      <ScrollView
        bounces={false}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 4, paddingBottom: 8, gap: 12 }}>
        <Text variant="bodyMedium" style={soft}>
          {t("prompts.wechat.lede")}
        </Text>
        <View style={{ alignItems: "center" }}>
          <Image
            source={qr}
            accessibilityLabel={t("prompts.wechat.qr")}
            accessibilityIgnoresInvertColors
            testID="wechat-qr"
            style={{
              width: QR_DP,
              height: QR_DP,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.outlineVariant,
              backgroundColor: "#ffffff",
            }}
          />
        </View>
        <Text variant="bodyMedium">{t("mobile.prompts.wechat.search")}</Text>
        {save !== undefined && (
          <Text variant="bodyMedium" style={soft}>
            {t("mobile.prompts.wechat.saveHint")}
          </Text>
        )}
        <Text variant="bodySmall" style={soft}>
          {t("prompts.wechat.free")}
        </Text>
        {said !== undefined && (
          <Text
            variant="bodySmall"
            accessibilityLiveRegion="polite"
            testID="wechat-said"
            style={{ color: said.tone === "danger" ? theme.colors.error : theme.colors.primary }}>
            {said.message}
          </Text>
        )}
        <View style={{ gap: 8, paddingTop: 4 }}>
          <ActionButton mode="contained" icon="content-copy" testID="wechat-copy" onPress={copy}>
            {t("mobile.prompts.wechat.copy")}
          </ActionButton>
          {save !== undefined && (
            <ActionButton icon="download" testID="wechat-save" onPress={save}>
              {t("mobile.prompts.wechat.save")}
            </ActionButton>
          )}
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4 }}>
            <ActionButton mode="text" testID="wechat-later" onPress={onClose}>
              {t("prompts.wechat.later")}
            </ActionButton>
            <ActionButton mode="text" icon="check" testID="wechat-followed" onPress={onFollowed}>
              {t("prompts.wechat.followed")}
            </ActionButton>
          </View>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
