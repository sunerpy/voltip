import {
  type RelayStatus,
  type Snapshot,
  type UiState,
  failureLabel,
  formatCode,
  formatRemaining,
  joinSentences,
  pairingStateLabel,
  platformLabel,
  relayTooOld,
  relayLabel,
} from "@voltip/shared";
import {
  Button,
  Chip,
  Icon,
  IconButton,
  LampText,
  Panel,
  Progress,
  QrCode,
  SafetyCodeView,
  useI18n,
} from "@voltip/ui";
import type { ReactNode } from "react";
import { copyText } from "../../app/shell-context";

export interface PairingPanelProps {
  pairing: Snapshot;
  identity: UiState["identity"];
  /** The relay link, for the connection footer. */
  relay: RelayStatus;
  ttlSecs: number;
  /** `Settings.pairing_always_on` (docs/pairing.md 「常开配对」): the core keeps a session waiting. */
  alwaysOn?: boolean;
  /** To the switch under 设置 › 连接; without it the panel does not mention 常开配对. */
  onAlwaysOnSettings?: () => void;
  onStart: () => void;
  onCancel: () => void;
  /** Reset the session and immediately start a new one (regenerate the QR code). */
  onRegenerate: () => void;
  /** Back to idle after a terminal state (done). */
  onDone: () => void;
  onConfirm: () => void;
  onReject: () => void;
  /** `ok` is false when the clipboard refused or is unavailable; nothing was copied then. */
  onCopied?: (what: string, ok: boolean) => void;
  /** Where the phone app is installed from: its page, and the address behind the QR code of it. */
  install?: { url: string; onOpen: () => void };
  /** No phone was ever paired: the introduction is the three steps, the installation first. */
  firstPhone?: boolean;
  /** The update, below the relay's minimum version (docs/pairing.md 「最低版本」). */
  onUpdate?: () => void;
}

/** One of the numbered steps to the first pairing. */
function Step({ n, title, children }: { n: number; title: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-aux font-semibold text-accent-text">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <span className="leading-6 text-body font-medium text-fg">{title}</span>
        {children}
      </div>
    </li>
  );
}

/** PAIRING panel: QR + six-digit code, how long they last in the corner, then safety-code
 *  verification. */
