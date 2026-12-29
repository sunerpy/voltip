import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DesktopStartup, StartupChange } from "@voltip/shared";
import {
  Button,
  Segmented,
  SettingsRows,
  StatusRow,
  Toggle,
  useBackend,
  useT,
  useUiState,
} from "@voltip/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShell } from "../../app/shell-context";

/** Login items and recovery paths are device-specific. Refresh after visiting OS settings and
 *  whenever a Linux panel starts or stops hosting our icon. */
export function StartupRows() {
  const { backend } = useBackend();
  const t = useT();
  const shell = useShell();
  const platform = useUiState().identity?.platform;
  const supported = platform === "windows" || platform === "linux";
  const [state, setState] = useState<DesktopStartup | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const serial = useRef(0);
  const busy = useRef(false);
  const refresh = useCallback(() => {
    if (busy.current) return;
    const n = ++serial.current;
    void backend.desktopStartup().then(
      (result) => {
        if (n === serial.current) {
          setState(result);
          setError(false);
        }
      },
      () => {
        if (n === serial.current) setError(true);
      },
    );
  }, [backend]);
  useEffect(() => {
    if (!supported) return;
    refresh();
    window.addEventListener("focus", refresh);
    const subscription = isTauri() ? listen("voltip://startup", refresh) : undefined;
    return () => {
      window.removeEventListener("focus", refresh);
      void subscription?.then(
        (stop) => stop(),
        () => undefined,
      );
    };
  }, [refresh, supported]);
  if (!supported) return null;
  if (!state)
    return error ? (
      <SettingsRows>
        <StatusRow
          label={t("settings.startup.login")}
          help={t("settings.startup.error")}
          anchor="login_start">
          <Button size="sm" variant="outline" onClick={refresh}>
            {t("common.retry")}
          </Button>
        </StatusRow>
      </SettingsRows>
    ) : null;

  const save = async (change: StartupChange) => {
    if (busy.current) return;
    const n = ++serial.current;
    busy.current = true;
    setSaving(true);
    setError(false);
    try {
      const next = await backend.desktopStartup(change);
      if (n === serial.current && next) setState(next);
    } catch {
      if (n === serial.current) {
        setError(true);
        // A failed registration must never leave a speculative toggle enabled.
        const current = await backend.desktopStartup().catch(() => null);
        if (n === serial.current && current) setState(current);
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const change = (request: Exclude<StartupChange, { kind: "quit" }>) => {
    if (
      state.recovery === "launcher" &&
      !state.launcher_confirmed &&
      (request.kind === "close" ? request.background : request.hidden)
    ) {
      shell.confirm({
        title: t("settings.startup.confirmTitle"),
        body: t("settings.startup.launcher"),
        confirmLabel: t("settings.startup.confirm"),
        tone: "primary",
        onConfirm: () => {
          void save({ ...request, confirm: true });
        },
      });
    } else {
      void save(request);
    }
  };
  const login = state.login;
  const enabled = login === "visible" || login === "hidden";
  const registered = enabled || login === "disabled" || login === "stale";
  const noRecovery = state.recovery === "none";
  const confirm = state.recovery === "launcher" && !state.launcher_confirmed;
  return (
    <SettingsRows>
      <StatusRow
        anchor="login_start"
        label={t("settings.startup.login")}
        icon="monitor"
        help={
          login === "disabled"
            ? t("settings.startup.disabled")
            : login === "conflict"
              ? t("settings.startup.conflict")
              : login === "stale"
                ? t("settings.startup.stale")
                : login === "unavailable"
                  ? t("settings.startup.unavailable")
                  : t("settings.startup.loginHelp")
        }>
        <Toggle
          ariaLabel={t("settings.startup.login")}
          checked={registered}
          disabled={saving || login === "unavailable" || login === "conflict"}
          onChange={(on) =>
            change({
              kind: "login",
              enabled: on,
              hidden: on && state.recovery === "tray",
              confirm: false,
            })
          }
        />
      </StatusRow>
      {enabled && (
        <StatusRow
          label={t("settings.startup.hidden")}
          icon="minimize"
          help={
            noRecovery
              ? t("settings.startup.hiddenFallback")
              : state.recovery === "launcher"
                ? t("settings.startup.launcher")
                : t("settings.startup.hiddenHelp")
          }>
          <Toggle
            ariaLabel={t("settings.startup.hidden")}
            checked={login === "hidden"}
            disabled={saving || (noRecovery && login !== "hidden")}
            onChange={(hidden) => change({ kind: "login", enabled: true, hidden, confirm: false })}
          />
        </StatusRow>
      )}
      <StatusRow
        anchor="close_window"
        label={t("settings.startup.close")}
        icon="x"
        help={
          !state.background
            ? t("settings.startup.exitHelp")
            : noRecovery
              ? t("settings.startup.minimize")
              : state.recovery === "tray"
                ? t("settings.startup.tray")
                : t("settings.startup.launcher")
        }
        note={
          confirm && state.background ? (
            <Button
              size="sm"
              disabled={saving}
              variant="outline"
              onClick={() => change({ kind: "close", background: true, confirm: false })}>
              {t("settings.startup.confirm")}
            </Button>
          ) : undefined
        }>
        <Segmented
          label={t("settings.startup.close")}
          value={state.background ? "background" : "exit"}
          options={[
            { value: "background", label: t("settings.startup.background"), disabled: saving },
            { value: "exit", label: t("settings.startup.exit"), disabled: saving },
          ]}
          onChange={(choice) =>
            change({ kind: "close", background: choice === "background", confirm: false })
          }
        />
      </StatusRow>
      {error && (
        <p role="alert" className="text-danger px-4 py-2 text-sm">
          {t("settings.startup.error")}
        </p>
      )}
    </SettingsRows>
  );
}

/** Keep the destructive action away from the persistent choice of close behaviour. */
export function QuitAction() {
  const { backend } = useBackend();
  const t = useT();
  const shell = useShell();
  const platform = useUiState().identity?.platform;
  if (platform !== "windows" && platform !== "linux") return null;
  const quit = () =>
    shell.confirm({
      title: t("settings.startup.quitQuestion"),
      body: t("settings.startup.quitHelp"),
      confirmLabel: t("settings.startup.quit"),
      tone: "danger",
      onConfirm: () => {
        void backend
          .desktopStartup({ kind: "quit" })
          .catch(() =>
            shell.toast({ message: t("settings.startup.error"), tone: "danger", duration: 3000 }),
          );
      },
    });
  return (
    <Button size="sm" variant="outline" onClick={quit}>
      {t("settings.startup.quit")}
    </Button>
  );
}
