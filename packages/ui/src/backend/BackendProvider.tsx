import {
  type Backend,
  type UiEvent,
  type UiState,
  applyEvent,
  defaultSettings,
  emptyAudioCache,
  emptyImports,
  emptyModelsLocation,
  emptyAutoBackup,
  emptyEngineStatus,
  emptyHomeStatus,
  emptyHotkeyStatus,
  emptyMcpStatus,
  emptyUsageView,
  idleDictation,
  idleUpdate,
} from "@voltip/shared";
import { type ReactNode, createContext, useContext, useEffect, useMemo, useState } from "react";

export interface BackendContextValue {
  backend: Backend;
  /** `undefined` until `core_state` resolved. */
  state: UiState | undefined;
  /** Last non-state event (trusted / identity_changed / message / error) for toasts and banners. */
  lastEvent: UiEvent | undefined;
  error: string | undefined;
}

const BackendContext = createContext<BackendContextValue | undefined>(undefined);

export interface BackendProviderProps {
  backend: Backend;
  children: ReactNode;
  /** Side channel for every event, in arrival order (toasts, banners). */
  onEvent?: (event: UiEvent) => void;
}

/** Loads `core_state`, folds every `voltip://event` into it and shares both via context.
 *
 *  Every event that arrives before `core_state` answers is kept and folded onto the answer in
 *  arrival order (docs/dictation.md §33.2): the answer can be older than any of them, and an
 *  event dropped here would leave its part of the window as it was, for good (the relay at
 *  认证中 while it was connected, user report 2026-11-02). Each event sets whole parts of the
 *  state, so one the answer already holds folds to the same result. A whole `state` event shows
 *  at once; the events kept until the answer still decide what follows it. */
export function BackendProvider({ backend, children, onEvent }: BackendProviderProps) {
  const [state, setState] = useState<UiState | undefined>(undefined);
  const [lastEvent, setLastEvent] = useState<UiEvent | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    /** The events since the listener started, until `core_state` answers. */
    let early: UiEvent[] | undefined = [];
    const off = backend.on((event) => {
      if (!alive) return;
      early?.push(event);
      setState((prev) => {
        if (prev) return applyEvent(prev, event);
        return event.type === "state" ? applyEvent(EMPTY, event) : prev;
      });
      setLastEvent(event);
      onEvent?.(event);
    });
    backend
      .getState()
      .then((s) => {
        if (!alive) return;
        const kept = early ?? [];
        early = undefined;
        setState(kept.reduce(applyEvent, s));
      })
      .catch((e: unknown) => {
        early = undefined;
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
      off();
    };
  }, [backend, onEvent]);

  const value = useMemo(
    () => ({ backend, state, lastEvent, error }),
    [backend, state, lastEvent, error],
  );
  return <BackendContext.Provider value={value}>{children}</BackendContext.Provider>;
}

const EMPTY: UiState = {
  identity: null,
  settings: defaultSettings(),
  secret_backend: "",
  app_version: "",
  relay: { state: "disconnected", attempts: 0, source: "none" },
  pairing: {
    state: { state: "idle" },
    local_confirmed: false,
    peer_confirmed: false,
    scanned: false,
  },
  devices: [],
  hotkey: emptyHotkeyStatus(),
  dictation: idleDictation(),
  audio_cache: emptyAudioCache(),
  imports: emptyImports(),
  sent_texts: [],
  history_recent: [],
  history_total: 0,
  engines: emptyEngineStatus(),
  update: idleUpdate(),
  models: [],
  models_location: emptyModelsLocation(),
  auto_backup: emptyAutoBackup(),
  recognition_trial: null,
  dictionary: [],
  rules: [],
  vocabulary_ignored: [],
  scenes: [],
  presets: [],
  hardware: { cpu_threads: 0, gpus: [] },
  connectivity: { running: false },
  mirrors: [],
  phone_outbox_too_large: [],
  serve: { available: false, phase: "off" },
  network: { proxy_password: false },
  home: emptyHomeStatus(),
  mcp: emptyMcpStatus(),
  usage: emptyUsageView(),
};

export function useBackend(): BackendContextValue {
  const ctx = useContext(BackendContext);
  if (!ctx) throw new Error("useBackend must be used inside <BackendProvider>");
  return ctx;
}

/** Convenience: the current state or the empty placeholder while loading. */
export function useUiState(): UiState {
  return useBackend().state ?? EMPTY;
}