export function PairingPanel({
  pairing,
  identity,
  relay: relayStatus,
  ttlSecs,
  alwaysOn = false,
  onAlwaysOnSettings,
  onStart,
  onCancel,
  onRegenerate,
  onDone,
  onConfirm,
  onReject,
  onCopied,
  install,
  firstPhone = false,
  onUpdate,
}: PairingPanelProps) {
  const { t, locale } = useI18n();
  const phase = pairing.state.state;
  const remaining = pairing.remaining_secs ?? 0;
  const label = pairingStateLabel(pairing.state, locale);
  const headerRight =
    phase === "waiting_for_peer" ? (
      <LampText tone="ok">
        <span className="tabular-nums" data-testid="pairing-countdown">
          {t(alwaysOn ? "pairing.alwaysOnOpen" : "pairing.windowOpen", {
            remaining: formatRemaining(remaining),
          })}
        </span>
      </LampText>
    ) : (
      <LampText tone={label.tone === "neutral" ? "idle" : label.tone}>{label.text}</LampText>
    );

  const copy = async (what: string, text: string) => {
    const ok = await copyText(text);
    onCopied?.(what, ok);
  };

  // Below the relay's minimum version the core refuses to pair (board 20): instead of 开始配对,
  // why, and the update. A pairing already under way finishes as it would.
  const tooOld = relayTooOld(relayStatus);
  const blocked = tooOld !== undefined && (phase === "idle" || phase === "failed");

  const start = (
    <Button variant="primary" onClick={onStart} icon="qr" keys="Ctrl R">
      {t("pairing.start")}
    </Button>
  );
  const alwaysOnIdle = (
    <LampText tone="idle" pulse>
      {t("pairing.alwaysOnIdle")}
    </LampText>
  );

  // Keep the download instructions for a first pairing, even on a narrow display.
  const compact = phase === "idle" && !blocked && !(firstPhone && install !== undefined);
  const alwaysSwitch = onAlwaysOnSettings !== undefined && (
    <div className="pairing-settings" data-testid="pairing-always-on">
      <span>
        {t("pairing.alwaysOn")} · {t(`common.${alwaysOn ? "on" : "off"}`)}
      </span>
      <Button size="sm" variant="text" onClick={onAlwaysOnSettings}>
        {t("settings.devices.openSettings")}
      </Button>
    </div>
  );
  if (compact)
    return (
      <section
        className="desktop-card pairing-ready"
        data-testid="pairing-panel"
        data-phase={phase}>
        <div className="pairing-action">
          <span className="pairing-symbol" aria-hidden>
            <Icon name="qr" size={27} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-section font-semibold">{t("pairing.title")}</h2>
            <p className="mt-1 text-control leading-relaxed text-fg-muted">
              {t("pairing.intro", { ttl: ttlSecs })}
            </p>
            {alwaysOn && alwaysOnIdle}
          </div>
          {start}
        </div>
        <div className="pairing-foot">
          {install !== undefined && (
            <div className="flex flex-wrap items-center gap-2">
              <span>{t("pairing.installHint")}</span>
              <Button size="sm" variant="text" onClick={install.onOpen}>
                {t("pairing.openInstall")}
                <Icon name="external" size={13} />
              </Button>
            </div>
          )}
          {alwaysSwitch}
        </div>
      </section>
    );

  return (
    <section data-testid="pairing-panel" data-phase={phase}>
      <Panel eyebrow={t("pairing.title")} right={headerRight} className="desktop-card pairing-open">
        {blocked && (
          <div className="flex flex-col items-start gap-3 py-2" data-testid="pairing-too-old">
            <LampText tone="warn">{t("pairing.tooOld.title")}</LampText>
            <span className="text-aux text-warning">
              {t("pairing.relay", { state: relayLabel(relayStatus, locale).text })}
            </span>
            <p className="text-body leading-normal text-fg-muted">
              {tooOld.min_version === undefined
                ? t("pairing.tooOld.bodyAny")
                : t("pairing.tooOld.body", { min: tooOld.min_version })}
            </p>
            {onUpdate !== undefined && (
              <Button variant="primary" icon="download" onClick={onUpdate}>
                {t("pairing.tooOld.update")}
              </Button>
            )}
            <span className="tabular-nums text-caption text-fg-subtle">
              {tooOld.min_version === undefined
                ? t("pairing.tooOld.codeAny")
                : t("pairing.tooOld.code", { min: tooOld.min_version })}
            </span>
          </div>
        )}

        {phase === "idle" && !blocked && firstPhone && install !== undefined && (
          <ol className="flex w-full flex-col gap-5" data-testid="pairing-steps">
            <Step n={1} title={t("pairing.steps.install")}>
              <div className="flex flex-wrap items-center gap-4">
                <QrCode value={install.url} size={120} label={t("pairing.steps.installQr")} />
                <div className="flex min-w-[180px] flex-1 flex-col items-start gap-2">
                  <p className="text-aux leading-normal text-fg-muted">
                    {t("pairing.steps.installHelp")}
                  </p>
                  <Button size="sm" icon="external" onClick={install.onOpen}>
                    {t("pairing.openInstall")}
                  </Button>
                </div>
              </div>
            </Step>
            <Step n={2} title={t("pairing.steps.open")} />
            <Step n={3} title={t("pairing.steps.scan")}>
              <div className="flex flex-col items-start gap-3">
                {alwaysOn && alwaysOnIdle}
                {start}
                <p className="text-aux leading-normal text-fg-muted">
                  {t("pairing.intro", { ttl: ttlSecs })}
                </p>
              </div>
            </Step>
          </ol>
        )}
        {phase === "creating_session" && (
          <div className="flex flex-col gap-3 py-2">
            <div
              className="h-[168px] w-[168px] animate-pulse rounded-6 bg-inset hairline"
              aria-label={t("pairing.generating")}
              role="img"
            />
            <span className="tabular-nums text-caption text-fg-muted">{t("pairing.creating")}</span>
          </div>
        )}

        {(phase === "waiting_for_peer" || phase === "expired") && (
          <div className="flex flex-wrap gap-6">
            {/* The QR keeps its 168 px module size (scannability); everything else is fluid. */}
            <QrCode
              className="shrink-0"
              value={pairing.ticket_uri ?? "voltip://pair"}
              dimmed={phase === "expired"}
              overlay={phase === "expired" ? <Chip round>{t("pairing.expired")}</Chip> : undefined}
            />
            <div className="flex min-w-[200px] flex-1 flex-col gap-3">
              <div>
                <div className="text-caption text-fg-subtle">{t("pairing.code")}</div>
                <div
                  className="mono text-[calc(28px*var(--type-scale))] leading-none tracking-[0.12em] text-fg"
                  data-testid="pairing-code">
                  {formatCode(pairing.code ?? "")}
                </div>
              </div>
              <div>
                <div className="text-caption text-fg-subtle">{t("pairing.fingerprint")}</div>
                <div className="mono flex items-center gap-2 text-body text-fg">
                  {identity?.fingerprint ?? "—"}
                  {identity && (
                    <IconButton
                      icon="copy"
                      label={t("pairing.copyFingerprint")}
                      onClick={() => void copy(t("pairing.fingerprintWhat"), identity.fingerprint)}
                    />
                  )}
                </div>
                <div className="mt-0.5 text-caption text-fg-muted">{t("pairing.scanNote")}</div>
              </div>
              <div className="flex items-center gap-1.5 text-aux text-fg-muted">
                <Icon name="alert" size={13} className="text-danger" />
                {t("pairing.warning")}
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={onRegenerate} icon="refresh" keys="Ctrl R">
                  {phase === "expired" ? t("pairing.regenerate") : t("pairing.regenerateQr")}
                </Button>
                {phase === "waiting_for_peer" && (
                  <>
                    <Button
                      onClick={() => void copy(t("pairing.linkWhat"), pairing.ticket_uri ?? "")}>
                      {t("pairing.copyLink")}
                    </Button>
                    {/* Always on, the switch below closes the window. */}
                    {!alwaysOn && (
                      <Button variant="ghost" onClick={onCancel}>
                        {t("pairing.cancel")}
                      </Button>
                    )}
                  </>
                )}
                {phase === "expired" && (
                  <span className="text-aux text-danger">
                    {t("pairing.expiredNote", { ttl: ttlSecs })}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {phase === "key_exchange" && (
          <div className="flex flex-col gap-3 py-2">
            <div className="text-body text-fg">
              {t("pairing.joined", { name: pairing.peer?.name ?? t("pairing.phone") })}
            </div>
            <div className="max-w-[240px]">
              <Progress indeterminate />
            </div>
            <span className="mono text-caption text-fg-subtle">
              Noise_XX_25519_ChaChaPoly_SHA256
            </span>
          </div>
        )}

        {phase === "awaiting_verification" && pairing.safety_code && (
          <div className="flex flex-col gap-4 py-1">
            <div className="text-body text-fg-muted">
              {pairing.peer && <span className="font-medium text-fg">{pairing.peer.name}</span>}
              {/* A phone that proved it scanned the QR code needs no click here (docs/pairing.md
                「扫码配对只在手机上确认」): the core confirmed for this computer. */}
              {joinSentences(
                pairing.peer
                  ? t("pairing.peerDone", {
                      name: "",
                      platform: platformLabel(pairing.peer.platform, locale),
                    })
                  : t("pairing.peerDoneAnon"),
                pairing.scanned ? t("pairing.scanned") : t("pairing.verifyNote"),
              )}
            </div>
            <SafetyCodeView code={pairing.safety_code} />
            <div className="flex items-center gap-2">
              {!pairing.scanned && (
                <Button
                  variant="primary"
                  onClick={onConfirm}
                  disabled={pairing.local_confirmed}
                  icon="check">
                  {pairing.local_confirmed ? t("pairing.waitingPeer") : t("pairing.confirm")}
                </Button>
              )}
              <Button variant="ghost" onClick={onReject} className="text-danger">
                {t("pairing.reject")}
              </Button>
              {pairing.scanned && !pairing.peer_confirmed && (
                <LampText tone="accent" pulse>
                  {t("pairing.waitingPhone")}
                </LampText>
              )}
              {pairing.peer_confirmed && (
                <LampText tone="ok">{t("pairing.peerConfirmed")}</LampText>
              )}
            </div>
          </div>
        )}

        {phase === "trusted" && (
          <div className="flex flex-col items-start gap-3 py-2">
            <LampText tone="ok">
              {t("pairing.trusted", { name: pairing.peer?.name ?? t("pairing.newDevice") })}
            </LampText>
            <p className="text-body text-fg-muted">{t("pairing.trustedNote")}</p>
            {alwaysOn && <p className="text-aux text-fg-muted">{t("pairing.alwaysOnNext")}</p>}
            <div className="flex gap-2">
              <Button variant="primary" onClick={onDone}>
                {t("pairing.done")}
              </Button>
              <Button onClick={onStart}>{t("pairing.another")}</Button>
            </div>
          </div>
        )}

        {(phase === "rejected" || (phase === "failed" && !blocked)) && (
          <div className="flex flex-col items-start gap-3 py-2">
            <LampText tone="danger">
              {phase === "rejected"
                ? t("pairing.rejected")
                : t("pairing.failed", {
                    reason: failureLabel(
                      pairing.state.state === "failed"
                        ? pairing.state.reason
                        : { kind: "protocol" },
                      locale,
                    ),
                  })}
            </LampText>
            {alwaysOn && <p className="text-aux text-fg-muted">{t("pairing.alwaysOnNext")}</p>}
            <Button variant="primary" onClick={onStart} icon="refresh" keys="Ctrl R">
              {t("pairing.restart")}
            </Button>
          </div>
        )}

        {alwaysSwitch && <div className="pairing-foot">{alwaysSwitch}</div>}
      </Panel>
    </section>
  );
}
