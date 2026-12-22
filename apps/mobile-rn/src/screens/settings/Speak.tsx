// 设置 › 说话 (docs/mobile-rn.md §5): how the talk button is used (`settings_set_phone_talk`), how
// long one take may run (docs/dictation.md §22), and the recognition language and Chinese script of
// the takes the phone recognises (§17). The phone records its microphone only.
import {
  MAX_MINUTES_CHOICES,
  type PhoneTalkMode,
  errorText,
  languageOptions,
  minutesLabel,
  partLabel,
} from "@voltip/shared";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import { ChineseScript } from "../../features/engines";
import type { FocusParams } from "../../routes";
import { useShell } from "../../shell";
import { Anchor } from "../../ui/anchors";
import { Hint, Page, Part, Section, Segmented } from "../../ui/kit";
import { SelectRow } from "../../ui/Select";

export function Speak({ focus }: FocusParams) {
  const { backend } = useBackend();
  const shell = useShell();
  const { t } = useI18n();
  const { settings } = useUiState();
  const { recording, engines } = settings;
  return (
    <Page testID="phone-settings-speak" gap={28} focus={focus}>
      <Part id="keys" title={t(partLabel("keys", "phone"))}>
        <Section footer={t("mobile.settings.talkHelp")}>
          <Anchor id="phone_talk" style={{ padding: 16 }}>
            <Segmented<PhoneTalkMode>
              testID="settings-talk-mode"
              label={t("mobile.bubble.mode")}
              value={settings.phone_talk}
              onChange={(mode) => {
                backend.invoke("settings_set_phone_talk", { mode }).catch((e: unknown) => {
                  shell.toast(t("mobile.toast.error", { message: errorText(e) }), "danger");
                });
              }}
              options={[
                {
                  value: "hold",
                  label: t("mobile.bubble.modeHold"),
                  testID: "settings-talk-mode-hold",
                },
                {
                  value: "tap",
                  label: t("mobile.bubble.modeTap"),
                  testID: "settings-talk-mode-tap",
                },
              ]}
            />
          </Anchor>
        </Section>
      </Part>
      <Part id="recording" title={t(partLabel("recording", "phone"))}>
        <Section footer={t("settings.dictation.maxHelp")}>
          <Anchor id="max_minutes">
            <SelectRow
              icon="timer-outline"
              hue="talk"
              label={t("settings.dictation.maxLabel")}
              value={String(recording.max_minutes)}
              options={MAX_MINUTES_CHOICES.map((minutes) => ({
                value: String(minutes),
                label: minutesLabel(minutes, t),
              }))}
              testID="recording-max-minutes"
              onChange={(value) => {
                void backend.invoke("settings_set_recording", {
                  recording: { ...recording, max_minutes: Number(value) },
                });
              }}
            />
          </Anchor>
        </Section>
      </Part>
      <Part id="text" title={t(partLabel("text", "phone"))}>
        <Section footer={t("engines.languageHelp")}>
          <Anchor id="language">
            <SelectRow
              icon="translate"
              hue="talk"
              label={t("engines.languageLabel")}
              value={engines.language ?? ""}
              options={languageOptions(t)}
              onChange={(language) => {
                void backend.invoke("settings_patch_engines", {
                  patch: { language: language.length > 0 ? language : null },
                });
              }}
              testID="recognition-language"
            />
          </Anchor>
        </Section>
        <Section>
          <Anchor id="chinese_script" style={{ padding: 16 }}>
            <ChineseScript />
          </Anchor>
        </Section>
        <Hint>{t("mobile.settings.own")}</Hint>
      </Part>
    </Page>
  );
}
