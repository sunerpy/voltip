import {
  type ArgsOf,
  type DeviceView,
  type DictationStatus,
  MAX_SYNC_PEERS,
  type MutationCommand,
  type TFunction,
  connectionLabel,
  errorText,
  formatDate,
  formatElapsed,
  isPhone,
  platformLabel,
  relativeTime,
  relayTooOld,
  shortFingerprint,
  takeFailureText,
} from "@voltip/shared";
import {
  Banner,
  Button,
  IconButton,
  Card,
  ConnectivityCheck,
  EmptyState,
  LampText,
  LedMeter,
  Panel,
  Readout,
  Table,
  type TableColumn,
  Toggle,
  useBackend,
  useI18n,
  useNow,
  useUiState,
} from "@voltip/ui";
import { useMemo, useState } from "react";
import { PairingPanel } from "../features/pairing/PairingPanel";
import { levelFraction, useAudioMeter } from "../features/audio/useAudioMeter";
import { useTickingNow } from "../features/dictation/useDictation";
import { usePageShortcuts, withCommand } from "../app/page-shortcuts";
import { useRouter } from "../app/router";
import { useShell } from "../app/shell-context";
import { useUpdateAction } from "../features/update/useUpdateAction";

const PAIRING_TTL_SECS = 120;

/** What travels over the E2EE channel (docs/dictation.md §20). */
const SYNC_ROWS = ["text", "audio", "result", "history", "upload", "unpair"] as const;

const LIVE_METER_SEGMENTS = 28;

/** The phone microphone panel's line: a phone's take by its phase, else who is online. */
export function phoneTakeText(
  dictation: DictationStatus,
  onlinePhone: string | undefined,
  now: number,
  t: TFunction,
  locale: Parameters<typeof takeFailureText>[1],
): { text: string; tone: "ok" | "accent" | "danger" | "idle" } {
  const name = dictation.remote;
  const phase = dictation.phase;
  if (name !== undefined) {
    switch (phase.phase) {
      case "listening":
        return {
          text: t("devices.live.listening", {
            name,
            elapsed: formatElapsed(phase.ready ? now - phase.started_at : 0),
          }),
          tone: "ok",
        };
      case "processing":
        return { text: t("devices.live.processing", { name }), tone: "accent" };
      case "done":
        return { text: t("devices.live.done", { name, n: phase.chars }), tone: "ok" };
      case "failed":
        return {
          text: t("devices.live.failed", {
            name,
            reason: takeFailureText(
              { phase, kind: dictation.kind, source: dictation.source },
              locale,
            ),
          }),
          tone: "danger",
        };
      case "cancelled":
        return { text: t("devices.live.cancelled", { name }), tone: "idle" };
      case "idle":
        break;
    }
  }
  return onlinePhone === undefined
    ? { text: t("devices.live.none"), tone: "idle" }
    : { text: t("devices.live.ready", { name: onlinePhone }), tone: "idle" };
}

const LIMITS = ["notIme", "relayBlind", "identityAlert", "oneMic"] as const;

