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
  enginesReported,
  idleDictation,
  idleUpdate,
} from "@voltip/shared";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";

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

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 10_000;

/** The initial placeholder is distinct from a real report of a missing key or model. */
function reported(engines: UiState["engines"]) {
  return enginesReported(engines) || engines.asr_ready || engines.asr_issue !== undefined;
}

/** Subscribe once. Until the core has reported its engines, retry only the local snapshot
 *  query. Each event replaces an independent part of the state (`applyEvent`), so the latest
 *  event of each type suffices even when a read fails or takes a long time (§33.2). */
export function BackendProvider({ backend, children, onEvent }: BackendProviderProps) {
  const [state, setState] = useState<UiState | undefined>(undefined);
  const [lastEvent, setLastEvent] = useState<UiEvent | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const notify = useEffectEvent((event: UiEvent) => onEvent?.(event));

  useEffect(() => {
    let alive = true;
    let current: UiState | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    let generation = 0;
    let loaded = false;
    const pending = new Map<UiEvent["type"], UiEvent>();

    function publish(next: UiState) {
      current = next;
      setState(next);
      if (!loaded && reported(next.engines)) {
        loaded = true;
        clearTimeout(retry);
        pending.clear();
        setError(undefined);
      }
    }

    async function read() {
      const started = generation;
      try {
        let snapshot = await backend.getState();
        if (!alive || loaded) return;
        // A whole state event supersedes the read it overtook. Otherwise replay changes
        // received during this read or while waiting for it after an earlier failure.
        if (generation === started) {
          for (const event of pending.values()) snapshot = applyEvent(snapshot, event);
          publish(snapshot);
        }
      } catch (e: unknown) {
        if (!alive || loaded) return;
        if (generation === started) setError(e instanceof Error ? e.message : String(e));
      }
      if (!loaded) {
        retry = setTimeout(() => void read(), delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
    }

    const off = backend.on((event) => {
      if (!alive) return;
      if (event.type === "state") {
        generation += 1;
        let snapshot = applyEvent(EMPTY, event);
        // Ready can precede the first engine report. Do not replace a report already in hand.
        if (!reported(snapshot.engines)) {
          const engines = pending.get("engines");
          if (engines) snapshot = applyEvent(snapshot, engines);
          else if (current && loaded) snapshot = { ...snapshot, engines: current.engines };
        }
        pending.clear();
        publish(snapshot);
      } else if (event.type !== "engines" || reported(event)) {
        const previous = current ?? EMPTY;
        const next = applyEvent(previous, event);
        if (next !== previous) {
          if (!loaded) pending.set(event.type, event);
          if (current) publish(next);
        }
      }
      // Toasts and other one-off notifications always see the original stream exactly once.
      setLastEvent(event);
      notify(event);
    });
    if (!loaded) void read();
    return () => {
      alive = false;
      clearTimeout(retry);
      pending.clear();
      off();
    };
  }, [backend]);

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
  recommended_keys: true,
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
