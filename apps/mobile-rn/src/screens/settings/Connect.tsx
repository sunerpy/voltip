// 设置 › 连接 (docs/mobile-rn.md §5): this phone and the computers it is paired with, with each
// computer's settings to read (docs/dictation.md §20.8), the floating bubble (§20.12), and the
// network proxy (§24).
import { mirrorStateText, partLabel } from "@voltip/shared";

import { useUiState } from "../../backend/BackendProvider";
import { useBubble, useBubbleRunning } from "../../backend/bubble";
import { useI18n } from "../../backend/i18n";
import { useNow } from "../../backend/useNow";
import { type FocusParams, backToTalk, useRootNavigation } from "../../routes";
import { Anchor } from "../../ui/anchors";
import { NavRow, Page, Part, Rows, Section } from "../../ui/kit";
import { ProxyForm } from "./Proxy";

export function Connect({ focus }: FocusParams) {
  const { t, locale } = useI18n();
  const navigation = useRootNavigation();
  const { identity, devices, mirrors } = useUiState();
  const now = useNow();
  const bubble = useBubble();
  const bubbleRunning = useBubbleRunning(bubble);
  return (
    <Page testID="phone-settings-connect" gap={28} focus={focus}>
      <Part id="phones" title={t(partLabel("phones", "phone"))}>
        <Section>
          <Rows>
            <NavRow
              icon="cellphone"
              title={t("mobile.settings.device")}
              description={identity?.name}
              onPress={() => {
                navigation.navigate("ThisDevice");
              }}
              testID="settings-device"
            />
            <Anchor id="computers">
              <NavRow
                icon="monitor"
                title={t("mobile.settings.computersRow")}
                description={
                  devices.length === 0
                    ? t("mobile.settings.pairFirst")
                    : t("mobile.settings.devicesDetail", { n: devices.length })
                }
                onPress={() => {
                  if (devices.length === 0) navigation.navigate("Pair");
                  else backToTalk(navigation);
                }}
                testID="settings-devices"
              />
            </Anchor>
            {mirrors.map((m) => (
              <NavRow
                key={m.desktop}
                icon="cog-outline"
                title={t("mirror.settingsRow", { name: m.name })}
                description={mirrorStateText(m, now, locale)}
                onPress={() => {
                  navigation.navigate("ComputerSettings", { desktop: m.desktop });
                }}
                testID={`settings-computerSettings-${m.desktop}`}
              />
            ))}
          </Rows>
        </Section>
      </Part>
      {bubble !== undefined && (
        <Part id="bubble" title={t(partLabel("bubble", "phone"))}>
          <Section>
            <Anchor id="bubble">
              <NavRow
                icon="gesture-tap-button"
                title={t("mobile.title.bubble")}
                description={
                  bubbleRunning ? t("mobile.settings.bubbleOn") : t("mobile.settings.bubbleOff")
                }
                onPress={() => {
                  navigation.navigate("Bubble");
                }}
                testID="settings-bubble"
              />
            </Anchor>
          </Section>
        </Part>
      )}
      <Part id="proxy" title={t(partLabel("proxy", "phone"))}>
        <ProxyForm />
      </Part>
    </Page>
  );
}