/** Phone microphone: pairing panel + device table (left), live / sync / limits (right). */
export function Devices() {
  const { backend } = useBackend();
  const state = useUiState();
  const shell = useShell();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const now = useNow();

  const changed = useMemo(
    () =>
      state.devices.flatMap((d) =>
        d.connection.state === "identity_changed" && !dismissed.includes(d.device.public_key)
          ? [{ device: d, presented: d.connection.presented_fingerprint }]
          : [],
      ),
    [state.devices, dismissed],
  );

  const invoke = <C extends MutationCommand>(name: C, ...args: ArgsOf<C>) => {
    void backend.invoke(name, ...args);
  };

  const forget = (view: DeviceView) => {
    // docs/dictation.md §20.8: an offline phone is not told, so its copy of this computer stays.
    const offlinePhone = isPhone(view) && view.connection.state !== "online";
    shell.confirm({
      title: t("devices.confirm.forgetTitle", { name: view.device.name }),
      body: offlinePhone
        ? `${t("devices.confirm.forgetBody")}${t("devices.confirm.forgetOffline")}`
        : t("devices.confirm.forgetBody"),
      facts: t("devices.confirm.forgetFacts", {
        fingerprint: view.device.fingerprint,
        date: formatDate(view.device.trusted_at),
      }),
      confirmLabel: t("devices.confirm.forget"),
      tone: "danger",
      onConfirm: () => {
        invoke("device_forget", { publicKey: view.device.public_key });
        shell.toast({
          message: t("devices.confirm.forgotten", { name: view.device.name }),
          duration: 3000,
        });
      },
    });
  };

  const online = state.devices.filter((d) => d.connection.state === "online");
  // docs/dictation.md §20.8: at most MAX_SYNC_PEERS phones sync; the others' switch stays off.
  const syncing = state.devices.filter((d) => isPhone(d) && d.device.sync).length;
  const setSync = (view: DeviceView, on: boolean) => {
    backend
      .invoke("device_sync_set", { publicKey: view.device.public_key, on })
      .catch((e: unknown) => {
        shell.toast({ message: errorText(e), duration: 3000, tone: "danger" });
      });
  };
  const columns: TableColumn<DeviceView>[] = [
    {
      id: "device",
      header: t("devices.column.device"),
      minWidth: 112,
      cell: (r) => ({
        type: "two",
        primary: `${r.device.name} · ${platformLabel(r.device.platform, locale)}`,
        secondary: t("devices.column.pairedOn", {
          fingerprint: shortFingerprint(r.device.fingerprint),
          date: formatDate(r.device.trusted_at).slice(5),
        }),
      }),
    },
    {
      id: "seen",
      header: t("devices.column.lastSeen"),
      fit: true,
      align: "right",
      cell: (r) => ({
        type: "text",
        text: relativeTime(r.device.last_seen, now, locale),
        muted: true,
      }),
    },
    {
      id: "state",
      header: t("devices.column.state"),
      fit: true,
      cell: (r) => {
        const l = connectionLabel(r.connection, locale);
        return {
          type: "lamp",
          tone: l.tone === "neutral" ? "idle" : l.tone,
          text: l.text,
          pulse: r.connection.state === "connecting",
        };
      },
    },
    {
      id: "sync",
      header: t("devices.column.sync"),
      fit: true,
      cell: (r) => {
        if (!isPhone(r)) return { type: "text", text: "—", muted: true };
        const full = !r.device.sync && syncing >= MAX_SYNC_PEERS;
        return (
          <span
            data-testid="device-sync"
            title={full ? t("devices.syncSwitch.limit", { max: MAX_SYNC_PEERS }) : undefined}>
            <Toggle
              checked={r.device.sync}
              disabled={full}
              ariaLabel={t("devices.syncSwitch.toggle", { name: r.device.name })}
              onChange={(on) => {
                setSync(r, on);
              }}
            />
          </span>
        );
      },
    },
    {
      id: "actions",
      header: "",
      width: 68,
      align: "right",
      cell: (r) => (
        <span className="inline-flex gap-0.5">
          <IconButton
            icon="chat"
            label={t("devices.action.sendTest")}
            disabled={r.connection.state !== "online"}
            onClick={() => {
              invoke("send_text", {
                publicKey: r.device.public_key,
                body: t("devices.action.testBody"),
              });
            }}
          />
          <IconButton
            icon="trash"
            label={t("devices.action.forget")}
            tone="danger"
            onClick={() => {
              forget(r);
            }}
          />
        </span>
      ),
    },
  ];

  const startPairing = () => {
    invoke("pairing_start");
  };
  const regeneratePairing = () => {
    invoke("pairing_reset");
    invoke("pairing_start");
  };
  // Ctrl R (the keycaps on 重新生成二维码): a new code while one is shown or expired, a first one
  // when nothing is running; a handshake in progress is never interrupted by a key.
  usePageShortcuts((e) => {
    if (!withCommand(e) || e.key.toLowerCase() !== "r") return false;
    const phase = state.pairing.state.state;
    if (phase === "waiting_for_peer" || phase === "expired") regeneratePairing();
    else if (phase === "idle" || phase === "failed" || phase === "rejected") startPairing();
    // Swallowed either way: in the webview Ctrl R would reload the whole client.
    return true;
  });

  // docs/dictation.md §20: a phone's take runs here; the meter shows the phone's audio (the shell
  // feeds the phone's levels to the meter channel while it records).
  const dictation = state.dictation;
  const phoneListening = dictation.remote !== undefined && dictation.phase.phase === "listening";
  const meter = useAudioMeter(phoneListening);
  const tick = useTickingNow(phoneListening);
  const phone =
    (dictation.remote === undefined
      ? undefined
      : online.find((d) => d.device.name === dictation.remote)) ?? online[0];
  const live = phoneTakeText(dictation, phone?.device.name, tick, t, locale);
  // Below the relay's minimum version (docs/pairing.md 「最低版本」).
  const tooOld = relayTooOld(state.relay);
  const update = useUpdateAction();

  return (
    // Pairing and the device table on the left, what the phone does on the right. The right column
    // follows the window between 300 and 380 px; where the device table would be cut short, it
    // drops under the table.
    <div className="@container mx-auto w-full max-w-[1440px] p-6" data-testid="page-devices">
      <div className="grid grid-cols-1 gap-4 @min-[56rem]:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]">
        <div className="flex min-w-0 flex-col gap-4">
          {tooOld && (
            <div data-testid="devices-too-old">
              <Banner
                tone="warn"
                marker="bar"
                title={t("devices.tooOld.title")}
                actions={
                  <>
                    <Button size="sm" variant="primary" icon="download" onClick={update.install}>
                      {t("devices.tooOld.update")}
                    </Button>
                    <Button size="sm" onClick={update.open}>
                      {t("devices.tooOld.notes")}
                    </Button>
                  </>
                }>
                {tooOld.min_version === undefined
                  ? t("devices.tooOld.bodyAny", { current: state.app_version })
                  : t("devices.tooOld.body", {
                      min: tooOld.min_version,
                      current: state.app_version,
                    })}
              </Banner>
            </div>
          )}
          <PairingPanel
            pairing={state.pairing}
            identity={state.identity}
            relay={state.relay}
            ttlSecs={PAIRING_TTL_SECS}
            alwaysOn={state.settings.pairing_always_on}
            onAlwaysOnSettings={() => {
              navigate({ name: "settings", section: "connect", anchor: "pairing_always_on" });
            }}
            onStart={startPairing}
            onCancel={() => {
              invoke("pairing_cancel");
            }}
            onRegenerate={regeneratePairing}
            onUpdate={update.install}
            onDone={() => {
              invoke("pairing_reset");
            }}
            onConfirm={() => {
              invoke("pairing_confirm");
            }}
            onReject={() => {
              invoke("pairing_reject");
            }}
            onCopied={(what, ok) => {
              shell.toast(
                ok
                  ? { message: t("devices.copied", { what }), duration: 2000 }
                  : { message: t("common.clipboardUnavailable"), duration: 3000, tone: "danger" },
              );
            }}
          />

          {changed.map((c) => (
            <Banner
              key={c.device.device.public_key}
              tone="danger"
              marker="bar"
              title={t("devices.identityBanner.title", { name: c.device.device.name })}
              actions={
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      forget(c.device);
                    }}>
                    {t("devices.identityBanner.forget")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDismissed((prev) => [...prev, c.device.device.public_key]);
                    }}>
                    {t("devices.identityBanner.later")}
                  </Button>
                </>
              }>
              {t("devices.identityBanner.body", {
                recorded: c.device.device.fingerprint,
                presented: c.presented,
              })}
            </Banner>
          ))}

          <Panel
            eyebrow={t("devices.panel.paired")}
            right={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="tabular-nums whitespace-nowrap text-fg-muted">
                  {t("devices.panel.count", {
                    paired: state.devices.length,
                    online: online.length,
                  })}
                </span>
              </div>
            }>
            <Table
              bleed
              label={t("devices.panel.paired")}
              columns={columns}
              rows={state.devices}
              rowKey={(r) => r.device.public_key}
              rowClassName={(r) =>
                r.connection.state === "identity_changed" ? "*:bg-danger-soft/40" : undefined
              }
              empty={
                <EmptyState compact icon="phone" title={t("devices.panel.emptyTitle")}>
                  {t("devices.panel.emptyBody")}
                </EmptyState>
              }
            />
            <p className="mt-2 text-caption text-fg-subtle">{t("devices.panel.note")}</p>
            {!state.settings.relay_enabled && (
              <div
                className="mt-1 flex flex-wrap items-center gap-x-2 text-caption text-warning"
                data-testid="devices-relay-off-note">
                <span>{t("devices.panel.relayOffNote")}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    navigate({ name: "settings", section: "connect", anchor: "relay" });
                  }}>
                  {t("settings.devices.openSettings")}
                </Button>
              </div>
            )}
            <p className="mt-1 text-caption text-fg-subtle" data-testid="devices-sync-note">
              {t("devices.panel.syncNote")}
              {syncing >= MAX_SYNC_PEERS &&
                ` ${t("devices.syncSwitch.limit", { max: MAX_SYNC_PEERS })}`}
            </p>
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Panel
            eyebrow={t("devices.live.title")}
            data-testid="live-panel"
            data-remote={dictation.remote}>
            <LampText tone={live.tone} pulse={phoneListening}>
              {live.text}
            </LampText>
            <LedMeter
              level={phoneListening && meter.frame ? levelFraction(meter.frame.rms_dbfs) : 0}
              segments={LIVE_METER_SEGMENTS}
              size="md"
              className="mt-3"
              disabled={!phoneListening}
              label={t("devices.live.meter")}
            />
            <div className="tabular-nums mt-1 flex justify-between text-caption text-fg-subtle">
              <span>-60</span>
              <span>-40</span>
              <span>-20</span>
              <span>-12</span>
              <span>-6</span>
              <span>0 dBFS</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Readout
                label={t("devices.live.audio")}
                value={t("devices.live.audioValue")}
                size="sm"
              />
              <Readout
                label={t("devices.live.phone")}
                value={phone?.device.name ?? "—"}
                size="sm"
                muted={phone === undefined}
              />
            </div>
            <p className="mt-3 text-aux text-fg-muted">{t("devices.live.note")}</p>
          </Panel>

          <Panel eyebrow={t("connectivity.title")}>
            <ConnectivityCheck
              status={state.connectivity}
              onRun={() => {
                void backend.invoke("connectivity_check");
              }}
            />
          </Panel>

          <Panel
            eyebrow={t("devices.syncPanel.title")}
            right={
              <span className="tabular-nums text-fg-subtle">
                {online.length > 0
                  ? t("devices.syncPanel.inSync")
                  : t("devices.syncPanel.localOnly")}
              </span>
            }>
            <p className="text-aux leading-normal text-fg-muted">{t("devices.syncPanel.body")}</p>
            <table className="mt-2 w-full text-aux">
              <tbody>
                {SYNC_ROWS.map((row) => (
                  <tr key={row} className="border-t border-border">
                    <td className="py-1.5 text-fg">{t(`devices.sync.${row}`)}</td>
                    <td className="tabular-nums py-1.5 text-fg-muted">
                      {t(`devices.sync.${row}Dir`)}
                    </td>
                    <td className="tabular-nums py-1.5 text-right text-fg-subtle">
                      {t(`devices.sync.${row}How`)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="tabular-nums mt-2 text-caption text-fg-subtle">
              {t("devices.syncPanel.crypto")}
            </div>
          </Panel>

          <Card>
            <div className="eyebrow mb-2">{t("devices.limitsTitle")}</div>
            <ul className="flex flex-col gap-1.5 text-aux leading-normal text-fg-muted">
              {LIMITS.map((l) => (
                <li key={l} className="flex gap-2">
                  <span className="text-fg-subtle">×</span>
                  <span>{t(`devices.limits.${l}`)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
