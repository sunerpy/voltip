import {
  type ConnectionState,
  type TauriTransport,
  type UiEvent,
  type UiState,
  TauriBackend,
  applyEvent,
  emptyEngineStatus,
  notApplicablePermissions,
  uncheckedPreflight,
} from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { BackendProvider, useBackend, useUiState } from "./BackendProvider";

function Probe() {
  const { state, error, lastEvent } = useBackend();
  const ui = useUiState();
  return (
    <div>
      <span data-testid="name">{state?.identity?.name ?? "loading"}</span>
      <span data-testid="devices">{ui.devices.length}</span>
      <span data-testid="error">{error ?? ""}</span>
      <span data-testid="last">{lastEvent?.type ?? ""}</span>
    </div>
  );
}

describe("BackendProvider", () => {
  describe("recovering the initial core state", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });

    function shell() {
      const backend = new MockBackend();
      const complete = backend.peek();
      const starting = { ...complete, engines: emptyEngineStatus() };
      const read = vi.spyOn(backend, "getState");
      const invoke = vi.spyOn(backend, "invoke");
      const off = vi.fn();
      const on = vi.spyOn(backend, "on").mockReturnValue(off);
      const onEvent = vi.fn();
      const mount = () =>
        renderHook(() => useBackend(), {
          wrapper: ({ children }: { children: ReactNode }) => (
            <BackendProvider backend={backend} onEvent={onEvent}>
              {children}
            </BackendProvider>
          ),
        });
      const emit = (event: UiEvent) => {
        act(() => on.mock.calls[0]?.[0](event));
      };
      return { complete, starting, read, invoke, off, on, onEvent, mount, emit };
    }

    async function advance(ms = 0) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    // Windows report: 正在启动 until a relaunch. A refused initial read reproduced this
    // symptom with the production web bundle even when a valid engines event followed.
    it("regression: retries a refused snapshot and keeps changes before and during the retry", async () => {
      const s = shell();
      let answer!: (state: UiState) => void;
      s.read.mockRejectedValueOnce(new Error("not ready")).mockImplementationOnce(
        () =>
          new Promise<UiState>((resolve) => {
            answer = resolve;
          }),
      );
      const { result, unmount } = s.mount();
      await advance();
      expect(result.current.error).toBe("not ready");
      s.emit({ type: "engines", ...s.complete.engines, asr_model: "new" });
      await advance(499);
      expect(s.read).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(s.read).toHaveBeenCalledTimes(2);
      expect(result.current.error).toBe("not ready");
      s.emit({ type: "relay", ...s.complete.relay, state: "authenticating" });
      s.emit({ type: "relay", ...s.complete.relay, state: "connected" });
      await advance(30_000);
      expect(s.read).toHaveBeenCalledTimes(2);
      answer(s.starting);
      await advance();
      expect(result.current.state?.identity).toEqual(s.complete.identity);
      expect(result.current.state?.relay.state).toBe("connected");
      expect(result.current.state?.engines.asr_model).toBe("new");
      expect(result.current.error).toBeUndefined();
      await advance(30_000);
      expect(s.read).toHaveBeenCalledTimes(2);
      expect(s.on).toHaveBeenCalledTimes(1);
      expect(s.onEvent).toHaveBeenCalledTimes(3);
      expect(s.invoke).not.toHaveBeenCalled();
      unmount();
      expect(s.off).toHaveBeenCalledTimes(1);
    });

    // The other way to stay at 正在启动: the snapshot precedes the first engines event.
    it("regression: refreshes an empty provider list when the engines event never arrives", async () => {
      const s = shell();
      s.read.mockResolvedValueOnce(s.starting);
      const { result } = s.mount();
      await advance();
      expect(result.current.state?.engines.providers).toEqual([]);
      s.emit({ type: "relay", ...s.complete.relay, state: "connected" });
      await advance(500);
      expect(result.current.state?.engines.providers.length).toBeGreaterThan(0);
      expect(result.current.state?.relay.state).toBe("connected");
      await advance(20_000);
      expect(s.read).toHaveBeenCalledTimes(2);
    });

    it("keeps the first engine report over a late empty snapshot and ignores stale errors", async () => {
      const s = shell();
      let refuse!: (reason: Error) => void;
      s.read.mockResolvedValueOnce(s.starting).mockImplementationOnce(
        () =>
          new Promise<UiState>((_, reject) => {
            refuse = reject;
          }),
      );
      const { result } = s.mount();
      await advance(500);
      expect(s.read).toHaveBeenCalledTimes(2);
      s.emit({ type: "engines", ...s.complete.engines, asr_model: "live" });
      refuse(new Error("late"));
      s.emit({ type: "state", ...s.starting });
      s.emit({ type: "engines", ...s.starting.engines });
      await advance(20_000);
      expect(result.current.error).toBeUndefined();
      expect(result.current.state?.engines.asr_model).toBe("live");
      expect(s.read).toHaveBeenCalledTimes(2);
    });

    it("keeps interim events through repeated empty reads", async () => {
      const s = shell();
      s.read.mockResolvedValueOnce(s.starting).mockResolvedValueOnce(s.starting);
      const { result } = s.mount();
      await advance();
      s.emit({ type: "relay", ...s.complete.relay, state: "connected" });
      await advance(1500);
      expect(s.read).toHaveBeenCalledTimes(3);
      expect(result.current.state?.relay.state).toBe("connected");
    });

    it("uses the first engines event if an empty state follows a failed read", async () => {
      const s = shell();
      s.read.mockRejectedValueOnce(new Error("transient"));
      const { result } = s.mount();
      await advance();
      s.emit({ type: "engines", ...s.complete.engines });
      s.emit({ type: "state", ...s.starting });
      expect(result.current.state?.engines).toEqual(s.complete.engines);
      expect(result.current.error).toBeUndefined();
      await advance(10_000);
      expect(s.read).toHaveBeenCalledTimes(1);
    });

    it("ignores an in-flight read and the old listener after unmount", async () => {
      const s = shell();
      let answer!: (state: UiState) => void;
      s.read.mockImplementationOnce(
        () =>
          new Promise<UiState>((resolve) => {
            answer = resolve;
          }),
      );
      const { unmount } = s.mount();
      unmount();
      answer(s.starting);
      s.emit({ type: "engines", ...s.complete.engines });
      await advance(10_000);
      expect(s.read).toHaveBeenCalledTimes(1);
      expect(s.off).toHaveBeenCalledTimes(1);
      expect(s.onEvent).not.toHaveBeenCalled();
    });

    it("stops on a complete state event and keeps newer changes over a late read", async () => {
      const s = shell();
      let answer!: (state: UiState) => void;
      s.read.mockRejectedValueOnce("offline").mockImplementationOnce(
        () =>
          new Promise<UiState>((resolve) => {
            answer = resolve;
          }),
      );
      const { result } = s.mount();
      await advance(500);
      s.emit({ type: "state", ...s.complete });
      s.emit({ type: "relay", ...s.complete.relay, state: "reconnecting" });
      expect(result.current.error).toBeUndefined();
      answer(s.starting);
      await advance(20_000);
      expect(result.current.state?.engines.providers.length).toBeGreaterThan(0);
      expect(result.current.state?.relay.state).toBe("reconnecting");
      expect(s.read).toHaveBeenCalledTimes(2);
    });

    it("backs off from half a second to ten seconds and stops on unmount", async () => {
      const s = shell();
      s.read.mockRejectedValue("offline");
      const { unmount } = s.mount();
      await advance();
      let calls = 1;
      for (const delay of [500, 1000, 2000, 4000, 8000, 10_000, 10_000]) {
        await advance(delay - 1);
        expect(s.read).toHaveBeenCalledTimes(calls);
        await advance(1);
        calls += 1;
        expect(s.read).toHaveBeenCalledTimes(calls);
      }
      unmount();
      expect(vi.getTimerCount()).toBe(0);
      await advance(30_000);
      expect(s.read).toHaveBeenCalledTimes(calls);
      expect(s.off).toHaveBeenCalledTimes(1);
      expect(s.invoke).not.toHaveBeenCalled();
    });

    it("does not poll an engine that reported why it cannot run", async () => {
      const s = shell();
      const engines = {
        ...s.complete.engines,
        asr_ready: false,
        asr_issue: "key_missing" as const,
      };
      s.read.mockResolvedValue({ ...s.complete, engines });
      const { result } = s.mount();
      await advance(30_000);
      expect(result.current.state?.engines.asr_issue).toBe("key_missing");
      expect(s.read).toHaveBeenCalledTimes(1);
    });
  });

  it("loads core_state, folds events and exposes the last event", async () => {
    const backend = new MockBackend({ devices: sampleDevices(1) });
    const onEvent = vi.fn();
    render(
      <BackendProvider backend={backend} onEvent={onEvent}>
        <Probe />
      </BackendProvider>,
    );
    expect(screen.getByTestId("name")).toHaveTextContent("loading");
    expect(screen.getByTestId("devices")).toHaveTextContent("0");
    await waitFor(() => {
      expect(screen.getByTestId("name")).toHaveTextContent("Surface-Laptop");
    });
    expect(screen.getByTestId("devices")).toHaveTextContent("2");
    await act(async () => {
      await backend.invoke("device_rename", { name: "Studio" });
    });
    expect(screen.getByTestId("name")).toHaveTextContent("Studio");
    expect(screen.getByTestId("last")).toHaveTextContent("identity");
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it("waits for core_state while only partial events have come, then shows its answer", async () => {
    let resolve: ((s: Awaited<ReturnType<MockBackend["getState"]>>) => void) | undefined;
    const inner = new MockBackend();
    const backend = {
      getState: () =>
        new Promise<Awaited<ReturnType<MockBackend["getState"]>>>((r) => {
          resolve = r;
        }),
      invoke: inner.invoke.bind(inner),
      on: inner.on.bind(inner),
      audioDevices: inner.audioDevices.bind(inner),
      audioOutputs: inner.audioOutputs.bind(inner),
      historyExport: inner.historyExport.bind(inner),
      importsState: inner.importsState.bind(inner),
      importPick: inner.importPick.bind(inner),
      onFileDrop: inner.onFileDrop.bind(inner),
      backupExport: inner.backupExport.bind(inner),
      backupOpen: inner.backupOpen.bind(inner),
      backupImport: inner.backupImport.bind(inner),
      backupDiscard: inner.backupDiscard.bind(inner),
      backupFolderChoose: inner.backupFolderChoose.bind(inner),
      backupFolderOpen: inner.backupFolderOpen.bind(inner),
      meter: inner.meter.bind(inner),
      takeLevels: inner.takeLevels.bind(inner),
      updateStatus: inner.updateStatus.bind(inner),
      vocabularyPreview: inner.vocabularyPreview.bind(inner),
      vocabularyBacktest: inner.vocabularyBacktest.bind(inner),
      vocabularySuggestions: inner.vocabularySuggestions.bind(inner),
      vocabularySuggestionAccept: inner.vocabularySuggestionAccept.bind(inner),
      vocabularySuggestionUndo: inner.vocabularySuggestionUndo.bind(inner),
      vocabularySuggestionsAccept: inner.vocabularySuggestionsAccept.bind(inner),
      vocabularySuggestionsIgnore: inner.vocabularySuggestionsIgnore.bind(inner),
      vocabularySuggestionsUndo: inner.vocabularySuggestionsUndo.bind(inner),
      rulesWarnings: inner.rulesWarnings.bind(inner),
      rulesExport: inner.rulesExport.bind(inner),
      recentApps: inner.recentApps.bind(inner),
      appIcons: inner.appIcons.bind(inner),
      historyQuery: inner.historyQuery.bind(inner),
      historyEntry: inner.historyEntry.bind(inner),
      historyEdits: inner.historyEdits.bind(inner),
      historyEdit: inner.historyEdit.bind(inner),
      desktopStartup: inner.desktopStartup.bind(inner),
      dictionaryEntries: inner.dictionaryEntries.bind(inner),
      dictionaryManage: inner.dictionaryManage.bind(inner),
      historyStats: inner.historyStats.bind(inner),
      historyHits: inner.historyHits.bind(inner),
      mirrorHistoryQuery: inner.mirrorHistoryQuery.bind(inner),
      mirrorHistoryEntry: inner.mirrorHistoryEntry.bind(inner),
      mirrorProfile: inner.mirrorProfile.bind(inner),
      permissionsStatus: inner.permissionsStatus.bind(inner),
      permissionsRequest: inner.permissionsRequest.bind(inner),
      injectPreflight: inner.injectPreflight.bind(inner),
      pasteText: inner.pasteText.bind(inner),
      overlayCopy: inner.overlayCopy.bind(inner),
      overlayPaste: inner.overlayPaste.bind(inner),
      askInsert: inner.askInsert.bind(inner),
      overlayDrag: inner.overlayDrag.bind(inner),
      overlayMovable: inner.overlayMovable.bind(inner),
      overlayResize: inner.overlayResize.bind(inner),
      openHistory: inner.openHistory.bind(inner),
      openSuggestions: inner.openSuggestions.bind(inner),
      openPrivacy: inner.openPrivacy.bind(inner),
      settingsWindowSupported: inner.settingsWindowSupported.bind(inner),
      openSettingsWindow: inner.openSettingsWindow.bind(inner),
      settingsWindowStart: inner.settingsWindowStart.bind(inner),
      settingsWindowReady: inner.settingsWindowReady.bind(inner),
      openInMain: inner.openInMain.bind(inner),
      openLink: inner.openLink.bind(inner),
      pageError: inner.pageError.bind(inner),
      chatThinkingOptions: inner.chatThinkingOptions.bind(inner),
      providerConsoleOpen: inner.providerConsoleOpen.bind(inner),
      projectLinkOpen: inner.projectLinkOpen.bind(inner),
      releasePageOpen: inner.releasePageOpen.bind(inner),
      guideOpen: inner.guideOpen.bind(inner),
      modelFolderOpen: inner.modelFolderOpen.bind(inner),
      modelLinkOpen: inner.modelLinkOpen.bind(inner),
      modelTermsOpen: inner.modelTermsOpen.bind(inner),
      modelsLocationChoose: inner.modelsLocationChoose.bind(inner),
      feedbackDiagnostics: () => Promise.reject(new Error("no feedback")),
      feedbackLog: () => Promise.resolve(null),
      feedbackSubmit: () => Promise.reject(new Error("no feedback")),
      logsOpen: () => Promise.resolve(),
      feedbackAttachmentAdd: () => Promise.reject(new Error("no feedback")),
      feedbackAttachmentRemove: () => Promise.resolve(),
      feedbackAttachmentsClear: () => Promise.resolve(),
      phoneClipboardRead: () => Promise.resolve(null),
      presetsBuiltin: () => Promise.resolve([]),
      scenesBuiltin: () => Promise.resolve([]),
    };
    render(
      <BackendProvider backend={backend}>
        <Probe />
      </BackendProvider>,
    );
    act(() => {
      inner.simulateRelay({ state: "connected" });
    });
    expect(screen.getByTestId("name")).toHaveTextContent("loading");
    act(() => {
      inner.simulateError("x");
    });
    expect(screen.getByTestId("name")).toHaveTextContent("loading");
    const full = inner.peek();
    await act(async () => {
      resolve?.({ ...full, secret_backend: "late" });
      await Promise.resolve();
    });
    expect(screen.getByTestId("name")).toHaveTextContent("Surface-Laptop");
  });

  describe("regression: the relay a window shows once the relay is up (user report 2026-11-02)", () => {
    // A window opened while the relay connected showed 认证中 until Voltip was restarted, though
    // the connection was up: the change fell between the window's first state and its events.

    /** The shell as a window meets it through Tauri: `core_state` answers with the core's state
     *  when it is asked, an event reaches only a listener whose registration the shell has
     *  finished, and both `listen` and `core_state` answer after a round trip, here when the test
     *  says so. */
    function shell(relay: ConnectionState) {
      let state: UiState = { ...new MockBackend().peek(), relay: relayAt(relay) };
      const live = new Set<(e: { payload: unknown }) => void>();
      const registrations: { done: () => void; refuse: () => void }[] = [];
      const answers: (() => void)[] = [];
      let holding = false;
      const transport: Partial<TauriTransport> = {
        invoke: (command) => {
          if (command !== "core_state") return Promise.resolve(null);
          const snapshot = structuredClone(state);
          if (!holding) return Promise.resolve(snapshot);
          return new Promise((resolve) => {
            answers.push(() => {
              resolve(snapshot);
            });
          });
        },
        listen: (_event, handler) =>
          new Promise((resolve, reject) => {
            registrations.push({
              done: () => {
                live.add(handler);
                resolve(() => {
                  live.delete(handler);
                });
              },
              refuse: () => {
                reject(new Error("IPC not ready"));
              },
            });
          }),
      };
      return {
        backend: new TauriBackend(transport),
        /** The core folds `event` into its state, and the shell sends it to the live listeners. */
        emit(event: UiEvent) {
          state = applyEvent(state, event);
          for (const handler of live) handler({ payload: event });
        },
        /** The registrations on their way reach the shell. */
        register() {
          for (const r of registrations.splice(0)) r.done();
        },
        /** The registrations on their way are refused. */
        refuse() {
          for (const r of registrations.splice(0)) r.refuse();
        },
        /** From now on `core_state` waits for `answer`. */
        hold() {
          holding = true;
        },
        answer() {
          for (const done of answers.splice(0)) done();
        },
      };
    }

    function relayAt(state: ConnectionState) {
      return { state, attempts: 0, source: "user" as const, endpoint: "ws://127.0.0.1:47830" };
    }

    function relayEvent(state: ConnectionState): UiEvent {
      return { type: "relay", ...relayAt(state) };
    }

    function Relay() {
      return <span data-testid="relay">{useBackend().state?.relay.state ?? "loading"}</span>;
    }

    async function flush() {
      await act(async () => {
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
      });
    }

    it("a window opened before the relay connects", async () => {
      const s = shell("connecting");
      render(
        <BackendProvider backend={s.backend}>
          <Relay />
        </BackendProvider>,
      );
      s.register();
      await flush();
      expect(screen.getByTestId("relay")).toHaveTextContent("connecting");
      act(() => {
        s.emit(relayEvent("authenticating"));
        s.emit(relayEvent("connected"));
      });
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
    });

    it("a window opened as the relay connects, before its listener is registered", async () => {
      const s = shell("authenticating");
      render(
        <BackendProvider backend={s.backend}>
          <Relay />
        </BackendProvider>,
      );
      await flush();
      // Connected while the window's listener is still on its way: the event cannot reach it.
      act(() => {
        s.emit(relayEvent("connected"));
      });
      s.register();
      await flush();
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
    });

    it("a window opened as the relay connects, while its first state is on its way", async () => {
      const s = shell("authenticating");
      s.hold();
      render(
        <BackendProvider backend={s.backend}>
          <Relay />
        </BackendProvider>,
      );
      s.register();
      await flush();
      // The state was taken before the relay connected; the event overtakes it.
      act(() => {
        s.emit(relayEvent("connected"));
      });
      s.answer();
      await flush();
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
    });

    it("a window opened after the relay connected", async () => {
      const s = shell("connected");
      render(
        <BackendProvider backend={s.backend}>
          <Relay />
        </BackendProvider>,
      );
      s.register();
      await flush();
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
    });

    it("a window whose listener registration is refused once (gate 2026-11-02)", async () => {
      vi.useFakeTimers();
      try {
        const s = shell("authenticating");
        render(
          <BackendProvider backend={s.backend}>
            <Relay />
          </BackendProvider>,
        );
        s.refuse();
        await flush();
        expect(screen.getByTestId("relay")).toHaveTextContent("authenticating");
        // Connected while the window has no listener at all.
        act(() => {
          s.emit(relayEvent("connected"));
        });
        // The backend registers again, and this time the shell takes it.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        s.register();
        await flush();
        expect(screen.getByTestId("relay")).toHaveTextContent("connected");
      } finally {
        vi.useRealTimers();
      }
    });

    it("a full state that comes after the first one replaces it, events after it still fold in", async () => {
      const s = shell("authenticating");
      s.hold();
      render(
        <BackendProvider backend={s.backend}>
          <Relay />
        </BackendProvider>,
      );
      s.register();
      await flush();
      act(() => {
        s.emit({ type: "state", ...new MockBackend().peek(), relay: relayAt("reconnecting") });
        s.emit(relayEvent("connected"));
      });
      // The full state shows at once; the first state's answer is older than both.
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
      s.answer();
      await flush();
      expect(screen.getByTestId("relay")).toHaveTextContent("connected");
    });
  });

  it("surfaces getState failures and guards hook usage", async () => {
    const backend = {
      getState: () => Promise.reject(new Error("core down")),
      invoke: () => Promise.resolve(),
      on: () => () => undefined,
      audioDevices: () => Promise.resolve([]),
      audioOutputs: () =>
        Promise.resolve({ system_audio: { state: "unsupported" as const }, devices: [] }),
      historyExport: () => Promise.resolve({ kind: "cancelled" as const }),
      importsState: () => Promise.resolve({ available: false, extensions: [], jobs: [] }),
      importPick: () => Promise.resolve([]),
      onFileDrop: () => () => undefined,
      backupExport: () => Promise.resolve({ kind: "cancelled" as const }),
      backupOpen: () => Promise.resolve({ kind: "cancelled" as const }),
      backupImport: () => Promise.resolve({ kind: "failed" as const, code: "expired" as const }),
      backupDiscard: () => Promise.resolve(),
      backupFolderChoose: () => Promise.resolve({ kind: "cancelled" as const }),
      backupFolderOpen: () => Promise.resolve(),
      meter: () => Promise.resolve(() => undefined),
      takeLevels: () => Promise.resolve(() => undefined),
      updateStatus: () => Promise.resolve({ state: "idle" as const }),
      vocabularyPreview: () =>
        Promise.resolve({ corrected: "", output: "", corrections: [], rules: [] }),
      vocabularyBacktest: () => Promise.resolve({ scanned: 0, matched: 0, kept: 0, examples: [] }),
      vocabularySuggestions: () => Promise.resolve({ status: "history_off" as const }),
      vocabularySuggestionAccept: () =>
        Promise.resolve({
          kind: "refused" as const,
          refusal: { kind: "failed" as const, message: "core down" },
        }),
      vocabularySuggestionUndo: () => Promise.resolve({ kind: "expired" as const }),
      vocabularySuggestionsAccept: () => Promise.resolve({ items: [], undo: null }),
      vocabularySuggestionsIgnore: () =>
        Promise.resolve({ kind: "failed" as const, message: "core down" }),
      vocabularySuggestionsUndo: () => Promise.resolve({ kind: "expired" as const }),
      rulesWarnings: () => Promise.resolve([]),
      rulesExport: () => Promise.resolve("version = 1\n"),
      recentApps: () => Promise.resolve([]),
      appIcons: () => Promise.resolve({}),
      historyQuery: () => Promise.resolve({ entries: [], matching: 0, total: 0 }),
      historyEntry: () => Promise.resolve(null),
      historyEdits: () => Promise.resolve({}),
      historyEdit: () => Promise.reject(new Error("core down")),
      desktopStartup: () => Promise.resolve(null),
      dictionaryEntries: () => Promise.reject(new Error("core down")),
      dictionaryManage: () => Promise.reject(new Error("core down")),
      historyStats: () =>
        Promise.resolve({
          buckets: [],
          total: { count: 0, raw_chars: 0, corrected_chars: 0, spoken_ms: 0, latency_ms: 0 },
        }),
      historyHits: () => Promise.resolve({ dictionary: {}, rules: {} }),
      mirrorHistoryQuery: () => Promise.resolve({ entries: [], matching: 0, total: 0 }),
      mirrorHistoryEntry: () => Promise.resolve(null),
      mirrorProfile: () => Promise.resolve(null),
      permissionsStatus: () => Promise.resolve(notApplicablePermissions("linux")),
      permissionsRequest: () => Promise.resolve(),
      injectPreflight: () => Promise.resolve(uncheckedPreflight("linux")),
      pasteText: () => Promise.resolve({ kind: "pasted" as const }),
      overlayCopy: () => Promise.resolve(),
      overlayPaste: () => Promise.resolve({ kind: "pasted" as const }),
      askInsert: () => Promise.resolve({ kind: "pasted" as const }),
      overlayDrag: () => Promise.resolve(),
      overlayMovable: () => Promise.resolve(false),
      overlayResize: () => Promise.resolve({ height: 64, grows: "up" as const }),
      openHistory: () => Promise.resolve(),
      openSuggestions: () => Promise.resolve(),
      openPrivacy: () => Promise.resolve(),
      settingsWindowSupported: () => Promise.resolve(false),
      openSettingsWindow: () => Promise.resolve(false),
      settingsWindowStart: () => Promise.reject(new Error("no preloaded window")),
      settingsWindowReady: () => Promise.resolve(null),
      openInMain: () => Promise.resolve(),
      openLink: () => Promise.resolve(),
      pageError: () => Promise.resolve(),
      chatThinkingOptions: () => Promise.resolve([]),
      providerConsoleOpen: () => Promise.resolve(),
      projectLinkOpen: () => Promise.resolve(),
      releasePageOpen: () => Promise.resolve(),
      guideOpen: () => Promise.resolve(),
      modelFolderOpen: () => Promise.resolve(),
      modelLinkOpen: () => Promise.resolve(),
      modelTermsOpen: () => Promise.resolve(),
      modelsLocationChoose: () => Promise.resolve(false),
      feedbackDiagnostics: () => Promise.reject(new Error("no feedback")),
      feedbackLog: () => Promise.resolve(null),
      feedbackSubmit: () => Promise.reject(new Error("no feedback")),
      logsOpen: () => Promise.resolve(),
      feedbackAttachmentAdd: () => Promise.reject(new Error("no feedback")),
      feedbackAttachmentRemove: () => Promise.resolve(),
      feedbackAttachmentsClear: () => Promise.resolve(),
      phoneClipboardRead: () => Promise.resolve(null),
      presetsBuiltin: () => Promise.resolve([]),
      scenesBuiltin: () => Promise.resolve([]),
    };
    render(
      <BackendProvider backend={backend}>
        <Probe />
      </BackendProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("error")).toHaveTextContent("core down");
    });
    const failing = { ...backend, getState: () => Promise.reject("plain") };
    render(
      <BackendProvider backend={failing}>
        <Probe />
      </BackendProvider>,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("error")[1]).toHaveTextContent("plain");
    });
    expect(() => renderHook(() => useBackend())).toThrow(
      "useBackend must be used inside <BackendProvider>",
    );
  });
});
