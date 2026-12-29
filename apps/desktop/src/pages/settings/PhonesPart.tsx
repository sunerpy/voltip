import { relayLabel, relayTooOld, settingValues, changedSettings } from "@voltip/shared";
import {
  Button,
  Input,
  LampText,
  SettingsLinkRow,
  SettingsAdvanced,
  SettingsSummary,
  SettingsPart,
  SettingsRows,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useState } from "react";
import { useRouter } from "../../app/router";
import { useShell } from "../../app/shell-context";

/** The longest name a device may carry (`device_rename`), as the phone's own form has it. */
const MAX_NAME_CHARS = 64;

/** 设置 › 连接 › 手机 (docs/frontend.md §4): the way to the phones' page with how many are paired and
 *  online. 更多选项 holds the relay every phone comes through (`settings_set_relay`,
 *  docs/pairing.md), 常开配对 (`settings_set_pairing_always_on`) and this computer's name
 *  (`device_rename`); it unfolds by itself while the relay cannot be reached. The phones' page shows
 *  the first two as they are and leads here. */
export function PhonesPart() {
  const { backend } = useBackend();
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const { settings } = state;
  const relay = relayLabel(state.relay, locale);
  const online = state.devices.some((d) => d.connection.state === "online");
  return (
    <SettingsPart id="phones" title={t("settings.part.phones")}>
      <SettingsRows>
        <SettingsLinkRow
          icon="phone"
          iconKind="phone"
          label={t("settings.devices.phones")}
          help={t("settings.devices.phonesHelp")}
          value={settingValues.phones(state, i18n)}
          tone={online ? "ok" : "idle"}
          data-testid="devices-phones"
          onOpen={() => {
            navigate({ name: "devices" });
          }}
        />
      </SettingsRows>
      <SettingsAdvanced
        label={t("settings.connectPhones")}
        summary={
          <SettingsSummary
            items={changedSettings(["relay", "pairing_always_on", "device_name"], state, i18n, [
              "relay",
            ])}
          />
        }
        alert={
          settings.relay_enabled &&
          (relay.tone === "danger" || relayTooOld(state.relay) !== undefined)
        }
        data-testid="phones-advanced">
        <SettingsRows>
          <StatusRow
            icon="cloud"
            label={t("settings.devices.relay")}
            help={t("devices.panel.relayOffNote")}
            note={
              state.relay.endpoint ??
              (state.relay.source === "builtin"
                ? t("devices.panel.builtinRelay")
                : // While it is on, the lamp says 未配置 already.
                  settings.relay_enabled
                  ? undefined
                  : t("devices.panel.noRelay"))
            }
            anchor="relay"
            data-testid="devices-relay">
            <div className="flex items-center gap-3">
              {settings.relay_enabled && (
                <LampText tone={relay.tone === "neutral" ? "idle" : relay.tone} size="sm">
                  {relay.text}
                </LampText>
              )}
              <Toggle
                checked={settings.relay_enabled}
                ariaLabel={t("settings.devices.relay")}
                onChange={(enabled) => {
                  void backend.invoke("settings_set_relay", {
                    url: settings.relay_url ?? null,
                    enabled,
                  });
                }}
              />
            </div>
          </StatusRow>
          <StatusRow
            icon="link"
            label={t("settings.devices.alwaysOn")}
            help={t("pairing.alwaysOnHelp")}
            anchor="pairing_always_on"
            data-testid="devices-always-on">
            <Toggle
              checked={settings.pairing_always_on}
              ariaLabel={t("settings.devices.alwaysOn")}
              onChange={(enabled) => {
                void backend.invoke("settings_set_pairing_always_on", { enabled });
              }}
            />
          </StatusRow>
          {state.identity && <NameRow key={state.identity.name} name={state.identity.name} />}
        </SettingsRows>
      </SettingsAdvanced>
    </SettingsPart>
  );
}

/** 本机名称: typed, then saved with 保存 or Enter; Esc takes the typing back before it closes the
 *  settings. */
function NameRow({ name }: { name: string }) {
  const { backend } = useBackend();
  const shell = useShell();
  const { t } = useI18n();
  const [draft, setDraft] = useState(name);
  const next = draft.trim();
  const changed = next !== name && next.length > 0;
  const save = () => {
    if (!changed) return;
    void backend.invoke("device_rename", { name: next }).then(
      () => {
        shell.toast({ message: t("settings.devices.renamed"), duration: 3000 });
      },
      () => undefined,
    );
  };
  return (
    <StatusRow
      icon="user"
      label={t("settings.devices.name")}
      help={t("settings.devices.nameHelp")}
      anchor="device_name">
      <div className="flex max-w-full flex-wrap items-center gap-2">
        <Input
          size="sm"
          className="w-56 min-w-0 max-w-full flex-1"
          aria-label={t("settings.devices.name")}
          data-testid="device-name"
          data-user-text
          maxLength={MAX_NAME_CHARS}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") save();
            else if (e.key === "Escape" && draft !== name) {
              e.preventDefault();
              setDraft(name);
            }
          }}
        />
        <Button size="sm" variant="outline" disabled={!changed} onClick={save}>
          {t("settings.devices.save")}
        </Button>
      </div>
    </StatusRow>
  );
}
