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
  phoneInstallUrl,
  platformLabel,
  relativeTime,
  relayLabel,
  relayTooOld,
  shortFingerprint,
  takeFailureText,
} from "@voltip/shared";
import {
  Banner,
  Button,
  IconButton,
  ConnectivityCheck,
  EmptyState,
  Icon,
  LampText,
  LedMeter,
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
import { DESKTOP_PAGE } from "../shell/page-margins";

const PAIRING_TTL_SECS = 120;

/** What travels over the E2EE channel (docs/dictation.md §20). */
const SYNC_ROWS = ["text", "audio", "result", "history", "upload", "unpair"] as const;

const LIVE_METER_SEGMENTS = 28;

/** How long the core takes at most to refuse a message it cannot send. */
const SEND_REFUSAL_MS = 300;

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

/** The pairing controls, paired devices and their current connection. */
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

  // The core takes the message without an answer; one it could not send comes back as an `error`
  // event, whose own message says why (`App`), so only its absence is told here.
  const sendTest = (view: DeviceView) => {
    let refused = false;
    const stop = backend.on((event) => {
      if (event.type === "error") refused = true;
    });
    backend
      .invoke("send_text", {
        publicKey: view.device.public_key,
        body: t("devices.action.testBody"),
      })
      .catch((e: unknown) => {
        refused = true;
        shell.toast({ message: errorText(e), duration: 5000, tone: "danger" });
      })
      .finally(() => {
        setTimeout(() => {
          stop();
          if (refused) return;
          shell.toast({
            message: t("devices.action.testSent", { name: view.device.name }),
            duration: 3000,
          });
        }, SEND_REFUSAL_MS);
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
      cell: (r) => {
        const name = `${r.device.name} · ${platformLabel(r.device.platform, locale)}`;
        return (
          <div className="device-name">
            <span className="device-glyph" aria-hidden>
              <Icon name={isPhone(r) ? "phone" : "monitor"} size={17} />
            </span>
            <div className="min-w-0">
              <span className="block truncate font-semibold" title={name} data-user-text="">
                {name}
              </span>
              <span className="mt-1 block truncate text-aux text-fg-muted">
                {t("devices.column.pairedOn", {
                  fingerprint: shortFingerprint(r.device.fingerprint),
                  date: formatDate(r.device.trusted_at).slice(5),
                })}
              </span>
            </div>
          </div>
        );
      },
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
      fit: true,
      align: "right",
      cell: (r) => (
        <span className="inline-flex gap-0.5">
          <Button
            size="sm"
            icon="send"
            aria-label={t("devices.action.sendTest")}
            title={t("devices.action.sendTest")}
            disabled={r.connection.state !== "online"}
            onClick={() => {
              sendTest(r);
            }}>
            <span className="device-send-label">{t("devices.action.sendTest")}</span>
          </Button>
          <IconButton
            icon="unlink"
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

  const canStart =
    relayTooOld(state.relay) === undefined &&
    (["idle", "failed", "rejected"] as const).some((phase) => phase === state.pairing.state.state);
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

  const relay = relayLabel(state.relay, locale);
  return (
    <div className={`devices-page @container ${DESKTOP_PAGE}`} data-testid="page-devices">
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
        firstPhone={!state.devices.some(isPhone)}
        install={{
          url: phoneInstallUrl(locale),
          onOpen: () => {
            backend.guideOpen("phone", locale).catch((e: unknown) => {
              shell.toast({ message: errorText(e), duration: 5000, tone: "danger" });
            });
          },
        }}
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
                data-testid="identity-unpair"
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

      <section data-testid="paired-devices">
        <div className="desktop-section-heading">
          <h2 data-section-title="">{t("devices.panel.paired")}</h2>
          <span className="text-aux tabular-nums text-fg-muted">
            {t("devices.panel.count", { paired: state.devices.length, online: online.length })}
          </span>
        </div>
        <div className="desktop-card devices-table">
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
              <EmptyState
                compact
                icon="phone"
                title={t("devices.panel.emptyTitle")}
                actions={
                  canStart ? (
                    <Button size="sm" onClick={startPairing}>
                      {t("pairing.start")}
                    </Button>
                  ) : undefined
                }>
                {state.pairing.state.state === "waiting_for_peer"
                  ? t("devices.panel.emptyScan")
                  : undefined}
              </EmptyState>
            }
          />
          <div className="device-notes">
            <Icon name="info" size={15} className="mt-0.5 shrink-0" />
            <div>
              <span>{t("devices.panel.note")}</span>{" "}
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
              <span data-testid="devices-sync-note">
                {t("devices.panel.syncNote")}
                {syncing >= MAX_SYNC_PEERS &&
                  ` ${t("devices.syncSwitch.limit", { max: MAX_SYNC_PEERS })}`}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section data-testid="pairing-connect">
        <div className="desktop-section-heading">
          <h2 data-section-title="">{t("pairing.connectTitle")}</h2>
          <LampText tone={relay.tone === "neutral" ? "idle" : relay.tone}>
            {t("pairing.relay", { state: relay.text })}
          </LampText>
        </div>
        <div className="desktop-card device-connection">
          <div className="device-checks">
            <div className="device-row" data-testid="live-panel" data-remote={dictation.remote}>
              <span className="device-glyph device-voice" aria-hidden>
                <Icon name="mic" size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <h3>{t("devices.live.title")}</h3>
                <div className="text-aux text-fg-muted">
                  <LampText tone={live.tone} pulse={phoneListening}>
                    {live.text}
                  </LampText>
                  {phoneListening && (
                    <LedMeter
                      level={meter.frame ? levelFraction(meter.frame.rms_dbfs) : 0}
                      segments={LIVE_METER_SEGMENTS}
                      size="md"
                      className="mt-3"
                      label={t("devices.live.meter")}
                    />
                  )}
                </div>
              </div>
            </div>
            <div className="device-row">
              <span className="device-glyph" aria-hidden>
                <Icon name="link" size={17} />
              </span>
              <div className="min-w-0 flex-1">
                <h3>{t("connectivity.title")}</h3>
                <ConnectivityCheck
                  status={state.connectivity}
                  onRun={() => {
                    void backend.invoke("connectivity_check");
                  }}
                />
              </div>
            </div>
          </div>
          <PrivacyAndLimits />
        </div>
      </section>
    </div>
  );
}

/** 隐私与限制: what travels between the phone and this computer, what the phone is not, and the
 *  technical details, for who asks. */
function PrivacyAndLimits() {
  const { t } = useI18n();
  return (
    <details className="group device-info" data-testid="devices-privacy">
      <summary className="device-row cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
        <span className="device-glyph" aria-hidden>
          <Icon name="shield" size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{t("devices.privacyTitle")}</span>
          <span className="mt-1 block text-aux text-fg-muted">{t("pairing.connect")}</span>
        </span>
        <Icon
          name="chevronRight"
          size={16}
          className="shrink-0 text-fg-muted transition-transform group-open:rotate-90"
        />
      </summary>
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 border-t border-border py-4 text-aux leading-normal text-fg-muted @min-[56rem]:grid-cols-2">
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="text-body font-medium text-fg">{t("devices.syncPanel.title")}</h3>
          <p>{t("devices.syncPanel.body")}</p>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-fg-subtle">
            {SYNC_ROWS.map((row) => (
              <li key={row}>
                <span className="text-fg">{t(`devices.sync.${row}`)}</span>
                {t("devices.sync.row", {
                  direction: t(`devices.sync.${row}Dir`),
                  how: t(`devices.sync.${row}How`),
                })}
              </li>
            ))}
          </ul>
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="text-body font-medium text-fg">{t("devices.limitsTitle")}</h3>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-fg-subtle">
            {LIMITS.map((l) => (
              <li key={l}>{t(`devices.limits.${l}`)}</li>
            ))}
          </ul>
          <p>{t("devices.live.note")}</p>
          <p className="text-caption text-fg-subtle">{t("devices.syncPanel.crypto")}</p>
        </section>
      </div>
    </details>
  );
}
